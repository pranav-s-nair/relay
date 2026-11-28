import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { fireSignalForPartner } from '@jobs/signal-scan';
import { drainOutbox } from '@jobs/outbox-worker';
import { handleRecommendationResponse } from '@core/recommendations/respond';
import { submitRegistration } from '@core/registrations/service';
import { DEFAULT_RULES } from '@core/conflict/rules';

/**
 * spec.md §6 J1 — "the spine of the demo".
 *
 * Every assertion below is lifted from J1's acceptance list verbatim. If this file is green, J1
 * passed; if it is red, no amount of screen-sharing makes it true.
 */
describe('J1 — dormant tail partner receives a signal and acts (P1, P2, P3)', () => {
  let world: TestWorld;
  let partnerInteractions = 0;

  beforeAll(async () => {
    world = await buildWorld();
  });

  it('fires a qualifying signal for a partner with no CAM and no recent registrations', async () => {
    const { ctx, manifest, tenantId } = world;
    const demo = manifest.demoSlackPartner;

    const partner = await ctx.ports.partners.getPartner(tenantId, demo.partnerId);
    expect(partner?.camAssigned, 'demo partner must be unmanaged').toBe(false);

    const priorRegistrations = await ctx.ports.registrations.listForPartner(tenantId, demo.partnerId);
    const recentCutoff = new Date(world.clock.now().getTime() - 365 * 86_400_000);
    const recent = priorRegistrations.filter((r) => (r.submittedAt ?? r.createdAt) > recentCutoff);
    expect(recent, 'demo partner must be dormant for 12 months').toHaveLength(0);

    const { signalId, outcome } = await fireSignalForPartner(ctx, {
      tenantId, partnerId: demo.partnerId, accountId: demo.accountId, type: 'S1',
    });

    expect(signalId).toBeTruthy();
    expect(outcome?.kind, `pipeline abstained: ${JSON.stringify(outcome)}`).toBe('delivered');
  });

  it('delivers within 5 minutes, with at least one resolvable evidence item', async () => {
    const { ctx, manifest, tenantId } = world;
    const [recommendation] = await ctx.ports.recommendations
      .listForPartner(tenantId, manifest.demoSlackPartner.partnerId);
    expect(recommendation).toBeTruthy();

    const signal = await ctx.ports.signals.get(tenantId, recommendation!.signalId);
    const latencyMs = recommendation!.deliveredAt!.getTime() - signal!.firedAt.getTime();
    expect(latencyMs, 'J1: delivered within 5 minutes').toBeLessThanOrEqual(5 * 60 * 1000);

    expect(recommendation!.evidence.length).toBeGreaterThanOrEqual(1);
    for (const ref of recommendation!.evidence) {
      const resolved = await ctx.ports.evidence.resolve(tenantId, recommendation!.partnerId, ref);
      expect(resolved.found, `evidence ${ref.kind}:${ref.id} must resolve to a real record`).toBe(true);
      expect(resolved.visibleToPartner).toBe(true);
    }
    // P2: the evidence points at concrete CRM or overlap records, not at prose.
    expect(recommendation!.evidence.map((e) => e.kind)).toContain('overlap');
  });

  it('reaches the partner on Slack with no portal and no login anywhere in the message', () => {
    expect(world.slack.sent.length).toBeGreaterThanOrEqual(1);
    const message = world.slack.sent.at(-1)!;
    const text = message.rendered.plainText.toLowerCase();

    for (const forbidden of ['log in', 'login', 'sign in', 'portal', 'password', 'create an account']) {
      expect(text, `J1: no login wall — found "${forbidden}"`).not.toContain(forbidden);
    }
    expect(message.rendered.actionIds).toContain('interested');
  });

  it('completes the journey in <= 3 partner interactions, ending in a CRM record', async () => {
    const { ctx, manifest, tenantId } = world;
    const [recommendation] = await ctx.ports.recommendations
      .listForPartner(tenantId, manifest.demoSlackPartner.partnerId);

    // Interaction 1: the partner taps "Interested".
    partnerInteractions += 1;
    const responded = await handleRecommendationResponse(
      { tenantId, recommendationId: recommendation!.id, response: 'interested', surface: 'slack' },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    expect(responded.kind).toBe('draft_ready');
    const draft = responded.kind === 'draft_ready' ? responded.registration : null;
    expect(draft!.dealValue, 'draft must be pre-filled from vendor data').toBeGreaterThan(0);

    // Interaction 2: the partner confirms the pre-filled draft.
    partnerInteractions += 1;
    const submission = await submitRegistration(
      {
        tenantId, registrationId: draft!.id,
        confirmedByPartnerUserId: manifest.demoSlackPartner.partnerUserId, surface: 'slack',
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    // Assert the rule, not an incidental seed value: a clean registration inside the tier's
    // envelope auto-approves, and one above it goes to a human. Both reach the CRM.
    const envelope = DEFAULT_RULES.autoApprove.registered;
    const expected = draft!.dealValue <= envelope.maxDealValue ? 'auto_approved' : 'in_review';
    expect(submission.kind, `deal value ${draft!.dealValue} vs envelope ${envelope.maxDealValue}`)
      .toBe(expected);
    expect(submission.kind, 'a clean registration is never routed as conflicted')
      .not.toBe('conflicted');
    expect(partnerInteractions).toBeLessThanOrEqual(3);

    // The CRM write is queued, not inline. Draining it is the job layer's work.
    const drain = await drainOutbox(ctx);
    expect(drain.done).toBeGreaterThanOrEqual(1);

    const written = await world.crm.getRegistration(draft!.id);
    expect(written, 'J1: the registration must exist in the CRM').toBeTruthy();
  });

  it('attributes the CRM record to the right partner, account, source and signal_id', async () => {
    const { ctx, manifest, tenantId } = world;
    const registrations = await ctx.ports.registrations
      .listForPartner(tenantId, manifest.demoSlackPartner.partnerId);
    const created = registrations.find((r) => r.source === 'relay')!;

    expect(created.accountId).toBe(manifest.demoSlackPartner.accountId);
    expect(created.signalId, 'J1: originating signal_id is persisted').toBeTruthy();

    const crmRow = [...world.crm.registrations.values()]
      .find((r) => r.relayRegistrationId === created.id)!;
    expect(crmRow.source).toBe('relay');
    expect(crmRow.signalId).toBe(created.signalId);
    expect(crmRow.accountExternalId).toBeTruthy();
    expect(crmRow.partnerExternalId).toBeTruthy();

    // The mock CRM cannot hold signal_id in a field, so attribution degraded to a note —
    // by capability flag, with no vendor name anywhere in the decision.
    const attribution = world.crm.activities.find((a) => a.kind === 'relay_attribution');
    expect(attribution?.body).toContain(created.signalId!);
  });

  it('runs identically for a second tail partner with zero configuration changes (P3)', async () => {
    const { ctx, manifest, tenantId } = world;
    const second = manifest.demoEmailPartner;

    const before = world.email.sent.length;
    const { outcome } = await fireSignalForPartner(ctx, {
      tenantId, partnerId: second.partnerId, accountId: second.accountId, type: 'S1',
    });

    expect(outcome?.kind, `second partner abstained: ${JSON.stringify(outcome)}`).toBe('delivered');
    expect(world.email.sent.length).toBeGreaterThan(before);
  });
});
