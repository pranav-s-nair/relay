import type { Tier } from '../types';

/**
 * spec.md §10.2 — channel conflict. Deterministic rules only.
 *
 * Authored by channel ops, versioned, and every evaluation logs the version that ran. The minimum
 * set the spec names is all three rules below. Everything here is data: adding a rule means a new
 * version row, not a deploy.
 */
export interface ConflictRuleSet {
  /** Per-tier protection window. spec.md §10.2 default is 90 days. */
  protectionWindowDays: Record<Tier, number>;
  /** Opportunity stages that count as an active direct motion by the vendor. */
  activeDirectStages: string[];
  /** Named-account exclusion list is enforced. */
  enforceNamedAccounts: boolean;
  /**
   * §6 J3 step 3: clean registrations auto-approve only inside the tier's envelope.
   * A registration outside the envelope is not a conflict — it is a human decision.
   */
  autoApprove: Record<Tier, { enabled: boolean; maxDealValue: number; maxDaysToClose: number }>;
}

export const DEFAULT_RULES: ConflictRuleSet = {
  protectionWindowDays: { strategic: 120, gold: 90, silver: 90, registered: 90 },
  activeDirectStages: ['qualification', 'proposal', 'negotiation'],
  enforceNamedAccounts: true,
  autoApprove: {
    strategic: { enabled: true, maxDealValue: 250_000, maxDaysToClose: 365 },
    gold: { enabled: true, maxDealValue: 150_000, maxDaysToClose: 270 },
    silver: { enabled: true, maxDealValue: 75_000, maxDaysToClose: 270 },
    // The tail auto-approves too — spec.md P3 is that the tail needs no human. A tail partner
    // who cannot get an approval without a CAM is a tail partner who stops registering.
    //
    // The cap has to sit above a *typical* tail deal or the envelope is decorative: at 50k it
    // routed almost every seeded tail registration to a human, which is the failure mode P3
    // exists to remove. 120k auto-approves the ordinary case and still escalates the large ones.
    registered: { enabled: true, maxDealValue: 120_000, maxDaysToClose: 180 },
  },
};

export type ConflictRuleId =
  | 'active_direct_opportunity'
  | 'prior_registration_in_protection_window'
  | 'named_account_exclusion';

/**
 * Two halves, deliberately. `internalDetail` is for channel ops and the audit log and may name
 * the other partner. `partnerSafeReason` is the only thing that may ever reach a partner.
 * Keeping them in one object with different names is what makes the J3 leak test checkable.
 */
export interface FiredRule {
  rule: ConflictRuleId;
  internalDetail: Record<string, unknown>;
  partnerSafeReason: string;
  /** Tokens that must not appear in anything shown to the registering partner. */
  redactTokens: string[];
}
