import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { answerFromApprovedContent, retrieve, NO_MATERIAL_MESSAGE } from '@ai/enablement';
import { handleInboundEmail } from '@jobs/actions';
import * as s from '@db/schema';
import { eq } from 'drizzle-orm';

/**
 * spec.md §6 J6 — enablement answered in place.
 *
 * "No answer is produced from outside the approved corpus. An unanswerable question produces an
 * explicit 'I don't have approved material on this' plus a logged content gap — never a
 * plausible guess."
 */
describe('J6 — enablement answered in place (P2)', () => {
  let world: TestWorld;

  beforeAll(async () => {
    world = await buildWorld();
  });

  it('answers from approved content and names the asset it used', async () => {
    const { ctx, manifest, tenantId } = world;
    const result = await answerFromApprovedContent(
      {
        tenantId, partnerId: manifest.demoSlackPartner.partnerId,
        question: 'How does deal registration protection work?', surface: 'slack',
      },
      { content: ctx.ports.content, llm: ctx.llm, clock: ctx.clock, ids: ctx.ids },
    );

    expect(result.kind).toBe('answer');
    if (result.kind !== 'answer') return;

    expect(result.sources.length).toBeGreaterThanOrEqual(1);
    const asset = await ctx.ports.content.getAsset(tenantId, result.sources[0]!.id);
    expect(asset?.approved, 'the cited asset is a real, approved one').toBe(true);

    // The answer is drawn from that asset, not from somewhere else.
    const overlap = result.answer.toLowerCase().split(/\s+/)
      .filter((word) => word.length > 4 && asset!.body.toLowerCase().includes(word));
    expect(overlap.length).toBeGreaterThan(3);
  });

  it('declines and logs a gap when the corpus does not cover the question', async () => {
    const { ctx, manifest, tenantId } = world;
    const question = 'What is on your product roadmap for the next two quarters?';

    const result = await answerFromApprovedContent(
      { tenantId, partnerId: manifest.demoSlackPartner.partnerId, question, surface: 'slack' },
      { content: ctx.ports.content, llm: ctx.llm, clock: ctx.clock, ids: ctx.ids },
    );

    expect(result.kind).toBe('gap');
    expect(result.kind === 'gap' && result.message).toBe(NO_MATERIAL_MESSAGE);
    expect(result.kind === 'gap' && result.message).toMatch(/do not have approved material/i);

    const gaps = await ctx.ports.content.listGaps(tenantId);
    expect(gaps.map((g) => g.question)).toContain(question);
  });

  it('never calls the model at all when retrieval returns nothing', async () => {
    const { ctx, manifest, tenantId } = world;
    let called = false;
    const spyLlm = {
      id: 'spy',
      async complete() { called = true; return '{}'; },
    };

    await answerFromApprovedContent(
      {
        tenantId, partnerId: manifest.demoSlackPartner.partnerId,
        question: 'Who else is working the Zennor account right now?', surface: 'slack',
      },
      { content: ctx.ports.content, llm: spyLlm, clock: ctx.clock, ids: ctx.ids },
    );

    expect(called, 'no retrieval hits means no prompt is ever built').toBe(false);
  });

  it('discards an answer that cites an asset it was not given', async () => {
    const { ctx, manifest, tenantId } = world;
    const liar = {
      id: 'liar',
      async complete() {
        return JSON.stringify({ answer: 'Margins are 45% across every tier.', sourceAssetIds: ['asset_999'] });
      },
    };

    const result = await answerFromApprovedContent(
      {
        tenantId, partnerId: manifest.demoSlackPartner.partnerId,
        question: 'What are the margin bands by partner tier?', surface: 'slack',
      },
      { content: ctx.ports.content, llm: liar, clock: ctx.clock, ids: ctx.ids },
    );

    // A confident, plausible, uncited answer is exactly what J6 forbids.
    expect(result.kind).toBe('gap');
  });

  it('retrieves only approved assets', async () => {
    const { ctx, tenantId } = world;
    await ctx.db.insert(s.enablementAssets).values({
      id: 'asset_draft_1', tenantId, title: 'Unreleased pricing changes',
      body: 'Pricing will change next quarter with new margin bands for every partner tier.',
      topics: ['pricing', 'margin', 'tier'] as never,
      approved: false, version: 1, updatedAt: ctx.clock.now(),
    });

    const assets = await ctx.db.select().from(s.enablementAssets)
      .where(eq(s.enablementAssets.tenantId, tenantId));
    const hits = retrieve('What are the margin bands by partner tier?', assets.map((a) => ({
      id: a.id, tenantId: a.tenantId, title: a.title, body: a.body,
      topics: a.topics as string[], approved: a.approved, version: a.version,
    })));

    expect(hits.length).toBeGreaterThan(0);
    expect(hits.map((h) => h.id)).not.toContain('asset_draft_1');
  });

  it('answers a question that arrives as an email reply', async () => {
    const { ctx, manifest, tenantId } = world;
    const [user] = await ctx.db.select().from(s.partnerUsers)
      .where(eq(s.partnerUsers.id, manifest.demoEmailPartner.partnerUserId)).limit(1);

    const before = world.email.sent.length;
    const outcome = await handleInboundEmail(ctx, {
      tenantId, fromEmail: user!.email,
      body: 'Quick one — what are the margin bands by partner tier?',
    });

    expect(['answered', 'gap_logged']).toContain(outcome.kind);
    expect(world.email.sent.length, 'the partner gets a reply either way').toBeGreaterThan(before);
  });
});
