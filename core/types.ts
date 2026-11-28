/** Shared domain vocabulary. No storage, no transport, no vendor names. */

export type TenantId = string;
export type PartnerId = string;
export type PartnerUserId = string;
export type AccountId = string;
export type SignalId = string;
export type RecommendationId = string;
export type RegistrationId = string;

export const TIERS = ['strategic', 'gold', 'silver', 'registered'] as const;
export type Tier = (typeof TIERS)[number];

export const SURFACES = ['slack', 'email'] as const;
export type Surface = (typeof SURFACES)[number];

export const SIGNAL_TYPES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const;
export type SignalType = (typeof SIGNAL_TYPES)[number];

export const SIGNAL_NAMES: Record<SignalType, string> = {
  S1: 'Account overlap',
  S2: 'Renewal / expansion window',
  S3: 'Lookalike in territory',
  S4: 'Stalled registration',
  S5: 'Displacement trigger',
  S6: 'Enablement gap',
};

/**
 * spec.md §9.1: evidence is a *resolvable reference to a real record*, not a sentence.
 * If `resolve()` cannot find the record, the recommendation does not ship (§9.2).
 */
export type EvidenceKind = 'account' | 'opportunity' | 'overlap' | 'registration' | 'asset';

export interface EvidenceRef {
  kind: EvidenceKind;
  id: string;
  /** What the partner sees. Must be safe to show to *this* partner. */
  label: string;
}

export type RegistrationStatus =
  | 'draft' | 'submitted' | 'auto_approved' | 'in_review'
  | 'conflicted' | 'approved' | 'rejected' | 'withdrawn' | 'expired';

export type PartnerResponse = 'interested' | 'not_now' | 'not_my_account';

/** spec.md §9.4. Tiers 2 and 3 are not configurable upward in v1. */
export enum AutonomyTier {
  /** Detect, recommend, draft, answer from approved content. */
  Automatic = 0,
  /** Submit a registration, book a meeting, update a draft. Partner confirms. */
  PartnerConfirms = 1,
  /** Approve a registration, award MDF, change tier, anything with money. Vendor human. */
  VendorApproves = 2,
  /** Adjudicate channel conflict. Deterministic rules + human. Never AI. */
  NeverAutomated = 3,
}

export interface Clock { now(): Date; }

export const systemClock: Clock = { now: () => new Date() };

/** Deterministic clock. The demo cannot depend on luck (spec.md §12). */
export function fixedClock(start: Date): Clock & { advance(ms: number): void } {
  let t = start.getTime();
  return { now: () => new Date(t), advance: (ms: number) => { t += ms; } };
}

export interface IdGenerator { next(prefix: string): string; }

/** Seeded, so a reset produces a byte-identical world (plan.md Phase 0 exit). */
export function deterministicIds(seed = 1): IdGenerator {
  const counters = new Map<string, number>();
  return {
    next(prefix: string) {
      const n = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, n);
      return `${prefix}_${seed}${n.toString().padStart(6, '0')}`;
    },
  };
}

export class DomainError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'DomainError';
  }
}
