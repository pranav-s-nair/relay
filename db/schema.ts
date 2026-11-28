/**
 * Relay schema — spec.md §6 (journeys), §8 (canonical model), §10 (guardrails), §12 (seed).
 *
 * Two rules run through every table here:
 *   1. Everything partner-facing carries `tenantId`. Guardrail §10.1 is a column, not a convention.
 *   2. Relay owns Signals, Recommendations, Actions and registration *drafts*. The vendor CRM owns
 *      Accounts and Opportunities — we mirror them, and `crmMappings` is the only place an external
 *      id is allowed to live. No CRM-shaped field names leak into the domain.
 */
import {
  pgTable, text, integer, boolean, timestamp, jsonb, doublePrecision, index, uniqueIndex,
} from 'drizzle-orm/pg-core';

/* ------------------------------------------------------------------ tenancy */

export const tenants = pgTable('tenants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const vendorUsers = pgTable('vendor_users', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  role: text('role').notNull(), // channel_lead | channel_ops | cam
});

/* ----------------------------------------------------------------- partners */

export const partners = pgTable('partners', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  name: text('name').notNull(),
  tier: text('tier').notNull(),               // strategic | gold | silver | registered
  camAssigned: boolean('cam_assigned').notNull(),
  camName: text('cam_name'),
  region: text('region').notNull(),
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  // §12 deliberate dirt: the same firm under a second spelling.
  nameVariantOf: text('name_variant_of'),
}, (t) => [index('partners_tenant_idx').on(t.tenantId, t.tier)]);

export const partnerUsers = pgTable('partner_users', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  surfacePreference: text('surface_preference').notNull(), // slack | email
  slackTeamId: text('slack_team_id'),
  slackUserId: text('slack_user_id'),
  timezone: text('timezone').notNull(),
  role: text('role').notNull(),               // rep | principal
  optedOutAt: timestamp('opted_out_at', { withTimezone: true }),
}, (t) => [index('partner_users_partner_idx').on(t.tenantId, t.partnerId)]);

/* -------------------------------------------- vendor CRM mirror (read model) */

export const accounts = pgTable('accounts', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  name: text('name').notNull(),
  domain: text('domain'),
  industry: text('industry').notNull(),
  employees: integer('employees').notNull(),
  country: text('country').notNull(),
  // §10.2 third conflict rule: named-account exclusion list.
  namedAccount: boolean('named_account').notNull().default(false),
  // §12 deliberate dirt: 3% of accounts are duplicates of another row.
  duplicateOf: text('duplicate_of'),
}, (t) => [index('accounts_tenant_idx').on(t.tenantId), index('accounts_domain_idx').on(t.tenantId, t.domain)]);

export const opportunities = pgTable('opportunities', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  accountId: text('account_id').notNull(),
  name: text('name').notNull(),
  stage: text('stage').notNull(),             // prospecting | qualification | proposal | negotiation | closed_won | closed_lost
  amount: doublePrecision('amount').notNull(),
  closeDate: timestamp('close_date', { withTimezone: true }).notNull(),
  // §10.2 first conflict rule: is the vendor selling this direct?
  isDirect: boolean('is_direct').notNull(),
  ownerName: text('owner_name').notNull(),
  renewalDate: timestamp('renewal_date', { withTimezone: true }),
  expansionHeadroom: doublePrecision('expansion_headroom'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (t) => [index('opps_account_idx').on(t.tenantId, t.accountId, t.stage)]);

/** The partner's own relationship to an account — the S1 overlap source, consumed not rebuilt. */
export const overlapRecords = pgTable('overlap_records', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  accountId: text('account_id').notNull(),
  source: text('source').notNull(),           // crossbeam-class provider
  partnerStatus: text('partner_status').notNull(), // customer | prospect | open_opportunity
  vendorStatus: text('vendor_status').notNull(),   // prospect | customer | open_opportunity
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
}, (t) => [index('overlap_partner_idx').on(t.tenantId, t.partnerId)]);

/* ---------------------------------------------------------- CRM sync plumbing */

