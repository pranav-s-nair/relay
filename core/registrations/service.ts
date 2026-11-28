import { AutonomyTier, DomainError, type Clock, type IdGenerator, type Surface, type TenantId } from '../types';
import type { Ports, RegistrationRecord } from '../ports/index';
import { evaluateConflict, withinAutoApproveEnvelope } from '../conflict/engine';
import { DEFAULT_RULES, type ConflictRuleSet, type FiredRule } from '../conflict/rules';
import { buildPartnerExplanation, type PartnerSafeExplanation } from '../conflict/explain';
import { recordDecision } from '../audit/record';
import { registrationUpsertKey } from '../outbox/keys';

export interface RegistrationDeps {
  ports: Ports;
  clock: Clock;
  ids: IdGenerator;
}

export interface DraftInput {
  tenantId: TenantId;
  partnerId: string;
  partnerUserId: string;
  accountId: string;
  dealValue: number;
  expectedCloseDate: Date;
  notes?: string | null;
  signalId?: string | null;
  recommendationId?: string | null;
  source?: 'relay' | 'partner_initiated' | 'import';
}

/**
 * Autonomy tier 0 (spec.md §9.4): drafting is automatic. A draft is inert — it is not a
 * registration until a named partner user confirms it, which is tier 1.
 */
export async function draftRegistration(
  input: DraftInput,
  deps: RegistrationDeps,
): Promise<RegistrationRecord> {
  const now = deps.clock.now();
  const record: RegistrationRecord = {
    id: deps.ids.next('reg'),
    tenantId: input.tenantId,
    partnerId: input.partnerId,
    partnerUserId: input.partnerUserId,
    accountId: input.accountId,
    signalId: input.signalId ?? null,
    recommendationId: input.recommendationId ?? null,
    source: input.source ?? 'relay',
    status: 'draft',
    dealValue: input.dealValue,
    expectedCloseDate: input.expectedCloseDate,
    notes: input.notes ?? null,
    createdAt: now,
    submittedAt: null,
    decidedAt: null,
    decisionReason: null,
    protectionExpiresAt: null,
    lastActivityAt: now,
  };

  await deps.ports.registrations.create(record);
  await recordDecision(
    { audit: deps.ports.audit, clock: deps.clock, ids: deps.ids },
    {
      tenantId: input.tenantId,
      actorType: 'system',
      actorId: null,
      action: 'registration.drafted',
      subjectType: 'registration',
      subjectId: record.id,
      inputs: {
        autonomyTier: AutonomyTier.Automatic,
        accountId: input.accountId,
        dealValue: input.dealValue,
        signalId: record.signalId,
      },
    },
  );
  return record;
}

export type SubmissionOutcome =
  | { kind: 'auto_approved'; registration: RegistrationRecord; ruleVersion: number }
  | { kind: 'in_review'; registration: RegistrationRecord; ruleVersion: number; reason: string }
  | {
      kind: 'conflicted';
      registration: RegistrationRecord;
      ruleVersion: number;
      firedRules: FiredRule[];
      partnerExplanation: PartnerSafeExplanation;
    };

/**
 * spec.md §6 J3 — the deterministic spine.
 *
 * There is no `confidence`, no `modelSuggestion` and no `force` parameter on this function, and
 * there never will be. J3's acceptance ("never auto-approved, under any confidence score") is
 * true here because there is nothing to pass that could make it false.
 */
