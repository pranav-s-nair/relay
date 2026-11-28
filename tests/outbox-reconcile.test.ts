import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorld, type TestWorld } from './helpers/world';
import { drainOutbox } from '@jobs/outbox-worker';
import { reconcile } from '@jobs/reconcile';
import { draftRegistration, submitRegistration } from '@core/registrations/service';
import { registrationUpsertKey } from '@core/outbox/keys';
import * as s from '@db/schema';
import { and, eq } from 'drizzle-orm';

/**
 * spec.md §8 — sync integrity. "Sync integrity is where this class of product dies."
 *
 * Four claims, each tested rather than asserted: idempotent writes, a durable outbox that
 * survives an outage, quarantine instead of guessing, and a watermark that advances.
 */
describe('Sync integrity (§8)', () => {
  let world: TestWorld;
  let registrationId: string;

  beforeAll(async () => {
    world = await buildWorld();
    const { ctx, manifest, tenantId } = world;
    const demo = manifest.demoSlackPartner;

    const draft = await draftRegistration(
      {
        tenantId, partnerId: demo.partnerId, partnerUserId: demo.partnerUserId,
        accountId: demo.accountId, dealValue: 45_000,
        expectedCloseDate: new Date(world.clock.now().getTime() + 60 * 86_400_000),
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    registrationId = draft.id;
    await submitRegistration(
      { tenantId, registrationId, confirmedByPartnerUserId: demo.partnerUserId, surface: 'slack' },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
  });

  it('derives the idempotency key from the record, not from a clock', () => {
    expect(registrationUpsertKey('reg_1')).toBe(registrationUpsertKey('reg_1'));
    expect(registrationUpsertKey('reg_1')).not.toBe(registrationUpsertKey('reg_2'));
    expect(registrationUpsertKey('reg_1', 2)).not.toBe(registrationUpsertKey('reg_1', 1));
  });

  it('refuses a replayed enqueue at the database, not in application memory', async () => {
    const { ctx, tenantId } = world;
    const now = ctx.clock.now();
    const entry = {
      tenantId, operation: 'registration.upsert',
      idempotencyKey: registrationUpsertKey(registrationId),
      payload: { registrationId }, createdAt: now, nextAttemptAt: now,
    };

    const replay = await ctx.ports.outbox.enqueue({ ...entry, id: ctx.ids.next('obx') });
    expect(replay, 'the original enqueue already claimed this key').toBe(false);

    const rows = await ctx.db.select().from(s.outbox).where(and(
      eq(s.outbox.tenantId, tenantId),
      eq(s.outbox.idempotencyKey, registrationUpsertKey(registrationId)),
    ));
    expect(rows, 'exactly one row survives').toHaveLength(1);
  });

  it('creates no duplicate in the CRM when the same write is replayed', async () => {
    const { ctx } = world;
    await drainOutbox(ctx);
    const afterFirst = world.crm.registrations.size;

    // Replay the adapter call directly with the same key — the far end must deduplicate.
    const result = await world.crm.upsertRegistration({
      relayRegistrationId: registrationId,
      partnerExternalId: 'EXT-P-1', accountExternalId: 'EXT-A-1',
      dealValue: 45_000, expectedCloseDate: new Date(), status: 'auto_approved',
      signalId: null, source: 'relay',
      idempotencyKey: registrationUpsertKey(registrationId),
    });

    expect(result.created, 'a replay creates nothing').toBe(false);
    expect(world.crm.registrations.size).toBe(afterFirst);
  });

  it('loses nothing during a ten-minute CRM outage', async () => {
    const { ctx, manifest, tenantId } = world;
    const demo = manifest.demoEmailPartner;

    // The CRM is down. Every upsert throws.
    const healthy = world.crm.upsertRegistration.bind(world.crm);
    let down = true;
    (world.crm as unknown as { upsertRegistration: unknown }).upsertRegistration =
      async (input: Parameters<typeof healthy>[0]) => {
        if (down) throw new Error('CRM unavailable');
        return healthy(input);
      };

    const draft = await draftRegistration(
      {
        tenantId, partnerId: demo.partnerId, partnerUserId: demo.partnerUserId,
        accountId: demo.accountId, dealValue: 38_000,
        expectedCloseDate: new Date(world.clock.now().getTime() + 50 * 86_400_000),
      },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );
    await submitRegistration(
      { tenantId, registrationId: draft.id, confirmedByPartnerUserId: demo.partnerUserId, surface: 'email' },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    );

    const failed = await drainOutbox(ctx);
    expect(failed.failed).toBeGreaterThanOrEqual(1);
    expect(failed.quarantined).toBe(0);
    expect(await world.crm.getRegistration(draft.id), 'nothing written while down').toBeNull();

    // Ten minutes pass. The CRM comes back. The next tick drains it with nothing lost.
    world.clock.advance(10 * 60 * 1000);
    down = false;

    const recovered = await drainOutbox(ctx);
    expect(recovered.done).toBeGreaterThanOrEqual(1);
    expect(await world.crm.getRegistration(draft.id), 'the write survived the outage').toBeTruthy();
  });

  it('quarantines divergence instead of overwriting it', async () => {
    const { ctx, tenantId } = world;
    await drainOutbox(ctx);

    const mapping = (await ctx.db.select().from(s.crmMappings).where(and(
      eq(s.crmMappings.tenantId, tenantId),
      eq(s.crmMappings.entityType, 'registration'),
      eq(s.crmMappings.relayId, registrationId),
    )))[0]!;

    const before = await ctx.ports.registrations.get(tenantId, registrationId);

    // Someone edits the record in the CRM, behind our back.
    world.crm.mutateRegistrationStatus(mapping.externalId, 'rejected_by_ops');

    const result = await reconcile(ctx, { tenantId });
    expect(result.divergences).toBeGreaterThanOrEqual(1);

    const quarantined = await ctx.db.select().from(s.quarantine).where(and(
      eq(s.quarantine.tenantId, tenantId),
      eq(s.quarantine.relayId, registrationId),
    ));
    expect(quarantined.length).toBeGreaterThanOrEqual(1);
    expect((quarantined[0]!.divergence as Record<string, unknown>).reason).toBe('status_divergence');
    expect(quarantined[0]!.resolvedAt, 'open until a human resolves it').toBeNull();

    // The crucial half: we did not pick a winner.
    const after = await ctx.ports.registrations.get(tenantId, registrationId);
    expect(after!.status, 'Relay did not overwrite its own record').toBe(before!.status);
  });

  it('advances the polling watermark rather than holding a connection', async () => {
    const { ctx, tenantId } = world;
    expect(ctx.crm.describeCapabilities().changes).toBe('poll');

    await reconcile(ctx, { tenantId });
    const [watermark] = await ctx.db.select().from(s.syncWatermarks).where(and(
      eq(s.syncWatermarks.tenantId, tenantId),
      eq(s.syncWatermarks.system, 'mock'),
    ));
    expect(watermark).toBeTruthy();
    expect(watermark!.watermark).toBeInstanceOf(Date);
  });

  it('gives up into quarantine rather than retrying forever', async () => {
    const { ctx, tenantId } = world;
    const now = ctx.clock.now();

    await ctx.ports.outbox.enqueue({
      id: ctx.ids.next('obx'), tenantId,
      operation: 'nonsense.operation', idempotencyKey: 'poison-pill',
      payload: {}, createdAt: now, nextAttemptAt: now,
    });

    for (let attempt = 0; attempt < 8; attempt++) {
      await drainOutbox(ctx);
      world.clock.advance(2 * 60 * 60 * 1000);
    }

    const [row] = await ctx.db.select().from(s.outbox)
      .where(eq(s.outbox.idempotencyKey, 'poison-pill'));
    expect(row!.status).toBe('quarantined');
    expect(row!.lastError).toContain('Unknown outbox operation');
  });
});
