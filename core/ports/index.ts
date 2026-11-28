/**
 * Ports. /core states what it needs; /adapters supply it.
 *
 * Note what is *not* here: there is no CRM port in core. Core never calls a CRM. It writes an
 * intent to the outbox and the job layer drains it through the §8 adapter. That is what makes
 * spec.md §9.5 ("the AI layer is additive") and §8 ("writes queue durably") structural rather
 * than aspirational.
 */
import type {
  AccountId, EvidenceRef, PartnerId, PartnerUserId, RegistrationId, RegistrationStatus,
  SignalType, Surface, Tier, TenantId, SignalId, RecommendationId, PartnerResponse,
} from '../types';

export interface PartnerRecord {
  id: PartnerId;
  tenantId: TenantId;
  name: string;
  tier: Tier;
  camAssigned: boolean;
  region: string;
}

export interface PartnerUserRecord {
  id: PartnerUserId;
  tenantId: TenantId;
  partnerId: PartnerId;
  name: string;
  email: string;
  surfacePreference: Surface;
  timezone: string;
  role: 'rep' | 'principal';
  optedOutAt: Date | null;
}

export interface AccountRecord {
  id: AccountId;
  tenantId: TenantId;
  name: string;
  domain: string | null;
  industry: string;
  employees: number;
  country: string;
  namedAccount: boolean;
}

export interface OpportunityRecord {
  id: string;
  tenantId: TenantId;
  accountId: AccountId;
  name: string;
  stage: string;
  amount: number;
  closeDate: Date;
  isDirect: boolean;
  ownerName: string;
  renewalDate: Date | null;
  expansionHeadroom: number | null;
}

export interface OverlapRecord {
  id: string;
  tenantId: TenantId;
  partnerId: PartnerId;
  accountId: AccountId;
  source: string;
  partnerStatus: string;
  vendorStatus: string;
  observedAt: Date;
}

export interface RegistrationRecord {
  id: RegistrationId;
  tenantId: TenantId;
  partnerId: PartnerId;
  partnerUserId: PartnerUserId | null;
  accountId: AccountId;
  signalId: SignalId | null;
  recommendationId: RecommendationId | null;
  source: string;
  status: RegistrationStatus;
  dealValue: number;
  expectedCloseDate: Date;
  notes: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  protectionExpiresAt: Date | null;
  lastActivityAt: Date;
}

export interface SignalRecord {
  id: SignalId;
  tenantId: TenantId;
  partnerId: PartnerId;
  type: SignalType;
  subjectRef: AccountId;
  claimBasis: Record<string, unknown>;
  evidenceRefs: EvidenceRef[];
  firedAt: Date;
  status: 'fired' | 'consumed' | 'abstained';
  abstainReason: string | null;
}

export interface RecommendationRecord {
  id: RecommendationId;
  tenantId: TenantId;
  partnerId: PartnerId;
  partnerUserId: PartnerUserId;
  signalId: SignalId;
  subjectRef: AccountId;
  claim: string;
  evidence: EvidenceRef[];
  suggestedAction: string;
  partnerValue: string;
  confidence: number;
  expiresAt: Date;
  surface: Surface;
  generatedBy: string;
  status: 'queued' | 'delivered' | 'responded' | 'expired';
  createdAt: Date;
  deliveredAt: Date | null;
}

export interface EnablementAsset {
  id: string;
  tenantId: TenantId;
  title: string;
  body: string;
  topics: string[];
  approved: boolean;
  version: number;
}

/* ------------------------------------------------------------------- ports */

export interface PartnerPort {
  getPartner(tenantId: TenantId, id: PartnerId): Promise<PartnerRecord | null>;
  getPartnerUser(tenantId: TenantId, id: PartnerUserId): Promise<PartnerUserRecord | null>;
  listPartnerUsers(tenantId: TenantId, partnerId: PartnerId): Promise<PartnerUserRecord[]>;
  listPartners(tenantId: TenantId, filter?: { tier?: Tier; camAssigned?: boolean }): Promise<PartnerRecord[]>;
  markOptedOut(tenantId: TenantId, partnerUserId: PartnerUserId, at: Date): Promise<void>;
}