export async function submitRegistration(
  input: {
    tenantId: TenantId;
    registrationId: string;
    /** Tier 1: a named partner user confirms. Submission without one is a programming error. */
    confirmedByPartnerUserId: string;
    surface: Surface;
  },
  deps: RegistrationDeps,
): Promise<SubmissionOutcome> {
  const { ports, clock, ids } = deps;
  const now = clock.now();

  const registration = await ports.registrations.get(input.tenantId, input.registrationId);
  if (!registration) throw new DomainError('Registration not found', 'REGISTRATION_NOT_FOUND');
  if (registration.status !== 'draft') {
    throw new DomainError(`Cannot submit a registration in status ${registration.status}`, 'REGISTRATION_NOT_DRAFT');
  }

  const partner = await ports.partners.getPartner(input.tenantId, registration.partnerId);
  if (!partner) throw new DomainError('Partner not found', 'PARTNER_NOT_FOUND');

  const { version: ruleVersion, rules } = await ports.conflictRules.currentRuleSet(input.tenantId, now);
  const ruleSet = (rules as ConflictRuleSet) ?? DEFAULT_RULES;

  const evaluation = await evaluateConflict(
    {
      tenantId: input.tenantId,
      partnerId: registration.partnerId,
      accountId: registration.accountId,
      registrationId: registration.id,
      at: now,
    },
    ruleSet,
    { crmMirror: ports.crmMirror, registrations: ports.registrations, partners: ports.partners },
  );

  await ports.conflictRules.recordEvaluation({
    id: ids.next('ceval'),
    tenantId: input.tenantId,
    registrationId: registration.id,
    ruleVersion,
    outcome: evaluation.outcome,
    firedRules: evaluation.firedRules,
    inputs: evaluation.inputs,
    evaluatedAt: now,
  });

  /* ------------------------------------------------- conflicted: never auto-approved */
  if (evaluation.outcome === 'conflict') {
    const patch = {
      status: 'conflicted' as const,
      submittedAt: now,
      lastActivityAt: now,
      decisionReason: evaluation.firedRules.map((r) => r.rule).join(','),
    };
    await ports.registrations.update(input.tenantId, registration.id, patch);

    await recordDecision(
      { audit: ports.audit, clock, ids },
      {
        tenantId: input.tenantId,
        actorType: 'system',
        actorId: null,
        action: 'registration.conflicted',
        subjectType: 'registration',
        subjectId: registration.id,
        inputs: { ...evaluation.inputs, autonomyTier: AutonomyTier.NeverAutomated },
        ruleVersion,
        evidence: evaluation.firedRules,
        // Routing to a human is not an action to undo.
        reversible: false,
      },
    );

    const partnerExplanation = buildPartnerExplanation(evaluation.firedRules);
    await ports.delivery.deliver({
      id: ids.next('dlv'),
      tenantId: input.tenantId,
      partnerUserId: input.confirmedByPartnerUserId,
      surface: input.surface,
      kind: 'outcome',
      body: { ...partnerExplanation, registrationId: registration.id },
      registrationId: registration.id,
      sentAt: now,
    });

    return {
      kind: 'conflicted',
      registration: { ...registration, ...patch },
      ruleVersion,
      firedRules: evaluation.firedRules,
      partnerExplanation,
    };
  }

  /* ---------------------------------------------------------- clean: envelope check */
  const envelope = withinAutoApproveEnvelope(
    ruleSet, partner.tier,
    { dealValue: registration.dealValue, expectedCloseDate: registration.expectedCloseDate },
    now,
  );

  const approved = envelope.ok;
  const protectionDays = ruleSet.protectionWindowDays[partner.tier];
  const patch = {
    status: (approved ? 'auto_approved' : 'in_review') as RegistrationRecord['status'],
    submittedAt: now,
    decidedAt: approved ? now : null,
    decisionReason: approved ? 'within_auto_approve_envelope' : envelope.ok ? null : envelope.reason,
    protectionExpiresAt: approved ? new Date(now.getTime() + protectionDays * 86_400_000) : null,
    lastActivityAt: now,
  };
  await ports.registrations.update(input.tenantId, registration.id, patch);

  await recordDecision(
    { audit: ports.audit, clock, ids },
    {
      tenantId: input.tenantId,
      actorType: 'partner_user',
      actorId: input.confirmedByPartnerUserId,
      action: approved ? 'registration.auto_approved' : 'registration.queued_for_review',
      subjectType: 'registration',
      subjectId: registration.id,
      inputs: {
        ...evaluation.inputs,
        autonomyTier: AutonomyTier.PartnerConfirms,
        tier: partner.tier,
        dealValue: registration.dealValue,
        envelope: envelope.ok ? 'within' : envelope.reason,
      },
      ruleVersion,
      reversible: true,
    },
  );

  // §8: the CRM write goes through the durable outbox, never inline. The function may die here
  // and the write still happens.
  await enqueueCrmUpsert(input.tenantId, { ...registration, ...patch }, deps);

  await ports.delivery.deliver({
    id: ids.next('dlv'),
    tenantId: input.tenantId,
    partnerUserId: input.confirmedByPartnerUserId,
    surface: input.surface,
    kind: 'confirmation',
    body: {
      registrationId: registration.id,
      status: patch.status,
      // J1 step 7: what happens next, and by when.
      whatHappensNext: approved
        ? 'Registered and protected. It is in the vendor’s CRM against your partner record now.'
        : 'Submitted for review. You will get an outcome on this thread within two business days.',
      protectedUntil: patch.protectionExpiresAt?.toISOString() ?? null,
    },
    registrationId: registration.id,
    sentAt: now,
  });

  return approved
    ? { kind: 'auto_approved', registration: { ...registration, ...patch }, ruleVersion }
    : {
        kind: 'in_review',
        registration: { ...registration, ...patch },
        ruleVersion,
        reason: envelope.ok ? 'queued' : envelope.reason,
      };
}

