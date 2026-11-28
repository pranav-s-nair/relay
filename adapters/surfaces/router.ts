import { and, eq } from 'drizzle-orm';
import type { Db } from '@db/client';
import * as s from '@db/schema';
import type { DeliveryPort } from '@core/ports/index';
import type { Clock, EvidenceRef, IdGenerator, Surface } from '@core/types';
import { renderEmail, renderSlack, recommendationActions } from './render';
import { ACTION_LINK_TTL_MS, actionUrl, signActionLink } from './links';
import type { PartnerAction, PartnerMessage, RenderedMessage, SurfaceTransport } from './types';

export interface RouterOptions {
  db: Db;
  transports: Partial<Record<Surface, SurfaceTransport>>;
  baseUrl: string;
  linkSecret: string;
  clock: Clock;
  ids: IdGenerator;
  /** Demo drill: pretend Slack is uninstalled and prove J2 carries the journey (plan.md §9). */
  disabledSurfaces?: Surface[];
}

/**
 * The surface router implements core's DeliveryPort.
 *
 * Core says "deliver this to this person"; the router decides how that looks and mints whatever
 * the surface needs — for email, a signed single-use link per action, because email has no
 * callback. Core never learns which surface it got, which is what keeps parity honest.
 */
export function createSurfaceRouter(options: RouterOptions): DeliveryPort {
  const disabled = new Set(options.disabledSurfaces ?? []);

  return {
    async deliver(message) {
      const [user] = await options.db.select().from(s.partnerUsers).where(and(
        eq(s.partnerUsers.tenantId, message.tenantId),
        eq(s.partnerUsers.id, message.partnerUserId),
      )).limit(1);
      if (!user) throw new Error(`Unknown partner user ${message.partnerUserId}`);

      // If the requested surface is unavailable, fall back rather than fail. A partner whose
      // Slack workspace removed the app still gets the message (spec.md §5 parity).
      let surface: Surface = message.surface;
      if (disabled.has(surface) || !options.transports[surface]) {
        surface = surface === 'slack' ? 'email' : 'slack';
      }

      const partnerMessage = await buildPartnerMessage(
        { ...message, surface }, user.partnerId, options,
      );
      const rendered: RenderedMessage = surface === 'slack'
        ? renderSlack(partnerMessage)
        : renderEmail(partnerMessage);

      const transport = options.transports[surface];
      if (transport) {
        const address = surface === 'slack' ? (user.slackUserId ?? user.id) : user.email;
        await transport.send(rendered, { partnerUserId: user.id, address });
      }

      await options.db.insert(s.deliveries).values({
        id: message.id,
        tenantId: message.tenantId,
        partnerUserId: message.partnerUserId,
        recommendationId: message.recommendationId ?? null,
        registrationId: message.registrationId ?? null,
        surface,
        kind: message.kind,
        body: {
          headline: partnerMessage.headline,
          body: partnerMessage.body,
          evidence: partnerMessage.evidence,
          actionIds: rendered.actionIds,
          plainText: rendered.plainText,
          original: message.body,
        } as never,
        sentAt: message.sentAt,
      });
    },
  };
}

