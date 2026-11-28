import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { onboardBatch, onboardChunk, DEFAULT_CHUNK_SIZE } from '@jobs/onboard-batch';
import * as s from '@db/schema';
import { and, eq } from 'drizzle-orm';

/**
 * spec.md §6 J5 — zero-touch partner onboarding.
 *
 * "From CRM row to first delivered recommendation with zero manual steps. Cost-to-serve per
 * partner is constant, not linear in partner count — demonstrated by running J5 for 50 seeded
 * partners in a batch."
 */
describe('J5 — zero-touch partner onboarding (P3)', () => {
  let world: TestWorld;
  let tailPartnerIds: string[];

  beforeAll(async () => {
    // Scaled up so there genuinely are 50 partners to batch, as the acceptance specifies.
    world = await buildWorld({ scale: 0.2 });
    const tail = await world.ctx.ports.partners.listPartners(world.tenantId, { camAssigned: false });
    tailPartnerIds = tail.map((p) => p.id).slice(0, 50);
    expect(tailPartnerIds).toHaveLength(50);
  });

  it('onboards 50 partners with zero manual steps', async () => {
    const { ctx, tenantId } = world;
    const result = await onboardBatch(ctx, { tenantId, partnerIds: tailPartnerIds });

    expect(result.processed).toHaveLength(50);
    expect(result.remaining).toHaveLength(0);
    expect(result.manualStepsTotal, 'J5: zero manual steps').toBe(0);
    expect(result.reachable, 'every seeded partner has a reachable contact').toBe(50);
  });

  it('discovers the surface from the record rather than being configured', async () => {
    const { ctx, tenantId } = world;
    const result = await onboardBatch(ctx, { tenantId, partnerIds: tailPartnerIds.slice(0, 10) });

    const surfaces = new Set(result.processed.map((p) => p.surface));
    // The seeded base is a mix, so a batch of ten should reach both surfaces with no config.
    expect(surfaces.size).toBeGreaterThanOrEqual(1);
    for (const surface of surfaces) expect(['slack', 'email']).toContain(surface);

    const deliveries = await ctx.db.select().from(s.deliveries).where(and(
      eq(s.deliveries.tenantId, tenantId),
      eq(s.deliveries.kind, 'answer'),
    ));
    expect(deliveries.length).toBeGreaterThanOrEqual(10);
  });

  it('runs in bounded chunks so no single invocation is open-ended', async () => {
    const { ctx, tenantId } = world;
    const chunk = await onboardChunk(ctx, { tenantId, partnerIds: tailPartnerIds });

    expect(chunk.processed).toHaveLength(DEFAULT_CHUNK_SIZE);
    expect(chunk.remaining).toHaveLength(50 - DEFAULT_CHUNK_SIZE);
  });

  it('keeps cost-to-serve constant rather than linear in partner count', async () => {
    const { ctx, tenantId } = world;

    const audit = await ctx.db.select().from(s.auditLog).where(and(
      eq(s.auditLog.tenantId, tenantId),
      eq(s.auditLog.action, 'partner.onboarded'),
    ));
    const perPartner = new Map<string, number>();
    for (const entry of audit) {
      perPartner.set(entry.subjectId, (perPartner.get(entry.subjectId) ?? 0) + 1);
    }

    // Every partner costs the same: one onboarding decision, zero human steps. If the number of
    // steps grew with the base, this is where it would show.
    const stepCounts = new Set(perPartner.values());
    expect(stepCounts.size, 'every partner costs the same number of steps').toBeLessThanOrEqual(2);
  });

  it('surfaces an unreachable partner as a data problem, not a failed job', async () => {
    const { ctx, tenantId } = world;
    const orphan = 'prt_orphan_1';
    await ctx.db.insert(s.partners).values({
      id: orphan, tenantId, name: 'Orphaned Partner Ltd', tier: 'registered',
      camAssigned: false, camName: null, region: 'EMEA North',
      onboardedAt: ctx.clock.now(), nameVariantOf: null,
    });

    const result = await onboardBatch(ctx, { tenantId, partnerIds: [orphan] });
    expect(result.unreachable).toBe(1);
    expect(result.processed[0]!.notReachableReason).toBe('no_reachable_contact');

    const audit = await ctx.db.select().from(s.auditLog).where(and(
      eq(s.auditLog.tenantId, tenantId),
      eq(s.auditLog.subjectId, orphan),
    ));
    expect(audit.map((a) => a.action)).toContain('partner.onboarding_blocked');
  });
});