/**
 * Autonomy tier 2 (spec.md §9.4): approval is a vendor human's, always. `vendorUserId` is
 * required, so there is no path through this function without a named person.
 */
export async function decideRegistration(
  input: {
    tenantId: TenantId;
    registrationId: string;
    vendorUserId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    surface: Surface;
    notifyPartnerUserId: string | null;
  },
  deps: RegistrationDeps,
): Promise<RegistrationRecord> {
  const { ports, clock, ids } = deps;
  const now = clock.now();

  const registration = await ports.registrations.get(input.tenantId, input.registrationId);
  if (!registration) throw new DomainError('Registration not found', 'REGISTRATION_NOT_FOUND');
  if (!['in_review', 'conflicted', 'submitted'].includes(registration.status)) {
    throw new DomainError(`Cannot decide a registration in status ${registration.status}`, 'REGISTRATION_NOT_PENDING');
  }

  const partner = await ports.partners.getPartner(input.tenantId, registration.partnerId);
  const protectionDays = partner ? DEFAULT_RULES.protectionWindowDays[partner.tier] : 90;

  const patch = {
    status: input.decision,
    decidedAt: now,
    decisionReason: input.reason,
    lastActivityAt: now,
    protectionExpiresAt:
      input.decision === 'approved' ? new Date(now.getTime() + protectionDays * 86_400_000) : null,
  };
  await ports.registrations.update(input.tenantId, registration.id, patch);

  await recordDecision(
    { audit: ports.audit, clock, ids },
    {
      tenantId: input.tenantId,
      actorType: 'vendor_user',
      actorId: input.vendorUserId,
      action: `registration.${input.decision}`,
      subjectType: 'registration',
      subjectId: registration.id,
      inputs: { autonomyTier: AutonomyTier.VendorApproves, reason: input.reason },
      reversible: false,
    },
  );

  if (input.decision === 'approved') {
    await enqueueCrmUpsert(input.tenantId, { ...registration, ...patch }, deps, 2);
  }

  if (input.notifyPartnerUserId) {
    await ports.delivery.deliver({
      id: ids.next('dlv'),
      tenantId: input.tenantId,
      partnerUserId: input.notifyPartnerUserId,
      surface: input.surface,
      kind: 'outcome',
      body: {
        registrationId: registration.id,
        outcome: input.decision,
        // The vendor's reason is written by channel ops; it is not derived from the other
        // partner's record, so there is nothing to redact here.
        reason: input.reason,
      },
      registrationId: registration.id,
      sentAt: now,
    });
  }

  return { ...registration, ...patch };
}

async function enqueueCrmUpsert(
  tenantId: TenantId,
  registration: RegistrationRecord,
  deps: RegistrationDeps,
  revision = 1,
): Promise<void> {
  const now = deps.clock.now();
  await deps.ports.outbox.enqueue({
    id: deps.ids.next('obx'),
    tenantId,
    operation: 'registration.upsert',
    idempotencyKey: registrationUpsertKey(registration.id, revision),
    payload: {
      registrationId: registration.id,
      partnerId: registration.partnerId,
      accountId: registration.accountId,
      dealValue: registration.dealValue,
      expectedCloseDate: registration.expectedCloseDate.toISOString(),
      status: registration.status,
      source: 'relay',
      // J1 acceptance: the originating signal_id is persisted on the CRM record.
      signalId: registration.signalId,
    },
    createdAt: now,
    nextAttemptAt: now,
  });
}
