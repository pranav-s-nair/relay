import { onboardPartner, type OnboardingResult } from '@core/partners/onboarding';
import type { AppContext } from './runtime';
import { scanPartners } from './signal-scan';

/**
 * spec.md §6 J5 — zero-touch onboarding, demonstrated by running it for 50 partners in a batch.
 *
 * plan.md §1: no job is one long function. The batch is a chunked generator — each call does a
 * bounded slice and hands back what is left, so the queue drives it and no single invocation
 * approaches the function duration limit. Cost per partner is constant; the chunk size is the
 * only thing that changes as the base grows.
 */
export const DEFAULT_CHUNK_SIZE = 10;

export interface BatchResult {
  processed: OnboardingResult[];
  remaining: string[];
  reachable: number;
  unreachable: number;
  manualStepsTotal: number;
}

export async function onboardChunk(
  ctx: AppContext,
  input: { tenantId: string; partnerIds: string[]; chunkSize?: number; scanAfterOnboard?: boolean },
): Promise<BatchResult> {
  const size = input.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const chunk = input.partnerIds.slice(0, size);
  const remaining = input.partnerIds.slice(size);

  const processed: OnboardingResult[] = [];
  for (const partnerId of chunk) {
    processed.push(await onboardPartner(
      { tenantId: input.tenantId, partnerId },
      { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
    ));
  }

  if (input.scanAfterOnboard) {
    // J5's acceptance ends at "first delivered recommendation", so the scan is part of the
    // journey, not a follow-up someone has to remember to run.
    await scanPartners(ctx, {
      tenantId: input.tenantId,
      partnerIds: processed.filter((p) => p.reachable).map((p) => p.partnerId),
    });
  }

  return {
    processed,
    remaining,
    reachable: processed.filter((p) => p.reachable).length,
    unreachable: processed.filter((p) => !p.reachable).length,
    manualStepsTotal: processed.reduce((sum, p) => sum + p.manualStepsRequired, 0),
  };
}

/** Drives the chunks to completion. In production the queue does this; here it is one call. */
export async function onboardBatch(
  ctx: AppContext,
  input: { tenantId: string; partnerIds: string[]; chunkSize?: number; scanAfterOnboard?: boolean },
): Promise<BatchResult> {
  let remaining = input.partnerIds;
  const processed: OnboardingResult[] = [];
  let guard = 0;

  while (remaining.length > 0 && guard++ < 1000) {
    const result = await onboardChunk(ctx, { ...input, partnerIds: remaining });
    processed.push(...result.processed);
    remaining = result.remaining;
  }

  return {
    processed,
    remaining,
    reachable: processed.filter((p) => p.reachable).length,
    unreachable: processed.filter((p) => !p.reachable).length,
    manualStepsTotal: processed.reduce((sum, p) => sum + p.manualStepsRequired, 0),
  };
}
