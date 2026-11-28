import { drainOutbox } from './outbox-worker';
import type { AppContext } from './runtime';

/**
 * Drain a small slice of the outbox from the request path.
 *
 * Why this exists: on Vercel's Hobby plan a cron job runs once a day, which cannot carry J1's
 * "delivered within 5 minutes". Rather than pretend otherwise, outbound work is kicked right
 * after the request that created it — inside `after()`, so the response has already been sent and
 * Slack's 3-second budget is untouched (docs/crons.md).
 *
 * This is an optimisation and is allowed to fail. The outbox row is the durable record; the
 * scheduled sweep is the safety net; idempotency keys make a double drain a no-op. Never await
 * this in a path whose latency matters, and never treat its failure as the request's failure.
 */
export async function kickOutbox(ctx: AppContext, limit = 5): Promise<void> {
  try {
    await drainOutbox(ctx, { limit });
  } catch (error) {
    console.error('[outbox.kick] deferred drain failed; the scheduled sweep will retry', error);
  }
}