export interface CrmMirrorPort {
  getAccount(tenantId: TenantId, id: AccountId): Promise<AccountRecord | null>;
  listOpportunitiesForAccount(tenantId: TenantId, accountId: AccountId): Promise<OpportunityRecord[]>;
  listOverlapsForPartner(tenantId: TenantId, partnerId: PartnerId): Promise<OverlapRecord[]>;
  listRenewalWindowOpportunities(tenantId: TenantId, within: { from: Date; to: Date }): Promise<OpportunityRecord[]>;
}

export interface RegistrationPort {
  create(record: RegistrationRecord): Promise<void>;
  get(tenantId: TenantId, id: RegistrationId): Promise<RegistrationRecord | null>;
  update(tenantId: TenantId, id: RegistrationId, patch: Partial<RegistrationRecord>): Promise<void>;
  listForAccount(tenantId: TenantId, accountId: AccountId): Promise<RegistrationRecord[]>;
  listForPartner(tenantId: TenantId, partnerId: PartnerId): Promise<RegistrationRecord[]>;
  listByStatus(tenantId: TenantId, status: RegistrationStatus[]): Promise<RegistrationRecord[]>;
  /** S4: stalled registrations, no movement in N days. */
  listStalled(tenantId: TenantId, before: Date): Promise<RegistrationRecord[]>;
  listAll(tenantId: TenantId): Promise<RegistrationRecord[]>;
}

export interface SignalPort {
  create(record: SignalRecord): Promise<void>;
  get(tenantId: TenantId, id: SignalId): Promise<SignalRecord | null>;
  listForPartner(tenantId: TenantId, partnerId: PartnerId): Promise<SignalRecord[]>;
  listFired(tenantId: TenantId): Promise<SignalRecord[]>;
  setStatus(tenantId: TenantId, id: SignalId, status: SignalRecord['status'], abstainReason?: string): Promise<void>;
}

export interface RecommendationPort {
  create(record: RecommendationRecord): Promise<void>;
  get(tenantId: TenantId, id: RecommendationId): Promise<RecommendationRecord | null>;
  update(tenantId: TenantId, id: RecommendationId, patch: Partial<RecommendationRecord>): Promise<void>;
  listForPartner(tenantId: TenantId, partnerId: PartnerId): Promise<RecommendationRecord[]>;
  recordResponse(input: {
    id: string; tenantId: TenantId; recommendationId: RecommendationId;
    response: PartnerResponse; rawText: string | null; surface: Surface; respondedAt: Date;
  }): Promise<void>;
}

export interface BudgetPort {
  countTouchesSince(tenantId: TenantId, partnerUserId: PartnerUserId, since: Date): Promise<number>;
  recordTouch(input: {
    id: string; tenantId: TenantId; partnerUserId: PartnerUserId;
    signalType: SignalType; recommendationId: RecommendationId | null; sentAt: Date;
  }): Promise<void>;
  activeSuppression(
    tenantId: TenantId, partnerId: PartnerId, partnerUserId: PartnerUserId,
    signalType: SignalType, at: Date,
  ): Promise<{ reason: string; pausedUntil: Date | null } | null>;
  suppress(input: {
    id: string; tenantId: TenantId; partnerId: PartnerId; partnerUserId: PartnerUserId | null;
    signalType: SignalType; pausedUntil: Date | null; reason: string; createdAt: Date;
  }): Promise<void>;
  /** §10.4 decay: three consecutive ignores pauses that signal type for 30 days. */
  countConsecutiveIgnores(
    tenantId: TenantId, partnerUserId: PartnerUserId, signalType: SignalType, now: Date,
  ): Promise<number>;
}