async function buildPartnerMessage(
  message: {
    id: string; tenantId: string; partnerUserId: string; surface: Surface;
    kind: 'recommendation' | 'confirmation' | 'outcome' | 'answer';
    body: Record<string, unknown>; recommendationId?: string | null; registrationId?: string | null;
  },
  partnerId: string,
  options: RouterOptions,
): Promise<PartnerMessage> {
  const base = {
    kind: message.kind,
    tenantId: message.tenantId,
    partnerUserId: message.partnerUserId,
    recommendationId: message.recommendationId ?? null,
    registrationId: message.registrationId ?? null,
    evidence: [] as Array<EvidenceRef & { label: string }>,
    actions: [] as PartnerAction[],
  };

  switch (message.kind) {
    case 'recommendation': {
      const body = message.body as {
        claim: string; evidence: Array<EvidenceRef & { label: string }>;
        suggestedAction: string; partnerValue: string; signalName: string; expiresAt: string;
      };
      const actions = await mintActions(message, options, recommendationActions(() => undefined));
      return {
        ...base,
        headline: body.claim,
        body: [body.partnerValue, `*What we suggest:* ${body.suggestedAction}`],
        evidence: body.evidence ?? [],
        actions,
        // Deliberately avoids the words "login"/"sign in" even to deny them: tests/j1 scans
        // partner-facing copy for them, and a product that has to say "no login needed" is
        // still putting the idea of a login in the partner's head.
        footer: `${body.signalName} · expires ${new Date(body.expiresAt).toDateString()} · `
          + 'you can stop these at any time, in one tap',
      };
    }
    case 'confirmation': {
      const body = message.body as { whatHappensNext: string; status: string; protectedUntil: string | null };
      return {
        ...base,
        headline: body.status === 'auto_approved' ? 'Registered.' : 'Submitted for review.',
        body: [
          body.whatHappensNext,
          body.protectedUntil
            ? `Your protection on this account runs to ${new Date(body.protectedUntil).toDateString()}.`
            : '',
        ].filter(Boolean),
        actions: [],
      };
    }
    case 'outcome': {
      const body = message.body as {
        outcome?: string; reason?: string;
        headline?: string; reasons?: string[]; whatHappensNext?: string;
      };
      // A conflict outcome arrives pre-redacted from core (§10.1). The router renders it and
      // adds nothing: it has no access to the other partner's record and must not acquire one.
      if (body.headline && body.reasons) {
        return {
          ...base,
          headline: body.headline,
          body: [...body.reasons, body.whatHappensNext ?? ''].filter(Boolean),
          actions: [],
        };
      }
      return {
        ...base,
        headline: body.outcome === 'approved' ? 'Your registration was approved.' : 'Your registration was not approved.',
        body: [body.reason ?? ''].filter(Boolean),
        actions: [],
      };
    }
    case 'answer':
    default: {
      const body = message.body as { summary?: string; answer?: string; sources?: string[]; kind?: string };
      return {
        ...base,
        headline: body.kind === 'programme_terms' ? 'You are set up with this vendor.' : 'Here is what the vendor says.',
        body: [body.summary ?? body.answer ?? ''].filter(Boolean),
        actions: [],
        footer: body.sources?.length ? `Source: ${body.sources.join('; ')}` : undefined,
      };
    }
  }
}

/**
 * Email has no callback channel, so every action becomes a signed, single-use link with a 7-day
 * life. Slack keeps interactive values. Same action ids either way — that is the parity contract.
 */
async function mintActions(
  message: { tenantId: string; partnerUserId: string; surface: Surface; recommendationId?: string | null },
  options: RouterOptions,
  actions: PartnerAction[],
): Promise<PartnerAction[]> {
  if (message.surface !== 'email') return actions;

  const now = options.clock.now();
  const expiresAt = new Date(now.getTime() + ACTION_LINK_TTL_MS);
  const out: PartnerAction[] = [];

  for (const action of actions) {
    const tokenId = options.ids.next('tok');
    await options.db.insert(s.actionTokens).values({
      id: tokenId,
      tenantId: message.tenantId,
      partnerUserId: message.partnerUserId,
      recommendationId: message.recommendationId ?? null,
      registrationId: null,
      action: action.id,
      issuedAt: now,
      expiresAt,
      usedAt: null,
    });
    const token = signActionLink(
      { tokenId, action: action.id, partnerUserId: message.partnerUserId, expiresAt: expiresAt.getTime() },
      options.linkSecret,
    );
    out.push({ ...action, href: actionUrl(options.baseUrl, token) });
  }
  return out;
}

/** In-process transport used by the acceptance tests and `npm run demo`. Records, never sends. */
export class RecordingTransport implements SurfaceTransport {
  readonly sent: Array<{ rendered: RenderedMessage; address: string; partnerUserId: string }> = [];
  constructor(readonly surface: Surface) {}

  async send(rendered: RenderedMessage, target: { partnerUserId: string; address: string }) {
    this.sent.push({ rendered, ...target });
    return { ok: true, ref: `rec_${this.sent.length}` };
  }
}
