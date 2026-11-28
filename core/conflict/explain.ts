import { DomainError } from '../types';
import type { FiredRule } from './rules';

/**
 * spec.md §6 J3: "Partner is told the outcome and the reason, in terms that do not leak the other
 * partner's identity." §10.1 makes that a mandatory negative test.
 *
 * So the redaction is not a prompt instruction and not a code review habit. It is a function that
 * throws. Partner-facing conflict text can only be produced here, from `partnerSafeReason` alone,
 * and the result is scanned for every token the rule marked as identifying before it is returned.
 * If a future contributor puts a partner name into `partnerSafeReason`, this throws in their face.
 */
export interface PartnerSafeExplanation {
  readonly outcome: 'conflict';
  readonly headline: string;
  readonly reasons: string[];
  readonly whatHappensNext: string;
}

export function buildPartnerExplanation(firedRules: FiredRule[]): PartnerSafeExplanation {
  if (firedRules.length === 0) {
    throw new DomainError('No fired rules to explain', 'EXPLAIN_WITHOUT_CONFLICT');
  }

  const reasons = firedRules.map((r) => r.partnerSafeReason);
  const explanation: PartnerSafeExplanation = {
    outcome: 'conflict',
    headline: 'This registration needs a human review before it can be approved.',
    reasons,
    whatHappensNext:
      'The vendor’s channel operations team has it now. You will get an outcome here, on this '
      + 'same thread, within two business days. You do not need to do anything.',
  };

  assertNoLeak(explanation, firedRules);
  return explanation;
}

/** Fail closed: an explanation that might leak is not sent at all. */
export function assertNoLeak(explanation: PartnerSafeExplanation, firedRules: FiredRule[]): void {
  const haystack = [explanation.headline, ...explanation.reasons, explanation.whatHappensNext]
    .join(' ')
    .toLowerCase();

  for (const rule of firedRules) {
    for (const token of rule.redactTokens) {
      const needle = token.trim().toLowerCase();
      if (needle.length < 3) continue;
      if (haystack.includes(needle)) {
        throw new DomainError(
          `Partner-facing explanation leaked an identifying token (rule: ${rule.rule})`,
          'EXPLANATION_LEAK',
        );
      }
    }
  }

  // Internal detail must never be serialised into partner-facing text by accident.
  for (const rule of firedRules) {
    for (const value of Object.values(rule.internalDetail)) {
      if (typeof value !== 'string' || value.length < 4) continue;
      if (haystack.includes(value.toLowerCase())) {
        throw new DomainError(
          `Partner-facing explanation leaked internal detail (rule: ${rule.rule})`,
          'EXPLANATION_LEAK',
        );
      }
    }
  }
}
