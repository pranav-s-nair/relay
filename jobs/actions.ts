import { and, eq } from 'drizzle-orm';
import * as s from '@db/schema';
import { ACTION_LINK_TTL_MS, actionUrl, signActionLink, verifyActionLink } from '@adapters/surfaces/links';
import { handleRecommendationResponse } from '@core/recommendations/respond';
import { parseInboundReply } from '@adapters/surfaces/email/inbound';
import { answerFromApprovedContent } from '@ai/enablement';
import type { AppContext } from './runtime';
import type { PartnerResponse } from '@core/types';

/**
 * Redeeming a signed action link (spec.md §6 J2).
 *
 * Three rules, and the third is the one that matters: signed, single-use, and an expired link
 * produces a *fresh link*, never a login wall. There is no authenticated path in this product for
 * a partner to fall back to, so "ask them to sign in" is not available as a lazy answer.
 */
export type RedeemOutcome =
  | { kind: 'ok'; action: string; recommendationId: string | null; partnerUserId: string }
  | { kind: 'expired'; reRequested: boolean }
  | { kind: 'already_used'; action: string }
  | { kind: 'invalid'; reason: string };

export async function redeemActionToken(ctx: AppContext, token: string): Promise<RedeemOutcome> {
  const now = ctx.clock.now();
  const verified = verifyActionLink(token, ctx.linkSecret, now);

  if (!verified.valid && verified.reason !== 'expired') {
    return { kind: 'invalid', reason: verified.reason };
  }

  const claims = verified.valid ? verified.claims : verified.claims;
  const [row] = await ctx.db.select().from(s.actionTokens)
    .where(eq(s.actionTokens.id, claims.tokenId)).limit(1);
  if (!row) return { kind: 'invalid', reason: 'unknown_token' };

  if (!verified.valid) {
    const reRequested = await reissueActionLink(ctx, row);
    return { kind: 'expired', reRequested };
  }

  if (row.usedAt) return { kind: 'already_used', action: row.action };

  await ctx.db.update(s.actionTokens).set({ usedAt: now })
    .where(eq(s.actionTokens.id, row.id));

  if (isPartnerResponse(row.action) && row.recommendationId) {
    await handleRecommendationResponse(
      {
        tenantId: row.tenantId,
        recommendationId: row.recommendationId,
        response: row.action,
        surface: 'email',
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
  }

  if (row.action === 'opt_out') {
    // §10.4: honoured immediately and permanently, with no login and no confirmation screen.
    await ctx.ports.partners.markOptedOut(row.tenantId, row.partnerUserId, now);
  }

  return {
    kind: 'ok', action: row.action,
    recommendationId: row.recommendationId, partnerUserId: row.partnerUserId,
  };
}

/** An expired link is answered with a new one, sent to the same address. Never a wall. */
async function reissueActionLink(
  ctx: AppContext,
  row: typeof s.actionTokens.$inferSelect,
): Promise<boolean> {
  const now = ctx.clock.now();
  const expiresAt = new Date(now.getTime() + ACTION_LINK_TTL_MS);
  const tokenId = ctx.ids.next('tok');

  await ctx.db.insert(s.actionTokens).values({
    id: tokenId,
    tenantId: row.tenantId,
    partnerUserId: row.partnerUserId,
    recommendationId: row.recommendationId,
    registrationId: row.registrationId,
    action: row.action,
    issuedAt: now,
    expiresAt,
    usedAt: null,
  });

  const fresh = signActionLink(
    { tokenId, action: row.action, partnerUserId: row.partnerUserId, expiresAt: expiresAt.getTime() },
    ctx.linkSecret,
  );

  await ctx.ports.delivery.deliver({
    id: ctx.ids.next('dlv'),
    tenantId: row.tenantId,
    partnerUserId: row.partnerUserId,
    surface: 'email',
    kind: 'answer',
    body: {
      summary: 'That link had expired, so here is a fresh one. It works for the next seven days.',
      sources: [],
      freshLink: actionUrl(ctx.baseUrl, fresh),
    },
    recommendationId: row.recommendationId,
    sentAt: now,
  });
  return true;
}

/**
 * Inbound email (spec.md §6 J2 — reply-to-act).
 *
 * The acceptance names the awkward case: "yes, but it's actually the Mumbai entity" must reach
 * the AI contract rather than being flattened to a plain yes. So an amendment is carried through
 * to the draft as a note, where a human and the model can both see it.
 */
export type InboundOutcome =
  | { kind: 'responded'; response: PartnerResponse; amendment: string | null }
  | { kind: 'answered'; answer: string; sources: string[] }
  | { kind: 'gap_logged' }
  | { kind: 'opted_out' }
  | { kind: 'unparsed'; routedToHuman: true };

export async function handleInboundEmail(
  ctx: AppContext,
  input: { tenantId: string; fromEmail: string; body: string },
): Promise<InboundOutcome> {
  const now = ctx.clock.now();
  const [user] = await ctx.db.select().from(s.partnerUsers).where(and(
    eq(s.partnerUsers.tenantId, input.tenantId),
    eq(s.partnerUsers.email, input.fromEmail),
  )).limit(1);
  if (!user) return { kind: 'unparsed', routedToHuman: true };

  const intent = parseInboundReply(input.body);

  if (intent.kind === 'opt_out') {
    await ctx.ports.partners.markOptedOut(input.tenantId, user.id, now);
    return { kind: 'opted_out' };
  }

  const recommendations = await ctx.ports.recommendations.listForPartner(input.tenantId, user.partnerId);
  const open = recommendations.find((r) => r.partnerUserId === user.id && r.status === 'delivered');

  if ((intent.kind === 'response' || intent.kind === 'response_with_amendment') && open) {
    const amendment = intent.kind === 'response_with_amendment' ? intent.amendment : null;
    await handleRecommendationResponse(
      {
        tenantId: input.tenantId,
        recommendationId: open.id,
        response: intent.response,
        surface: 'email',
        rawText: input.body,
        amendment,
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    return { kind: 'responded', response: intent.response, amendment };
  }

  if (intent.kind === 'question') {
    const result = await answerFromApprovedContent(
      { tenantId: input.tenantId, partnerId: user.partnerId, question: intent.text, surface: 'email' },
      { content: ctx.ports.content, llm: ctx.llm, clock: ctx.clock, ids: ctx.ids },
    );
    await ctx.ports.delivery.deliver({
      id: ctx.ids.next('dlv'),
      tenantId: input.tenantId,
      partnerUserId: user.id,
      surface: 'email',
      kind: 'answer',
      body: result.kind === 'answer'
        ? { answer: result.answer, sources: result.sources.map((x) => x.title) }
        : { answer: result.message, sources: [] },
      sentAt: now,
    });
    return result.kind === 'answer'
      ? { kind: 'answered', answer: result.answer, sources: result.sources.map((x) => x.title) }
      : { kind: 'gap_logged' };
  }

  return { kind: 'unparsed', routedToHuman: true };
}

function isPartnerResponse(action: string): action is PartnerResponse {
  return action === 'interested' || action === 'not_now' || action === 'not_my_account';
}
