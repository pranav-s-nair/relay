import { and, eq } from 'drizzle-orm';
import * as s from '@db/schema';
import { detectAll, toSignalRecord } from '@core/signals/detectors';
import { runRecommendationPipeline, type PipelineOutcome } from '@core/recommendations/pipeline';
import type { AppContext } from './runtime';

/**
 * The scheduled scan (plan.md §1).
 *
 * Chunked by design: `partnerIds` is explicit and the caller decides how many go in one unit of
 * work. No invocation of this function is open-ended, so nothing here can run into the function
 * duration limit as the partner base grows.
 */
export interface ScanResult {
  partnersScanned: number;
  signalsFired: number;
  delivered: number;
  abstained: Record<string, number>;
}

export async function scanPartners(
  ctx: AppContext,
  input: { tenantId: string; partnerIds: string[] },
): Promise<ScanResult> {
  const result: ScanResult = { partnersScanned: 0, signalsFired: 0, delivered: 0, abstained: {} };
  const now = ctx.clock.now();

  for (const partnerId of input.partnerIds) {
    result.partnersScanned += 1;

    const candidates = await detectAll(input.tenantId, partnerId, {
      crmMirror: ctx.ports.crmMirror,
      registrations: ctx.ports.registrations,
      clock: ctx.clock,
    });

    for (const candidate of candidates) {
      // Do not re-fire a signal we have already raised for this partner on this account.
      const existing = await ctx.db.select().from(s.signals).where(and(
        eq(s.signals.tenantId, input.tenantId),
        eq(s.signals.partnerId, partnerId),
        eq(s.signals.type, candidate.type),
        eq(s.signals.subjectRef, candidate.subjectRef),
      )).limit(1);
      if (existing.length > 0) continue;

      const record = toSignalRecord(candidate, input.tenantId, ctx.ids, now);
      await ctx.ports.signals.create(record);
      result.signalsFired += 1;

      const outcome = await runRecommendationPipeline(
        { tenantId: input.tenantId, signalId: record.id },
        { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids, generator: ctx.generator },
      );
      tally(result, outcome);
    }
  }
  return result;
}

/** Fire one named signal for one partner. The demo's step 3, and the hand-fire in the runbook. */
export async function fireSignalForPartner(
  ctx: AppContext,
  input: { tenantId: string; partnerId: string; accountId?: string; type?: 'S1' | 'S2' | 'S4' },
): Promise<{ signalId: string | null; outcome: PipelineOutcome | null }> {
  const candidates = await detectAll(input.tenantId, input.partnerId, {
    crmMirror: ctx.ports.crmMirror,
    registrations: ctx.ports.registrations,
    clock: ctx.clock,
  });

  const candidate = candidates.find((c) =>
    (!input.type || c.type === input.type) && (!input.accountId || c.subjectRef === input.accountId));
  if (!candidate) return { signalId: null, outcome: null };

  const record = toSignalRecord(candidate, input.tenantId, ctx.ids, ctx.clock.now());
  await ctx.ports.signals.create(record);

  const outcome = await runRecommendationPipeline(
    { tenantId: input.tenantId, signalId: record.id },
    { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids, generator: ctx.generator },
  );
  return { signalId: record.id, outcome };
}

function tally(result: ScanResult, outcome: PipelineOutcome): void {
  if (outcome.kind === 'delivered') {
    result.delivered += 1;
    return;
  }
  result.abstained[outcome.reason] = (result.abstained[outcome.reason] ?? 0) + 1;
}
