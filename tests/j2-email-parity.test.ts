import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { fireSignalForPartner } from '@jobs/signal-scan';
import { drainOutbox } from '@jobs/outbox-worker';
import { handleInboundEmail, redeemActionToken } from '@jobs/actions';
import { submitRegistration } from '@core/registrations/service';
import { renderEmail, renderSlack, recommendationActions } from '@adapters/surfaces/render';
import { signActionLink, verifyActionLink, ACTION_LINK_TTL_MS } from '@adapters/surfaces/links';
import { parseInboundReply } from '@adapters/surfaces/email/inbound';
import * as s from '@db/schema';
import { eq } from 'drizzle-orm';

/**
 * spec.md §6 J2 — "Same as J1 with Slack uninstalled."
 *
 * plan.md Phase 3: "Surface parity is tested, not assumed." So this file runs the J1 journey in a
 * world where the Slack transport is switched off entirely, and separately asserts that the two
 * renderers emit identical capability.
 */
describe('J2 — email-only partner completes the same flow (P1, P3)', () => {
  let world: TestWorld;

  beforeAll(async () => {
    // Slack uninstalled. Not mocked out — disabled at the router, as it would be in the drill.
    world = await buildWorld({ disabledSurfaces: ['slack'] });
  });

  it('renders the identical action set on both surfaces', () => {
    const actions = recommendationActions((id) => `https://example.test/a/${id}`);
    const message = {
      kind: 'recommendation' as const,
      tenantId: 't', partnerUserId: 'u',
      headline: 'A thing is true about an account.',
      body: ['You gain something specific.'],
      evidence: [{ kind: 'overlap' as const, id: 'ovl_1', label: 'Your relationship' }],
      actions,
    };

    const slack = renderSlack(message);
    const email = renderEmail(message);

    // "Rendering differs; capability does not." (spec.md §5)
    expect(email.actionIds).toEqual(slack.actionIds);
    expect(slack.payload).not.toEqual(email.payload);
  });

  it('delivers to email when Slack is unavailable, for a Slack-preferring partner', async () => {
    const { ctx, manifest, tenantId } = world;
    const demo = manifest.demoSlackPartner;

    const { outcome } = await fireSignalForPartner(ctx, {
      tenantId, partnerId: demo.partnerId, accountId: demo.accountId, type: 'S1',
    });

    expect(outcome?.kind, `abstained: ${JSON.stringify(outcome)}`).toBe('delivered');
    expect(world.slack.sent, 'Slack is uninstalled in this world').toHaveLength(0);
    expect(world.email.sent.length).toBeGreaterThanOrEqual(1);
  });

  it('carries J1 acceptance end to end on email: evidence, no login wall, CRM record', async () => {
    const { ctx, manifest, tenantId } = world;
    const [recommendation] = await ctx.ports.recommendations
      .listForPartner(tenantId, manifest.demoSlackPartner.partnerId);

    expect(recommendation!.evidence.length).toBeGreaterThanOrEqual(1);

    const message = world.email.sent.at(-1)!;
    const text = message.rendered.plainText.toLowerCase();
    for (const forbidden of ['log in', 'login', 'sign in', 'portal', 'password']) {
      expect(text, `J2: no login wall — found "${forbidden}"`).not.toContain(forbidden);
    }

    // Email actions are signed links, one per action, all pointing at the stateless action page.
    const payload = message.rendered.payload as { html: string };
    expect(payload.html).toContain('/a/');

    const tokens = await ctx.db.select().from(s.actionTokens)
      .where(eq(s.actionTokens.recommendationId, recommendation!.id));
    expect(tokens.length).toBeGreaterThanOrEqual(3);
    for (const token of tokens) {
      const ttl = token.expiresAt.getTime() - token.issuedAt.getTime();
      expect(ttl, 'J2: links expire in 7 days').toBe(ACTION_LINK_TTL_MS);
    }
  });

  it('redeems a signed link once, and refuses the second use', async () => {
    const { ctx, tenantId } = world;
    const [token] = await ctx.db.select().from(s.actionTokens)
      .where(eq(s.actionTokens.action, 'interested')).limit(1);

    const signed = signActionLink(
      {
        tokenId: token!.id, action: token!.action,
        partnerUserId: token!.partnerUserId, expiresAt: token!.expiresAt.getTime(),
      },
      ctx.linkSecret,
    );

    const first = await redeemActionToken(ctx, signed);
    expect(first.kind).toBe('ok');

    const second = await redeemActionToken(ctx, signed);
    expect(second.kind, 'J2: links are single-use').toBe('already_used');

    // And the draft the redemption produced can be submitted, finishing the journey on email.
    const registrations = await ctx.ports.registrations.listByStatus(tenantId, ['draft']);
    expect(registrations.length).toBeGreaterThanOrEqual(1);

    const submission = await submitRegistration(
      {
        tenantId, registrationId: registrations[0]!.id,
        confirmedByPartnerUserId: token!.partnerUserId, surface: 'email',
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    expect(['auto_approved', 'in_review']).toContain(submission.kind);

    const drain = await drainOutbox(ctx);
    expect(drain.done).toBeGreaterThanOrEqual(1);
  });

  it('rejects a tampered link outright', async () => {
    const { ctx } = world;
    const forged = signActionLink(
      { tokenId: 'tok_forged', action: 'interested', partnerUserId: 'pu_x', expiresAt: Date.now() + 1000 },
      'not-the-real-secret',
    );
    expect((await redeemActionToken(ctx, forged)).kind).toBe('invalid');
  });

  it('answers an expired link with a fresh link, never a login wall', async () => {
    const { ctx } = world;
    const [token] = await ctx.db.select().from(s.actionTokens)
      .where(eq(s.actionTokens.action, 'not_now')).limit(1);

    const expired = signActionLink(
      {
        tokenId: token!.id, action: token!.action, partnerUserId: token!.partnerUserId,
        expiresAt: ctx.clock.now().getTime() - 1000,
      },
      ctx.linkSecret,
    );

    const before = world.email.sent.length;
    const outcome = await redeemActionToken(ctx, expired);

    expect(outcome.kind).toBe('expired');
    expect(outcome.kind === 'expired' && outcome.reRequested).toBe(true);
    expect(world.email.sent.length, 'a replacement link is sent').toBeGreaterThan(before);

    const replacement = world.email.sent.at(-1)!.rendered.plainText.toLowerCase();
    for (const forbidden of ['log in', 'login', 'sign in', 'portal', 'password']) {
      expect(replacement, `expiry must not become a login wall — found "${forbidden}"`)
        .not.toContain(forbidden);
    }
    expect(verifyActionLink(expired, ctx.linkSecret, ctx.clock.now()).valid).toBe(false);
  });

  it('routes a free-text reply with an amendment to the AI contract rather than dropping it', async () => {
    // J2's named hard case, verbatim from the spec.
    const intent = parseInboundReply("yes, but it's actually the Mumbai entity");
    expect(intent.kind).toBe('response_with_amendment');
    expect(intent.kind === 'response_with_amendment' && intent.response).toBe('interested');
    expect(intent.kind === 'response_with_amendment' && intent.amendment).toContain('Mumbai');

    const { ctx, manifest, tenantId } = world;
    const second = manifest.demoEmailPartner;
    await fireSignalForPartner(ctx, {
      tenantId, partnerId: second.partnerId, accountId: second.accountId, type: 'S1',
    });

    const [user] = await ctx.db.select().from(s.partnerUsers)
      .where(eq(s.partnerUsers.id, second.partnerUserId)).limit(1);

    const outcome = await handleInboundEmail(ctx, {
      tenantId, fromEmail: user!.email, body: "yes, but it's actually the Mumbai entity",
    });

    expect(outcome.kind).toBe('responded');
    expect(outcome.kind === 'responded' && outcome.amendment).toContain('Mumbai');

    // The amendment survives onto the draft, where a human can see what the partner actually said.
    const drafts = await ctx.ports.registrations.listForPartner(tenantId, second.partnerId);
    const draft = drafts.find((r) => r.status === 'draft');
    expect(draft?.notes).toContain('Mumbai');
  });

  it('does not read our own message back as the partner’s reply', () => {
    const quoted = [
      'Not now.',
      '',
      'On Tue, 25 Nov 2026, Relay wrote:',
      '> Interested',
      '> Not my account',
    ].join('\n');
    const intent = parseInboundReply(quoted);
    expect(intent.kind).toBe('response');
    expect(intent.kind === 'response' && intent.response).toBe('not_now');
  });
});
