import type { Clock, EvidenceRef, IdGenerator, Surface, TenantId } from '../types';
import type { EnablementAsset, Ports, RecommendationRecord, SignalRecord } from '../ports/index';
import { Abstention, enforceRecommendationContract, type RecommendationDraft } from './contract';
import {
  applyDecayIfIgnored, checkBudget, recordTouch, DEFAULT_BUDGET, type BudgetPolicy,
} from '../budget/budget';
import { evaluateConflict } from '../conflict/engine';
import { DEFAULT_RULES, type ConflictRuleSet } from '../conflict/rules';
import { recordDecision } from '../audit/record';
import { deliveryKey } from '../outbox/keys';
import { SIGNAL_CATALOGUE } from '../signals/catalogue';

/**
 * The generator port. /ai implements it; /core owns the interface and the verdict.
 *
 * Note what the generator is *given* and what it is not: it receives the evidence set that the
 * signal already produced, and it returns prose. It cannot add an evidence reference, because
 * nothing it returns is read as one. Fabricated evidence is not caught downstream here — it is
 * unrepresentable.
 */
export interface GenerationRequest {
  signal: SignalRecord;
  partner: { id: string; name: string; tier: string };
  partnerUser: { id: string; name: string; surface: Surface };
  account: { id: string; name: string; industry: string };
  evidence: Array<EvidenceRef & { label: string }>;
  approvedAssets: EnablementAsset[];
}

export interface GeneratedCopy {
  claim: string;
  suggestedAction: string;
  partnerValue: string;
  confidence: number;
  generatedBy: string;
}

export interface RecommendationGenerator {
  generate(request: GenerationRequest): Promise<GeneratedCopy | Abstention>;
}

export interface PipelineDeps {
  ports: Ports;
  clock: Clock;
  ids: IdGenerator;
  generator: RecommendationGenerator;
  budgetPolicy?: BudgetPolicy;
  /** spec.md §9.1 — recommendations expire; a stale nudge is worse than none. */
  ttlHours?: number;
}

export type PipelineOutcome =
  | { kind: 'delivered'; recommendation: RecommendationRecord }
  | { kind: 'abstained'; reason: string; detail?: string };

/**
 * spec.md §9.2 — "The AI must be able to produce nothing. An empty queue is a valid, correct
 * output." Every exit from this function other than `delivered` is a correct outcome, is audited,
 * and is counted in the vendor app. Abstention you cannot see is indistinguishable from a bug.
 */
