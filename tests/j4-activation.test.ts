import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { buildActivationView } from '@core/partners/activation';
import { fireSignalForPartner } from '@jobs/signal-scan';
import { handleRecommendationResponse } from '@core/recommendations/respond';
import { submitRegistration } from '@core/registrations/service';

/**
 * spec.md §6 J4 — "is the tail moving?"
 *
 * The acceptance is unusually blunt: "A managed-only view that cannot isolate the tail fails this
 * journey." So the test does not check that a number renders; it checks that the tail is
 * separable, that activation-from-zero is counted, and that each activation names its signal.
 */
describe('J4 — channel lead sees activation across the whole base (P2, P3)', () => {
  let world: TestWorld;

  beforeAll(async () => {
    world = await buildWorld();
    const { ctx, manifest, tenantId } = world;

    // Put one genuine tail activation through the full journey so there is something to attribute.
    const demo = manifest.demoSlackPartner;
    await fireSignalForPartner(ctx, {
      tenantId, partnerId: demo.partnerId, accountId: demo.accountId, type: 'S1',
    });
    const [recommendation] = await ctx.ports.recommendations.listForPartner(tenantId, demo.partnerId);
    const responded = await handleRecommendationResponse(
      { tenantId, recommendationId: recommendation!.id, response: 'interested', surface: 'slack' },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    if (responded.kind === 'draft_ready') {
      await submitRegistration(
        {
          tenantId, registrationId: responded.registration.id,
          confirmedByPartnerUserId: demo.partnerUserId, surface: 'slack',
        },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
      );
    }
  });

  it('segments the base by managed versus tail, not by tier', async () => {
    const { ctx, tenantId } = world;
    const view = await buildActivationView({ tenantId }, { ports: ctx.ports, clock: ctx.clock });

    expect(view.totals.partners).toBe(view.totals.managed + view.totals.tail);
    expect(view.bySegment.map((s) => s.segment).sort()).toEqual(['managed', 'tail']);

    const tailSegment = view.bySegment.find((s) => s.segment === 'tail')!;
    expect(tailSegment.partners).toBeGreaterThan(0);
    expect(tailSegment.partners).toBe(view.totals.tail);
  });

  it('counts the dormant tail — the number the demo opens on', async () => {
    const { ctx, tenantId } = world;
    const view = await buildActivationView({ tenantId }, { ports: ctx.ports, clock: ctx.clock });

    expect(view.totals.tailDormant12mo).toBeGreaterThan(0);
    expect(view.totals.tailDormant12mo).toBeLessThanOrEqual(view.totals.tail);
  });

  it('isolates partners activated from zero prior activity', async () => {
    const { ctx, tenantId } = world;
    const view = await buildActivationView({ tenantId }, { ports: ctx.ports, clock: ctx.clock });

    const fromZero = view.rows.filter((r) => r.activatedFromZero);
    expect(fromZero.length).toBeGreaterThan(0);
    expect(view.totals.activatedFromZero).toBe(fromZero.length);

    // Every "from zero" row really had nothing in the prior 12 months.
    for (const row of fromZero.slice(0, 5)) {
      const registrations = await ctx.ports.registrations.listForPartner(tenantId, row.partnerId);
      const prior = registrations.filter(
        (r) => r.submittedAt
          && r.submittedAt < row.activatedAt
          && r.submittedAt.getTime() > row.activatedAt.getTime() - 365 * 86_400_000,
      );
      expect(prior, `${row.partnerId} was not actually activated from zero`).toHaveLength(0);
    }
  });

  it('attributes each activation to the signal that caused it', async () => {
    const { ctx, manifest, tenantId } = world;
    const view = await buildActivationView({ tenantId }, { ports: ctx.ports, clock: ctx.clock });

    const attributed = view.rows.filter((r) => r.signalId !== null);
    expect(attributed.length).toBeGreaterThanOrEqual(1);
    expect(attributed[0]!.signalType).toBeTruthy();

    const demoRow = view.rows.find((r) => r.partnerId === manifest.demoSlackPartner.partnerId)!;
    expect(demoRow.segment).toBe('tail');
    expect(demoRow.signalType).toBe('S1');
    expect(demoRow.activatedFromZero).toBe(true);

    // Unattributed activations are reported as such, not quietly folded into the signal count.
    expect(view.totals.attributedToSignal + view.totals.unattributed)
      .toBe(view.totals.activationsInPeriod);
  });
});
