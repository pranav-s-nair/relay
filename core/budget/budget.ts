import type { BudgetPort, PartnerUserRecord } from '../ports/index';
import type { Clock, IdGenerator, SignalType, TenantId } from '../types';

/**
 * spec.md §10.4 — the partner attention budget.
 *
 * "A spam-shaped demo falsifies the whole thesis." These are functional requirements, so they
 * live in the domain and gate delivery, rather than being a setting someone forgot to switch on.
 */
export interface BudgetPolicy {
  maxTouchesPerWeek: number;
  quietHours: { startHour: number; endHour: number };
  ignoresBeforeDecay: number;
  decayPauseDays: number;
}

export const DEFAULT_BUDGET: BudgetPolicy = {
  maxTouchesPerWeek: 2,
  quietHours: { startHour: 19, endHour: 8 },
  ignoresBeforeDecay: 3,
  decayPauseDays: 30,
};

export type BudgetVerdict =
  | { allowed: true }
  | { allowed: false; reason: BudgetDenialReason; retryAfter?: Date };

export type BudgetDenialReason =
  | 'opted_out'
  | 'weekly_cap_reached'
  | 'quiet_hours'
  | 'signal_suppressed';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function checkBudget(
  input: {
    tenantId: TenantId;
    partnerUser: PartnerUserRecord;
    signalType: SignalType;
  },
  policy: BudgetPolicy,
  deps: { budget: BudgetPort; clock: Clock },
): Promise<BudgetVerdict> {
  const now = deps.clock.now();
  const { partnerUser } = input;

  // Honoured immediately and permanently (§10.4). Checked first: an opted-out partner is not
  // "over budget", they are gone, and nothing else should even be evaluated.
  if (partnerUser.optedOutAt) return { allowed: false, reason: 'opted_out' };

  const suppression = await deps.budget.activeSuppression(
    input.tenantId, partnerUser.partnerId, partnerUser.id, input.signalType, now,
  );
  if (suppression) {
    return { allowed: false, reason: 'signal_suppressed', retryAfter: suppression.pausedUntil ?? undefined };
  }

  const touches = await deps.budget.countTouchesSince(
    input.tenantId, partnerUser.id, new Date(now.getTime() - WEEK_MS),
  );
  if (touches >= policy.maxTouchesPerWeek) {
    return { allowed: false, reason: 'weekly_cap_reached', retryAfter: new Date(now.getTime() + WEEK_MS) };
  }

  if (inQuietHours(now, partnerUser.timezone, policy.quietHours)) {
    return { allowed: false, reason: 'quiet_hours', retryAfter: nextOpenHour(now, partnerUser.timezone, policy.quietHours) };
  }

  return { allowed: true };
}

export async function recordTouch(
  input: {
    tenantId: TenantId; partnerUserId: string; signalType: SignalType; recommendationId: string | null;
  },
  deps: { budget: BudgetPort; clock: Clock; ids: IdGenerator },
): Promise<void> {
  await deps.budget.recordTouch({
    id: deps.ids.next('touch'),
    tenantId: input.tenantId,
    partnerUserId: input.partnerUserId,
    signalType: input.signalType,
    recommendationId: input.recommendationId,
    sentAt: deps.clock.now(),
  });
}

/** §10.4 decay: three consecutive ignores pauses that signal type for 30 days. */
export async function applyDecayIfIgnored(
  input: { tenantId: TenantId; partnerId: string; partnerUserId: string; signalType: SignalType },
  policy: BudgetPolicy,
  deps: { budget: BudgetPort; clock: Clock; ids: IdGenerator },
): Promise<boolean> {
  const now = deps.clock.now();
  const ignores = await deps.budget.countConsecutiveIgnores(
    input.tenantId, input.partnerUserId, input.signalType, now,
  );
  if (ignores < policy.ignoresBeforeDecay) return false;

  await deps.budget.suppress({
    id: deps.ids.next('sup'),
    tenantId: input.tenantId,
    partnerId: input.partnerId,
    partnerUserId: input.partnerUserId,
    signalType: input.signalType,
    pausedUntil: new Date(now.getTime() + policy.decayPauseDays * 86_400_000),
    reason: 'decay',
    createdAt: now,
  });
  return true;
}

/* ------------------------------------------------------------ quiet hours */

export function hourInTimezone(at: Date, timezone: string): number {
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: timezone });
    return Number(fmt.format(at));
  } catch {
    return at.getUTCHours();
  }
}

export function inQuietHours(at: Date, timezone: string, q: BudgetPolicy['quietHours']): boolean {
  const hour = hourInTimezone(at, timezone);
  // Quiet hours wrap midnight: 19:00 -> 08:00.
  return q.startHour > q.endHour
    ? hour >= q.startHour || hour < q.endHour
    : hour >= q.startHour && hour < q.endHour;
}

function nextOpenHour(at: Date, timezone: string, q: BudgetPolicy['quietHours']): Date {
  let candidate = new Date(at.getTime());
  for (let i = 0; i < 48; i++) {
    candidate = new Date(candidate.getTime() + 3_600_000);
    if (!inQuietHours(candidate, timezone, q)) return candidate;
  }
  return candidate;
}