export async function runRecommendationPipeline(
  input: { tenantId: TenantId; signalId: string },
  deps: PipelineDeps,
): Promise<PipelineOutcome> {
  const { ports, clock, ids } = deps;
  const now = clock.now();
  const policy = deps.budgetPolicy ?? DEFAULT_BUDGET;

  const signal = await ports.signals.get(input.tenantId, input.signalId);
  if (!signal) return abstain(input.tenantId, input.signalId, 'evidence_unresolvable', 'signal missing', deps);

  const partner = await ports.partners.getPartner(input.tenantId, signal.partnerId);
  if (!partner) return abstain(input.tenantId, signal.id, 'evidence_unresolvable', 'partner missing', deps);

  const users = await ports.partners.listPartnerUsers(input.tenantId, signal.partnerId);
  // The rep is the primary actor (spec.md §4); principals get escalations, not prospecting nudges.
  const partnerUser = users.find((u) => u.role === 'rep' && !u.optedOutAt)
    ?? users.find((u) => !u.optedOutAt);
  if (!partnerUser) {
    return abstain(input.tenantId, signal.id, 'partner_opted_out', 'no reachable partner user', deps);
  }

  /* --------------------------------------------- §9.2 abstention gates, before generation */

  // §10.4 decay, applied where silence is observable: three consecutive ignores of this signal
  // type pause it for 30 days. Checked before the budget so the pause takes effect immediately.
  await applyDecayIfIgnored(
    {
      tenantId: input.tenantId, partnerId: signal.partnerId,
      partnerUserId: partnerUser.id, signalType: signal.type,
    },
    policy,
    { budget: ports.budget, clock, ids },
  );

  const budget = await checkBudget(
    { tenantId: input.tenantId, partnerUser, signalType: signal.type },
    policy,
    { budget: ports.budget, clock },
  );
  if (!budget.allowed) {
    const reason = budget.reason === 'opted_out' ? 'partner_opted_out'
      : budget.reason === 'weekly_cap_reached' ? 'budget_spent'
      : budget.reason === 'quiet_hours' ? 'quiet_hours'
      : 'signal_suppressed';
    return abstain(input.tenantId, signal.id, reason, budget.reason, deps);
  }

  const { rules } = await ports.conflictRules.currentRuleSet(input.tenantId, now);
  const conflict = await evaluateConflict(
    { tenantId: input.tenantId, partnerId: signal.partnerId, accountId: signal.subjectRef, registrationId: null, at: now },
    (rules as ConflictRuleSet) ?? DEFAULT_RULES,
    { crmMirror: ports.crmMirror, registrations: ports.registrations, partners: ports.partners },
  );
  if (conflict.outcome === 'conflict') {
    // Recommending an account we would then refuse to register is the worst possible partner
    // experience, so the conflict check runs before the recommendation, not only after it.
    return abstain(input.tenantId, signal.id, 'account_under_active_conflict', conflict.firedRules[0]?.rule, deps);
  }

  const account = await ports.crmMirror.getAccount(input.tenantId, signal.subjectRef);
  if (!account) return abstain(input.tenantId, signal.id, 'evidence_unresolvable', 'subject account missing', deps);

  /* ------------------------------------------------- §10.1 scope retrieval before the model */

  const resolvedEvidence: Array<EvidenceRef & { label: string }> = [];
  for (const ref of signal.evidenceRefs) {
    const r = await ports.evidence.resolve(input.tenantId, signal.partnerId, ref);
    if (!r.found) return abstain(input.tenantId, signal.id, 'evidence_unresolvable', `${ref.kind}:${ref.id}`, deps);
    if (!r.visibleToPartner) {
      return abstain(input.tenantId, signal.id, 'evidence_not_visible_to_partner', `${ref.kind}:${ref.id}`, deps);
    }
    resolvedEvidence.push({ ...ref, label: r.label ?? ref.label });
  }

  const approvedAssets = (await ports.content.listApproved(input.tenantId)).filter((a) => a.approved);

  /* ------------------------------------------------------------------------ generate */

  let copy: GeneratedCopy | Abstention;
  try {
    copy = await deps.generator.generate({
      signal,
      partner: { id: partner.id, name: partner.name, tier: partner.tier },
      partnerUser: { id: partnerUser.id, name: partnerUser.name, surface: partnerUser.surfacePreference },
      account: { id: account.id, name: account.name, industry: account.industry },
      evidence: resolvedEvidence,
      approvedAssets,
    });
  } catch (error) {
    // §9.5 degradation: the model being down is not an incident, it is an empty queue. The
    // deterministic paths above and below are unaffected.
    return abstain(input.tenantId, signal.id, 'model_unavailable', String(error), deps);
  }
  if (copy instanceof Abstention) {
    return abstain(input.tenantId, signal.id, copy.reason, copy.detail, deps);
  }

  /* ---------------------------------------------------- §9.1 contract, after generation */

  const draft: RecommendationDraft = {
    signalId: signal.id,
    tenantId: input.tenantId,
    partnerId: signal.partnerId,
    partnerUserId: partnerUser.id,
    subjectRef: signal.subjectRef,
    claim: copy.claim,
    // Bound from the signal, never from the model.
    evidence: resolvedEvidence,
    suggestedAction: copy.suggestedAction,
    partnerValue: copy.partnerValue,
    confidence: copy.confidence,
    surface: partnerUser.surfacePreference,
    generatedBy: copy.generatedBy,
  };

  const verdict = await enforceRecommendationContract(draft, { evidence: ports.evidence });
  if (!verdict.ok) {
    return abstain(input.tenantId, signal.id, verdict.abstention.reason, verdict.abstention.detail, deps);
  }

  /* -------------------------------------------------------------------------- deliver */

  const ttl = (deps.ttlHours ?? 14 * 24) * 3_600_000;
  const record: RecommendationRecord = {
    id: ids.next('rec'),
    tenantId: input.tenantId,
    partnerId: signal.partnerId,
    partnerUserId: partnerUser.id,
    signalId: signal.id,
    subjectRef: signal.subjectRef,
    claim: draft.claim,
    evidence: verdict.resolvedEvidence,
    suggestedAction: draft.suggestedAction,
    partnerValue: draft.partnerValue,
    confidence: draft.confidence,
    expiresAt: new Date(now.getTime() + ttl),
    surface: draft.surface,
    generatedBy: draft.generatedBy,
    status: 'queued',
    createdAt: now,
    deliveredAt: null,
  };
  await ports.recommendations.create(record);

  await ports.outbox.enqueue({
    id: ids.next('obx'),
    tenantId: input.tenantId,
    operation: 'recommendation.deliver',
    idempotencyKey: deliveryKey(record.id, partnerUser.id),
    payload: { recommendationId: record.id, partnerUserId: partnerUser.id, surface: record.surface },
    createdAt: now,
    nextAttemptAt: now,
  });

  await ports.delivery.deliver({
    id: ids.next('dlv'),
    tenantId: input.tenantId,
    partnerUserId: partnerUser.id,
    surface: record.surface,
    kind: 'recommendation',
    body: {
      recommendationId: record.id,
      claim: record.claim,
      evidence: record.evidence,
      suggestedAction: record.suggestedAction,
      partnerValue: record.partnerValue,
      signalName: SIGNAL_CATALOGUE[signal.type].name,
      expiresAt: record.expiresAt.toISOString(),
    },
    recommendationId: record.id,
    sentAt: now,
  });

  await ports.recommendations.update(input.tenantId, record.id, { status: 'delivered', deliveredAt: now });
  await ports.signals.setStatus(input.tenantId, signal.id, 'consumed');
  await recordTouch(
    {
      tenantId: input.tenantId, partnerUserId: partnerUser.id,
      signalType: signal.type, recommendationId: record.id,
    },
    { budget: ports.budget, clock, ids },
  );

  await recordDecision(
    { audit: ports.audit, clock, ids },
    {
      tenantId: input.tenantId,
      actorType: 'system',
      actorId: null,
      action: 'recommendation.delivered',
      subjectType: 'recommendation',
      subjectId: record.id,
      inputs: { signalId: signal.id, surface: record.surface, confidence: record.confidence },
      evidence: record.evidence,
    },
  );

  return { kind: 'delivered', recommendation: { ...record, status: 'delivered', deliveredAt: now } };
}

async function abstain(
  tenantId: TenantId,
  signalId: string,
  reason: string,
  detail: string | undefined,
  deps: PipelineDeps,
): Promise<PipelineOutcome> {
  await deps.ports.signals.setStatus(tenantId, signalId, 'abstained', reason);
  await recordDecision(
    { audit: deps.ports.audit, clock: deps.clock, ids: deps.ids },
    {
      tenantId,
      actorType: 'system',
      actorId: null,
      action: 'recommendation.abstained',
      subjectType: 'signal',
      subjectId: signalId,
      inputs: { reason, detail: detail ?? null },
    },
  );
  return { kind: 'abstained', reason, detail };
}