export const crmMappings = pgTable('crm_mappings', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  entityType: text('entity_type').notNull(),  // account | opportunity | registration | partner
  relayId: text('relay_id').notNull(),
  system: text('system').notNull(),           // adapter id
  externalId: text('external_id').notNull(),
  syncedAt: timestamp('synced_at', { withTimezone: true }).notNull(),
}, (t) => [uniqueIndex('crm_mappings_unique').on(t.tenantId, t.entityType, t.relayId, t.system)]);

/** §8: `subscribeChanges` degrades to cron-driven polling on a watermark. This is the watermark. */
export const syncWatermarks = pgTable('sync_watermarks', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  system: text('system').notNull(),
  entityType: text('entity_type').notNull(),
  watermark: timestamp('watermark', { withTimezone: true }).notNull(),
}, (t) => [uniqueIndex('watermark_unique').on(t.tenantId, t.system, t.entityType)]);

/** §8: "Quarantine, not guess." Divergence surfaces to channel ops; nothing is silently overwritten. */
export const quarantine = pgTable('quarantine', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  entityType: text('entity_type').notNull(),
  relayId: text('relay_id').notNull(),
  externalId: text('external_id'),
  divergence: jsonb('divergence').notNull(),
  detectedAt: timestamp('detected_at', { withTimezone: true }).notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: text('resolved_by'),
});

/** §8: durable outbox. Writes survive adapter downtime; a replay creates no duplicate. */
export const outbox = pgTable('outbox', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  operation: text('operation').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  payload: jsonb('payload').notNull(),
  status: text('status').notNull(),           // pending | in_flight | done | failed | quarantined
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  result: jsonb('result'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('outbox_idempotency_unique').on(t.tenantId, t.idempotencyKey),
  index('outbox_pending_idx').on(t.status, t.nextAttemptAt),
]);

/* ------------------------------------------------------- signals & the AI layer */

export const signals = pgTable('signals', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  type: text('type').notNull(),               // S1..S6
  subjectRef: text('subject_ref').notNull(),  // account id
  claimBasis: jsonb('claim_basis').notNull(),
  evidenceRefs: jsonb('evidence_refs').notNull(), // EvidenceRef[]
  firedAt: timestamp('fired_at', { withTimezone: true }).notNull(),
  status: text('status').notNull(),           // fired | consumed | abstained
  abstainReason: text('abstain_reason'),
}, (t) => [index('signals_partner_idx').on(t.tenantId, t.partnerId, t.type)]);

export const recommendations = pgTable('recommendations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  partnerUserId: text('partner_user_id').notNull(),
  signalId: text('signal_id').notNull(),
  subjectRef: text('subject_ref').notNull(),
  claim: text('claim').notNull(),
  evidence: jsonb('evidence').notNull(),      // EvidenceRef[], length >= 1 enforced in code
  suggestedAction: text('suggested_action').notNull(),
  partnerValue: text('partner_value').notNull(),
  confidence: doublePrecision('confidence').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  surface: text('surface').notNull(),         // slack | email
  generatedBy: text('generated_by').notNull(),
  status: text('status').notNull(),           // queued | delivered | responded | expired
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
}, (t) => [index('recs_partner_idx').on(t.tenantId, t.partnerId, t.status)]);

export const recommendationResponses = pgTable('recommendation_responses', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  recommendationId: text('recommendation_id').notNull(),
  response: text('response').notNull(),       // interested | not_now | not_my_account
  rawText: text('raw_text'),
  surface: text('surface').notNull(),
  respondedAt: timestamp('responded_at', { withTimezone: true }).notNull(),
});

/* ------------------------------------------------------------ §10.4 attention budget */

export const contactEvents = pgTable('contact_events', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerUserId: text('partner_user_id').notNull(),
  signalType: text('signal_type').notNull(),
  recommendationId: text('recommendation_id'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
}, (t) => [index('contact_events_user_idx').on(t.tenantId, t.partnerUserId, t.sentAt)]);

export const signalSuppressions = pgTable('signal_suppressions', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  partnerUserId: text('partner_user_id'),
  signalType: text('signal_type').notNull(),
  pausedUntil: timestamp('paused_until', { withTimezone: true }),
  reason: text('reason').notNull(),           // decay | partner_request | ops
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (t) => [index('suppressions_idx').on(t.tenantId, t.partnerId, t.signalType)]);