export interface AuditPort {
  write(entry: {
    id: string; tenantId: TenantId; at: Date;
    actorType: 'system' | 'partner_user' | 'vendor_user'; actorId: string | null;
    action: string; subjectType: string; subjectId: string;
    inputs: Record<string, unknown>; ruleVersion?: number | null;
    evidence?: unknown; reversibleUntil?: Date | null;
  }): Promise<void>;
  listForSubject(tenantId: TenantId, subjectType: string, subjectId: string): Promise<unknown[]>;
}

export interface OutboxPort {
  /**
   * Enqueue an outbound intent. Returns `false` when the idempotency key is already present —
   * a replay. §8: "a replayed write must not create a duplicate registration."
   */
  enqueue(entry: {
    id: string; tenantId: TenantId; operation: string; idempotencyKey: string;
    payload: Record<string, unknown>; createdAt: Date; nextAttemptAt: Date;
  }): Promise<boolean>;
  claimDue(now: Date, limit: number): Promise<Array<{
    id: string; tenantId: TenantId; operation: string; idempotencyKey: string;
    payload: Record<string, unknown>; attempts: number;
  }>>;
  markDone(id: string, result: Record<string, unknown>, at: Date): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: Date | null, at: Date): Promise<void>;
  countByStatus(tenantId: TenantId): Promise<Record<string, number>>;
}

export interface ContentPort {
  listApproved(tenantId: TenantId): Promise<EnablementAsset[]>;
  getAsset(tenantId: TenantId, id: string): Promise<EnablementAsset | null>;
  logGap(input: {
    id: string; tenantId: TenantId; partnerId: PartnerId;
    question: string; surface: Surface; askedAt: Date;
  }): Promise<void>;
  listGaps(tenantId: TenantId): Promise<Array<{ id: string; partnerId: PartnerId; question: string; askedAt: Date }>>;
}

export interface ConflictRulePort {
  currentRuleSet(tenantId: TenantId, at: Date): Promise<{ version: number; rules: unknown }>;
  recordEvaluation(entry: {
    id: string; tenantId: TenantId; registrationId: RegistrationId; ruleVersion: number;
    outcome: 'clean' | 'conflict'; firedRules: unknown; inputs: Record<string, unknown>; evaluatedAt: Date;
  }): Promise<void>;
  getEvaluation(tenantId: TenantId, registrationId: RegistrationId): Promise<{
    ruleVersion: number; outcome: 'clean' | 'conflict'; firedRules: unknown;
  } | null>;
}

/**
 * spec.md §9.1 — evidence is "a resolvable reference to a real record". This is what resolves it.
 *
 * It is also where §10.1 is enforced: resolution is scoped by tenant *and* partner, so a reference
 * to a record the partner cannot see does not come back redacted, it comes back `null`, and the
 * recommendation is abstained rather than trimmed.
 */
export interface EvidenceResolverPort {
  resolve(
    tenantId: TenantId,
    partnerId: PartnerId,
    ref: EvidenceRef,
  ): Promise<{ found: boolean; visibleToPartner: boolean; label: string | null }>;
}

/** Outbound partner messaging. Slack and email both satisfy this; parity is a type, not a promise. */
export interface DeliveryPort {
  deliver(message: {
    id: string; tenantId: TenantId; partnerUserId: PartnerUserId; surface: Surface;
    kind: 'recommendation' | 'confirmation' | 'outcome' | 'answer';
    body: Record<string, unknown>; recommendationId?: RecommendationId | null;
    registrationId?: RegistrationId | null; sentAt: Date;
  }): Promise<void>;
}

export interface Ports {
  partners: PartnerPort;
  crmMirror: CrmMirrorPort;
  registrations: RegistrationPort;
  signals: SignalPort;
  recommendations: RecommendationPort;
  budget: BudgetPort;
  audit: AuditPort;
  outbox: OutboxPort;
  content: ContentPort;
  conflictRules: ConflictRulePort;
  delivery: DeliveryPort;
  evidence: EvidenceResolverPort;
}
