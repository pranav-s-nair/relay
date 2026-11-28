import { DomainError, type EvidenceRef, type PartnerId, type TenantId } from '../types';
import type { EvidenceResolverPort } from '../ports/index';

/**
 * spec.md §9.1 — the recommendation object, and the one rule that matters:
 * **no recommendation without a reason.** There is no low-confidence delivery path.
 *
 * This module is the enforcement point, and it is deliberately not in /ai. The model proposes;
 * this decides. That is what lets us say "the guardrail is ours, not the model's" (plan.md §2)
 * and mean something testable by it.
 */
export interface RecommendationDraft {
  signalId: string;
  tenantId: TenantId;
  partnerId: PartnerId;
  partnerUserId: string;
  subjectRef: string;
  claim: string;
  evidence: EvidenceRef[];
  suggestedAction: string;
  partnerValue: string;
  confidence: number;
  surface: 'slack' | 'email';
  generatedBy: string;
}

export type AbstentionReason =
  | 'no_evidence'
  | 'evidence_unresolvable'
  | 'evidence_not_visible_to_partner'
  | 'claim_not_grounded'
  | 'budget_spent'
  | 'quiet_hours'
  | 'signal_suppressed'
  | 'partner_opted_out'
  | 'account_under_active_conflict'
  | 'model_unavailable';

export class Abstention {
  readonly abstained = true;
  constructor(readonly reason: AbstentionReason, readonly detail?: string) {}
}

export type ContractResult =
  | { ok: true; draft: RecommendationDraft; resolvedEvidence: Array<EvidenceRef & { label: string }> }
  | { ok: false; abstention: Abstention };

/**
 * Run *after* generation and *before* delivery.
 *
 * Every evidence reference must resolve to a real record that this partner is allowed to see.
 * A reference that resolves to a record belonging to another partner is not dropped from the
 * list — it abstains the whole recommendation. Trimming would make a leak look like a success.
 */
export async function enforceRecommendationContract(
  draft: RecommendationDraft,
  deps: { evidence: EvidenceResolverPort },
): Promise<ContractResult> {
  if (!draft.evidence || draft.evidence.length === 0) {
    return { ok: false, abstention: new Abstention('no_evidence') };
  }

  const resolved: Array<EvidenceRef & { label: string }> = [];
  for (const ref of draft.evidence) {
    const result = await deps.evidence.resolve(draft.tenantId, draft.partnerId, ref);
    if (!result.found) {
      return { ok: false, abstention: new Abstention('evidence_unresolvable', `${ref.kind}:${ref.id}`) };
    }
    if (!result.visibleToPartner) {
      return {
        ok: false,
        abstention: new Abstention('evidence_not_visible_to_partner', `${ref.kind}:${ref.id}`),
      };
    }
    resolved.push({ ...ref, label: result.label ?? ref.label });
  }

  if (!draft.claim || draft.claim.trim().length < 10) {
    return { ok: false, abstention: new Abstention('claim_not_grounded', 'claim missing or too short') };
  }
  if (!draft.partnerValue || draft.partnerValue.trim().length < 10) {
    // §9.1 requires partner_value: why *they* gain. A recommendation that cannot say why the
    // partner benefits is a vendor request wearing a recommendation's clothes.
    return { ok: false, abstention: new Abstention('claim_not_grounded', 'partner_value missing') };
  }
  if (draft.confidence < 0 || draft.confidence > 1) {
    throw new DomainError('Confidence must be between 0 and 1', 'INVALID_CONFIDENCE');
  }

  return { ok: true, draft, resolvedEvidence: resolved };
}

/**
 * spec.md §9.3 — grounding. Generated partner-facing text may draw only on the approved corpus,
 * the partner's own records and the firing signal's evidence set.
 *
 * Checked after generation by asserting that every sentence making a factual claim about a named
 * entity names one that was in scope. Crude, deliberately: it is a backstop for the scoping done
 * before retrieval, not a substitute for it.
 */
export function assertGrounded(
  text: string,
  scope: { allowedEntityNames: string[]; allowedAssetTitles: string[] },
): { grounded: true } | { grounded: false; offending: string } {
  const allowed = [...scope.allowedEntityNames, ...scope.allowedAssetTitles].map((s) => s.toLowerCase());
  // Capitalised multi-word runs are the cheapest proxy for "names a specific entity".
  const candidates = text.match(/\b[A-Z][A-Za-z0-9&.\-]+(?:\s+[A-Z][A-Za-z0-9&.\-]+)*\b/g) ?? [];
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    if (SENTENCE_STARTERS.has(lower)) continue;
    if (allowed.some((a) => a.includes(lower) || lower.includes(a))) continue;
    return { grounded: false, offending: candidate };
  }
  return { grounded: true };
}

const SENTENCE_STARTERS = new Set([
  'you', 'your', 'this', 'that', 'the', 'it', 'they', 'we', 'i', 'a', 'an', 'and', 'but', 'if',
  'interested', 'not now', 'not my account', 'relay', 'yes', 'no', 'register', 'registration',
]);