/* ------------------------------------------------------------- registrations */

export const registrations = pgTable('registrations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  partnerUserId: text('partner_user_id'),
  accountId: text('account_id').notNull(),
  signalId: text('signal_id'),
  recommendationId: text('recommendation_id'),
  source: text('source').notNull(),           // relay | partner_initiated | import
  status: text('status').notNull(),           // draft | submitted | auto_approved | in_review | conflicted | approved | rejected | withdrawn | expired
  dealValue: doublePrecision('deal_value').notNull(),
  expectedCloseDate: timestamp('expected_close_date', { withTimezone: true }).notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionReason: text('decision_reason'),
  /** §10.2 protection window — set when a registration is approved. */
  protectionExpiresAt: timestamp('protection_expires_at', { withTimezone: true }),
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull(),
}, (t) => [
  index('registrations_account_idx').on(t.tenantId, t.accountId, t.status),
  index('registrations_partner_idx').on(t.tenantId, t.partnerId, t.status),
]);

/** §10.2: rules are authored by channel ops, versioned, and every evaluation logs the version. */
export const conflictRuleVersions = pgTable('conflict_rule_versions', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  version: integer('version').notNull(),
  rules: jsonb('rules').notNull(),            // ConflictRuleSet
  effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
  authoredBy: text('authored_by').notNull(),
}, (t) => [uniqueIndex('rule_version_unique').on(t.tenantId, t.version)]);

export const conflictEvaluations = pgTable('conflict_evaluations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  registrationId: text('registration_id').notNull(),
  ruleVersion: integer('rule_version').notNull(),
  outcome: text('outcome').notNull(),         // clean | conflict
  firedRules: jsonb('fired_rules').notNull(), // FiredRule[] — vendor-internal, never sent to a partner
  inputs: jsonb('inputs').notNull(),
  evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull(),
}, (t) => [index('conflict_eval_reg_idx').on(t.tenantId, t.registrationId)]);

/* ------------------------------------------------------------------- audit */

export const auditLog = pgTable('audit_log', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull(),
  actorType: text('actor_type').notNull(),    // system | partner_user | vendor_user
  actorId: text('actor_id'),
  action: text('action').notNull(),
  subjectType: text('subject_type').notNull(),
  subjectId: text('subject_id').notNull(),
  inputs: jsonb('inputs').notNull(),
  ruleVersion: integer('rule_version'),
  evidence: jsonb('evidence'),
  /** §10.3: every automated action is reversible for 24 hours before it is final. */
  reversibleUntil: timestamp('reversible_until', { withTimezone: true }),
  reversedAt: timestamp('reversed_at', { withTimezone: true }),
  reversedBy: text('reversed_by'),
}, (t) => [index('audit_subject_idx').on(t.tenantId, t.subjectType, t.subjectId)]);

/* --------------------------------------------------- enablement (J6) + tokens */

export const enablementAssets = pgTable('enablement_assets', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  topics: jsonb('topics').notNull(),          // string[]
  approved: boolean('approved').notNull(),
  version: integer('version').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const contentGaps = pgTable('content_gaps', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerId: text('partner_id').notNull(),
  question: text('question').notNull(),
  surface: text('surface').notNull(),
  askedAt: timestamp('asked_at', { withTimezone: true }).notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
});

/** §6 J2: signed, single-use, 7-day action links. No login wall, ever. */
export const actionTokens = pgTable('action_tokens', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerUserId: text('partner_user_id').notNull(),
  recommendationId: text('recommendation_id'),
  registrationId: text('registration_id'),
  action: text('action').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
});

/** Outbound partner messages, so surface parity is observable rather than asserted. */
export const deliveries = pgTable('deliveries', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  partnerUserId: text('partner_user_id').notNull(),
  recommendationId: text('recommendation_id'),
  registrationId: text('registration_id'),
  surface: text('surface').notNull(),
  kind: text('kind').notNull(),               // recommendation | confirmation | outcome | answer
  body: jsonb('body').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
}, (t) => [index('deliveries_user_idx').on(t.tenantId, t.partnerUserId)]);
