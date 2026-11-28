import type { AppContext } from './runtime';
import { attributionStrategyFor, encodeAttributionNote } from '@adapters/crm/contract';
import { recordDecision } from '@core/audit/record';
import { and, eq } from 'drizzle-orm';
import * as s from '@db/schema';

/**
 * The outbox drain (spec.md §8, plan.md §1).
 *
 * This is the piece that makes a serverless host survivable: nothing writes to the CRM inline.
 * A function can die mid-flight and the intent is still on disk with its idempotency key, so the
 * next tick picks it up and the far end deduplicates. Ten minutes of CRM downtime loses nothing.
 */
const MAX_ATTEMPTS = 6;
const BACKOFF_MS = [0, 30_000, 120_000, 600_000, 1_800_000, 3_600_000];

export interface DrainResult {
  claimed: number;
  done: number;
  failed: number;
  quarantined: number;
}

export async function drainOutbox(
  ctx: AppContext,
  options: { limit?: number } = {},
): Promise<DrainResult> {
  const now = ctx.clock.now();
  const batch = await ctx.ports.outbox.claimDue(now, options.limit ?? 25);
  const result: DrainResult = { claimed: batch.length, done: 0, failed: 0, quarantined: 0 };

  for (const entry of batch) {
    try {
      const outcome = await handle(ctx, entry);
      await ctx.ports.outbox.markDone(entry.id, outcome, ctx.clock.now());
      result.done += 1;
    } catch (error) {
      const attempts = entry.attempts + 1;
      const backoff = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)]!;
      const giveUp = attempts >= MAX_ATTEMPTS;
      await ctx.ports.outbox.markFailed(
        entry.id,
        String(error instanceof Error ? error.message : error),
        giveUp ? null : new Date(ctx.clock.now().getTime() + backoff),
        ctx.clock.now(),
      );
      if (giveUp) {
        // §8: "Quarantine, not guess." After the retries are spent a human gets it, and the
        // product does not invent a resolution.
        result.quarantined += 1;
        await ctx.db.insert(s.quarantine).values({
          id: ctx.ids.next('qtn'),
          tenantId: entry.tenantId,
          entityType: entry.operation,
          relayId: String(entry.payload.registrationId ?? entry.id),
          externalId: null,
          divergence: { reason: 'outbox_exhausted', error: String(error) } as never,
          detectedAt: ctx.clock.now(),
          resolvedAt: null,
          resolvedBy: null,
        });
      } else {
        result.failed += 1;
      }
    }
  }
  return result;
}

async function handle(
  ctx: AppContext,
  entry: { id: string; tenantId: string; operation: string; idempotencyKey: string; payload: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  switch (entry.operation) {
    case 'registration.upsert':
      return upsertRegistration(ctx, entry);
    case 'recommendation.deliver':
      // Delivery already happened synchronously in the pipeline; this row is the durable record
      // that it was meant to, so a lost send can be replayed from here.
      return { acknowledged: true };
    default:
      throw new Error(`Unknown outbox operation: ${entry.operation}`);
  }
}

async function upsertRegistration(
  ctx: AppContext,
  entry: { tenantId: string; idempotencyKey: string; payload: Record<string, unknown> },
): Promise<Record<string, unknown>> {
  const payload = entry.payload as {
    registrationId: string; partnerId: string; accountId: string; dealValue: number;
    expectedCloseDate: string; status: string; signalId: string | null;
  };

  const [partnerMapping] = await ctx.db.select().from(s.crmMappings).where(and(
    eq(s.crmMappings.tenantId, entry.tenantId),
    eq(s.crmMappings.entityType, 'partner'),
    eq(s.crmMappings.relayId, payload.partnerId),
    eq(s.crmMappings.system, ctx.crm.describeCapabilities().id),
  )).limit(1);

  const [accountMapping] = await ctx.db.select().from(s.crmMappings).where(and(
    eq(s.crmMappings.tenantId, entry.tenantId),
    eq(s.crmMappings.entityType, 'account'),
    eq(s.crmMappings.relayId, payload.accountId),
    eq(s.crmMappings.system, ctx.crm.describeCapabilities().id),
  )).limit(1);

  const result = await ctx.crm.upsertRegistration({
    relayRegistrationId: payload.registrationId,
    partnerExternalId: partnerMapping?.externalId ?? payload.partnerId,
    accountExternalId: accountMapping?.externalId ?? payload.accountId,
    dealValue: payload.dealValue,
    expectedCloseDate: new Date(payload.expectedCloseDate),
    status: payload.status,
    signalId: payload.signalId,
    source: 'relay',
    idempotencyKey: entry.idempotencyKey,
  });

  const capabilities = ctx.crm.describeCapabilities();
  // Degradation by flag, not by vendor name: if the CRM cannot hold signal_id in a field, the
  // attribution rides on an activity note that we can read back. J1's acceptance holds either way.
  if (attributionStrategyFor(capabilities) === 'structured_note' && capabilities.supportsActivityWrite) {
    await ctx.crm.writeActivity({
      subjectExternalId: result.externalId,
      subjectType: 'registration',
      kind: 'relay_attribution',
      body: encodeAttributionNote({
        signalId: payload.signalId, relayRegistrationId: payload.registrationId,
      }),
      occurredAt: ctx.clock.now(),
      idempotencyKey: `${entry.idempotencyKey}:attr`,
    });
  }

  await ctx.db.insert(s.crmMappings).values({
    id: ctx.ids.next('map'),
    tenantId: entry.tenantId,
    entityType: 'registration',
    relayId: payload.registrationId,
    system: capabilities.id,
    externalId: result.externalId,
    syncedAt: ctx.clock.now(),
  }).onConflictDoNothing();

  await recordDecision(
    { audit: ctx.ports.audit, clock: ctx.clock, ids: ctx.ids },
    {
      tenantId: entry.tenantId,
      actorType: 'system',
      actorId: null,
      action: 'crm.registration_written',
      subjectType: 'registration',
      subjectId: payload.registrationId,
      inputs: {
        system: capabilities.id,
        externalId: result.externalId,
        created: result.created,
        attributionStrategy: result.attributionStrategy,
        signalId: payload.signalId,
      },
    },
  );

  return { externalId: result.externalId, created: result.created, attributionStrategy: result.attributionStrategy };
}
