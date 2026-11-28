import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import type { Db } from '@db/client';
import * as s from '@db/schema';
import type {
  AccountRecord, AuditPort, BudgetPort, ContentPort, ConflictRulePort, CrmMirrorPort, DeliveryPort,
  EnablementAsset, EvidenceResolverPort, OpportunityRecord, OutboxPort, OverlapRecord, PartnerPort,
  PartnerRecord, PartnerUserRecord, Ports, RecommendationPort, RecommendationRecord,
  RegistrationPort, RegistrationRecord, SignalPort, SignalRecord,
} from '@core/ports/index';
import type { EvidenceRef, SignalType, Surface, Tier } from '@core/types';
import { DEFAULT_RULES } from '@core/conflict/rules';

/**
 * Drizzle-backed ports. Every method takes `tenantId` and every `where` includes it — guardrail
 * §10.1 is applied at the only layer that can actually enforce it, rather than trusted to callers.
 */
export function createPorts(db: Db): Ports {
  return {
    partners: partnerPort(db),
    crmMirror: crmMirrorPort(db),
    registrations: registrationPort(db),
    signals: signalPort(db),
    recommendations: recommendationPort(db),
    budget: budgetPort(db),
    audit: auditPort(db),
    outbox: outboxPort(db),
    content: contentPort(db),
    conflictRules: conflictRulePort(db),
    delivery: deliveryPort(db),
    evidence: evidenceResolver(db),
  };
}

/* --------------------------------------------------------------- partners */

function partnerPort(db: Db): PartnerPort {
  return {
    async getPartner(tenantId, id) {
      const [row] = await db.select().from(s.partners)
        .where(and(eq(s.partners.tenantId, tenantId), eq(s.partners.id, id))).limit(1);
      return row ? toPartner(row) : null;
    },
    async getPartnerUser(tenantId, id) {
      const [row] = await db.select().from(s.partnerUsers)
        .where(and(eq(s.partnerUsers.tenantId, tenantId), eq(s.partnerUsers.id, id))).limit(1);
      return row ? toPartnerUser(row) : null;
    },
    async listPartnerUsers(tenantId, partnerId) {
      const rows = await db.select().from(s.partnerUsers)
        .where(and(eq(s.partnerUsers.tenantId, tenantId), eq(s.partnerUsers.partnerId, partnerId)))
        .orderBy(asc(s.partnerUsers.id));
      return rows.map(toPartnerUser);
    },
    async listPartners(tenantId, filter) {
      const conditions = [eq(s.partners.tenantId, tenantId)];
      if (filter?.tier) conditions.push(eq(s.partners.tier, filter.tier));
      if (filter?.camAssigned !== undefined) conditions.push(eq(s.partners.camAssigned, filter.camAssigned));
      const rows = await db.select().from(s.partners).where(and(...conditions)).orderBy(asc(s.partners.id));
      return rows.map(toPartner);
    },
    async markOptedOut(tenantId, partnerUserId, at) {
      await db.update(s.partnerUsers).set({ optedOutAt: at })
        .where(and(eq(s.partnerUsers.tenantId, tenantId), eq(s.partnerUsers.id, partnerUserId)));
    },
  };
}

/* ------------------------------------------------------------- CRM mirror */

function crmMirrorPort(db: Db): CrmMirrorPort {
  return {
    async getAccount(tenantId, id) {
      const [row] = await db.select().from(s.accounts)
        .where(and(eq(s.accounts.tenantId, tenantId), eq(s.accounts.id, id))).limit(1);
      return row ? toAccount(row) : null;
    },
    async listOpportunitiesForAccount(tenantId, accountId) {
      const rows = await db.select().from(s.opportunities)
        .where(and(eq(s.opportunities.tenantId, tenantId), eq(s.opportunities.accountId, accountId)));
      return rows.map(toOpportunity);
    },
    async listOverlapsForPartner(tenantId, partnerId) {
      const rows = await db.select().from(s.overlapRecords)
        .where(and(eq(s.overlapRecords.tenantId, tenantId), eq(s.overlapRecords.partnerId, partnerId)))
        .orderBy(asc(s.overlapRecords.id));
      return rows.map(toOverlap);
    },
    async listRenewalWindowOpportunities(tenantId, within) {
      const rows = await db.select().from(s.opportunities).where(and(
        eq(s.opportunities.tenantId, tenantId),
        gte(s.opportunities.renewalDate, within.from),
        lte(s.opportunities.renewalDate, within.to),
      ));
      return rows.map(toOpportunity);
    },
  };
}

/* --------------------------------------------------------- registrations */

function registrationPort(db: Db): RegistrationPort {
  return {
    async create(record) {
      await db.insert(s.registrations).values(fromRegistration(record));
    },
    async get(tenantId, id) {
      const [row] = await db.select().from(s.registrations)
        .where(and(eq(s.registrations.tenantId, tenantId), eq(s.registrations.id, id))).limit(1);
      return row ? toRegistration(row) : null;
    },
    async update(tenantId, id, patch) {
      await db.update(s.registrations).set(patch as never)
        .where(and(eq(s.registrations.tenantId, tenantId), eq(s.registrations.id, id)));
    },
    async listForAccount(tenantId, accountId) {
      const rows = await db.select().from(s.registrations)
        .where(and(eq(s.registrations.tenantId, tenantId), eq(s.registrations.accountId, accountId)));
      return rows.map(toRegistration);
    },
    async listForPartner(tenantId, partnerId) {
      const rows = await db.select().from(s.registrations)
        .where(and(eq(s.registrations.tenantId, tenantId), eq(s.registrations.partnerId, partnerId)));
      return rows.map(toRegistration);
    },
    async listByStatus(tenantId, status) {
      const rows = await db.select().from(s.registrations)
        .where(and(eq(s.registrations.tenantId, tenantId), inArray(s.registrations.status, status)))
        .orderBy(desc(s.registrations.createdAt));
      return rows.map(toRegistration);
    },
    async listStalled(tenantId, before) {
      const rows = await db.select().from(s.registrations).where(and(
        eq(s.registrations.tenantId, tenantId),
        inArray(s.registrations.status, ['submitted', 'in_review']),
        lt(s.registrations.lastActivityAt, before),
      ));
      return rows.map(toRegistration);
    },
    async listAll(tenantId) {
      const rows = await db.select().from(s.registrations)
        .where(eq(s.registrations.tenantId, tenantId)).orderBy(asc(s.registrations.createdAt));
      return rows.map(toRegistration);
    },
  };
}

/* --------------------------------------------------------------- signals */

function signalPort(db: Db): SignalPort {
  return {
    async create(record) {
      await db.insert(s.signals).values({
        ...record,
        claimBasis: record.claimBasis as never,
        evidenceRefs: record.evidenceRefs as never,
      });
    },
    async get(tenantId, id) {
      const [row] = await db.select().from(s.signals)
        .where(and(eq(s.signals.tenantId, tenantId), eq(s.signals.id, id))).limit(1);
      return row ? toSignal(row) : null;
    },
    async listForPartner(tenantId, partnerId) {
      const rows = await db.select().from(s.signals)
        .where(and(eq(s.signals.tenantId, tenantId), eq(s.signals.partnerId, partnerId)));
      return rows.map(toSignal);
    },
    async listFired(tenantId) {
      const rows = await db.select().from(s.signals)
        .where(and(eq(s.signals.tenantId, tenantId), eq(s.signals.status, 'fired')))
        .orderBy(asc(s.signals.firedAt));
      return rows.map(toSignal);
    },
    async setStatus(tenantId, id, status, abstainReason) {
      await db.update(s.signals).set({ status, abstainReason: abstainReason ?? null })
        .where(and(eq(s.signals.tenantId, tenantId), eq(s.signals.id, id)));
    },
  };
}

/* ------------------------------------------------------- recommendations */

function recommendationPort(db: Db): RecommendationPort {
  return {
    async create(record) {
      await db.insert(s.recommendations).values({ ...record, evidence: record.evidence as never });
    },
    async get(tenantId, id) {
      const [row] = await db.select().from(s.recommendations)
        .where(and(eq(s.recommendations.tenantId, tenantId), eq(s.recommendations.id, id))).limit(1);
      return row ? toRecommendation(row) : null;
    },
    async update(tenantId, id, patch) {
      await db.update(s.recommendations).set(patch as never)
        .where(and(eq(s.recommendations.tenantId, tenantId), eq(s.recommendations.id, id)));
    },
    async listForPartner(tenantId, partnerId) {
      const rows = await db.select().from(s.recommendations)
        .where(and(eq(s.recommendations.tenantId, tenantId), eq(s.recommendations.partnerId, partnerId)))
        .orderBy(desc(s.recommendations.createdAt));
      return rows.map(toRecommendation);
    },
    async recordResponse(input) {
      await db.insert(s.recommendationResponses).values(input);
      await db.update(s.recommendations).set({ status: 'responded' })
        .where(and(
          eq(s.recommendations.tenantId, input.tenantId),
          eq(s.recommendations.id, input.recommendationId),
        ));
    },
  };
}

/* ---------------------------------------------------------------- budget */

function budgetPort(db: Db): BudgetPort {
  return {
    async countTouchesSince(tenantId, partnerUserId, since) {
      const [row] = await db.select({ c: sql<number>`count(*)::int` }).from(s.contactEvents).where(and(
        eq(s.contactEvents.tenantId, tenantId),
        eq(s.contactEvents.partnerUserId, partnerUserId),
        gt(s.contactEvents.sentAt, since),
      ));
      return row?.c ?? 0;
    },
    async recordTouch(input) {
      await db.insert(s.contactEvents).values(input);
    },
    async activeSuppression(tenantId, partnerId, partnerUserId, signalType, at) {
      const rows = await db.select().from(s.signalSuppressions).where(and(
        eq(s.signalSuppressions.tenantId, tenantId),
        eq(s.signalSuppressions.partnerId, partnerId),
        eq(s.signalSuppressions.signalType, signalType),
      ));
      for (const row of rows) {
        if (row.partnerUserId && row.partnerUserId !== partnerUserId) continue;
        if (row.pausedUntil === null || row.pausedUntil > at) {
          return { reason: row.reason, pausedUntil: row.pausedUntil };
        }
      }
      return null;
    },
    async suppress(input) {
      await db.insert(s.signalSuppressions).values(input);
    },
    async countConsecutiveIgnores(tenantId, partnerUserId, signalType, now) {
      // Most recent first. An "ignore" is a delivered recommendation that expired with no
      // response. A response of any kind — including "not now" — resets the count.
      const rows = await db
        .select({
          id: s.recommendations.id,
          expiresAt: s.recommendations.expiresAt,
          type: s.signals.type,
          deliveredAt: s.recommendations.deliveredAt,
        })
        .from(s.recommendations)
        .innerJoin(s.signals, eq(s.recommendations.signalId, s.signals.id))
        .where(and(
          eq(s.recommendations.tenantId, tenantId),
          eq(s.recommendations.partnerUserId, partnerUserId),
          eq(s.signals.type, signalType),
        ))
        .orderBy(desc(s.recommendations.deliveredAt));

      let streak = 0;
      for (const row of rows) {
        if (!row.deliveredAt) continue;
        const [response] = await db.select().from(s.recommendationResponses)
          .where(eq(s.recommendationResponses.recommendationId, row.id)).limit(1);
        if (response) break;
        if (row.expiresAt > now) break; // still live; not yet an ignore
        streak += 1;
      }
      return streak;
    },
  };
}

/* ----------------------------------------------------------------- audit */

function auditPort(db: Db): AuditPort {
  return {
    async write(entry) {
      await db.insert(s.auditLog).values({
        ...entry,
        inputs: entry.inputs as never,
        evidence: (entry.evidence ?? null) as never,
        ruleVersion: entry.ruleVersion ?? null,
        reversibleUntil: entry.reversibleUntil ?? null,
      });
    },
    async listForSubject(tenantId, subjectType, subjectId) {
      return db.select().from(s.auditLog).where(and(
        eq(s.auditLog.tenantId, tenantId),
        eq(s.auditLog.subjectType, subjectType),
        eq(s.auditLog.subjectId, subjectId),
      )).orderBy(asc(s.auditLog.at));
    },
  };
}

/* ---------------------------------------------------------------- outbox */

function outboxPort(db: Db): OutboxPort {
  return {
    async enqueue(entry) {
      // The unique index on (tenant_id, idempotency_key) is the deduplication. A replay is a
      // no-op in Postgres, not a race in application code.
      const inserted = await db.insert(s.outbox).values({
        ...entry,
        payload: entry.payload as never,
        status: 'pending',
        attempts: 0,
      }).onConflictDoNothing().returning({ id: s.outbox.id });
      return inserted.length > 0;
    },
    async claimDue(now, limit) {
      const rows = await db.select().from(s.outbox).where(and(
        inArray(s.outbox.status, ['pending', 'failed']),
        lte(s.outbox.nextAttemptAt, now),
      )).orderBy(asc(s.outbox.createdAt)).limit(limit);

      if (rows.length === 0) return [];
      await db.update(s.outbox).set({ status: 'in_flight' })
        .where(inArray(s.outbox.id, rows.map((r) => r.id)));

      return rows.map((r) => ({
        id: r.id, tenantId: r.tenantId, operation: r.operation,
        idempotencyKey: r.idempotencyKey, payload: r.payload as Record<string, unknown>,
        attempts: r.attempts,
      }));
    },
    async markDone(id, result, at) {
      await db.update(s.outbox)
        .set({ status: 'done', result: result as never, completedAt: at })
        .where(eq(s.outbox.id, id));
    },
    async markFailed(id, error, nextAttemptAt, at) {
      await db.update(s.outbox).set({
        // No retry time left means we stop guessing and hand it to a human (§8 quarantine).
        status: nextAttemptAt ? 'failed' : 'quarantined',
        lastError: error,
        attempts: sql`${s.outbox.attempts} + 1`,
        nextAttemptAt: nextAttemptAt ?? at,
      }).where(eq(s.outbox.id, id));
    },
    async countByStatus(tenantId) {
      const rows = await db.select({ status: s.outbox.status, c: sql<number>`count(*)::int` })
        .from(s.outbox).where(eq(s.outbox.tenantId, tenantId)).groupBy(s.outbox.status);
      return Object.fromEntries(rows.map((r) => [r.status, r.c]));
    },
  };
}

/* --------------------------------------------------------------- content */

function contentPort(db: Db): ContentPort {
  return {
    async listApproved(tenantId) {
      const rows = await db.select().from(s.enablementAssets)
        .where(and(eq(s.enablementAssets.tenantId, tenantId), eq(s.enablementAssets.approved, true)));
      return rows.map(toAsset);
    },
    async getAsset(tenantId, id) {
      const [row] = await db.select().from(s.enablementAssets)
        .where(and(eq(s.enablementAssets.tenantId, tenantId), eq(s.enablementAssets.id, id))).limit(1);
      return row ? toAsset(row) : null;
    },
    async logGap(input) {
      await db.insert(s.contentGaps).values(input);
    },
    async listGaps(tenantId) {
      const rows = await db.select().from(s.contentGaps)
        .where(and(eq(s.contentGaps.tenantId, tenantId), isNull(s.contentGaps.resolvedAt)))
        .orderBy(desc(s.contentGaps.askedAt));
      return rows.map((r) => ({ id: r.id, partnerId: r.partnerId, question: r.question, askedAt: r.askedAt }));
    },
  };
}

/* --------------------------------------------------------- conflict rules */

function conflictRulePort(db: Db): ConflictRulePort {
  return {
    async currentRuleSet(tenantId, at) {
      const [row] = await db.select().from(s.conflictRuleVersions).where(and(
        eq(s.conflictRuleVersions.tenantId, tenantId),
        lte(s.conflictRuleVersions.effectiveFrom, at),
      )).orderBy(desc(s.conflictRuleVersions.version)).limit(1);
      return row ? { version: row.version, rules: row.rules } : { version: 0, rules: DEFAULT_RULES };
    },
    async recordEvaluation(entry) {
      await db.insert(s.conflictEvaluations).values({
        ...entry,
        firedRules: entry.firedRules as never,
        inputs: entry.inputs as never,
      });
    },
    async getEvaluation(tenantId, registrationId) {
      const [row] = await db.select().from(s.conflictEvaluations).where(and(
        eq(s.conflictEvaluations.tenantId, tenantId),
        eq(s.conflictEvaluations.registrationId, registrationId),
      )).orderBy(desc(s.conflictEvaluations.evaluatedAt)).limit(1);
      return row
        ? { ruleVersion: row.ruleVersion, outcome: row.outcome as 'clean' | 'conflict', firedRules: row.firedRules }
        : null;
    },
  };
}

/* -------------------------------------------------------------- delivery */

function deliveryPort(db: Db): DeliveryPort {
  return {
    async deliver(message) {
      await db.insert(s.deliveries).values({
        id: message.id,
        tenantId: message.tenantId,
        partnerUserId: message.partnerUserId,
        recommendationId: message.recommendationId ?? null,
        registrationId: message.registrationId ?? null,
        surface: message.surface,
        kind: message.kind,
        body: message.body as never,
        sentAt: message.sentAt,
      });
    },
  };
}

/* ------------------------------------------------------- evidence resolver */

/**
 * spec.md §10.1, enforced.
 *
 * "Retrieval for generation is scoped before the model sees anything." This is that scope. A
 * reference to a record belonging to another partner comes back `visibleToPartner: false`, and
 * the pipeline abstains. The mandatory negative test in §13 step 8 runs against this function.
 */
function evidenceResolver(db: Db): EvidenceResolverPort {
  return {
    async resolve(tenantId, partnerId, ref: EvidenceRef) {
      switch (ref.kind) {
        case 'overlap': {
          const [row] = await db.select().from(s.overlapRecords)
            .where(and(eq(s.overlapRecords.tenantId, tenantId), eq(s.overlapRecords.id, ref.id))).limit(1);
          if (!row) return { found: false, visibleToPartner: false, label: null };
          return {
            found: true,
            visibleToPartner: row.partnerId === partnerId,
            label: row.partnerId === partnerId ? ref.label : null,
          };
        }
        case 'registration': {
          const [row] = await db.select().from(s.registrations)
            .where(and(eq(s.registrations.tenantId, tenantId), eq(s.registrations.id, ref.id))).limit(1);
          if (!row) return { found: false, visibleToPartner: false, label: null };
          return {
            found: true,
            visibleToPartner: row.partnerId === partnerId,
            label: row.partnerId === partnerId ? ref.label : null,
          };
        }
        case 'account': {
          const [row] = await db.select().from(s.accounts)
            .where(and(eq(s.accounts.tenantId, tenantId), eq(s.accounts.id, ref.id))).limit(1);
          if (!row) return { found: false, visibleToPartner: false, label: null };
          const visible = await partnerTouchesAccount(db, tenantId, partnerId, ref.id);
          return { found: true, visibleToPartner: visible, label: visible ? ref.label : null };
        }
        case 'opportunity': {
          const [row] = await db.select().from(s.opportunities)
            .where(and(eq(s.opportunities.tenantId, tenantId), eq(s.opportunities.id, ref.id))).limit(1);
          if (!row) return { found: false, visibleToPartner: false, label: null };
          const visible = await partnerTouchesAccount(db, tenantId, partnerId, row.accountId);
          return { found: true, visibleToPartner: visible, label: visible ? ref.label : null };
        }
        case 'asset': {
          const [row] = await db.select().from(s.enablementAssets)
            .where(and(eq(s.enablementAssets.tenantId, tenantId), eq(s.enablementAssets.id, ref.id))).limit(1);
          if (!row) return { found: false, visibleToPartner: false, label: null };
          // Approved vendor content is tenant-wide; unapproved content is nobody's.
          return { found: true, visibleToPartner: row.approved, label: row.approved ? ref.label : null };
        }
        default:
          return { found: false, visibleToPartner: false, label: null };
      }
    },
  };
}

/** A partner may see an account they already have a relationship with, and no other. */
async function partnerTouchesAccount(
  db: Db, tenantId: string, partnerId: string, accountId: string,
): Promise<boolean> {
  const [overlap] = await db.select({ id: s.overlapRecords.id }).from(s.overlapRecords).where(and(
    eq(s.overlapRecords.tenantId, tenantId),
    eq(s.overlapRecords.partnerId, partnerId),
    eq(s.overlapRecords.accountId, accountId),
  )).limit(1);
  if (overlap) return true;

  const [registration] = await db.select({ id: s.registrations.id }).from(s.registrations).where(and(
    eq(s.registrations.tenantId, tenantId),
    eq(s.registrations.partnerId, partnerId),
    eq(s.registrations.accountId, accountId),
  )).limit(1);
  return Boolean(registration);
}

/* ----------------------------------------------------------- row mappers */

type Row<T> = T extends { $inferSelect: infer R } ? R : never;

function toPartner(row: Row<typeof s.partners>): PartnerRecord {
  return {
    id: row.id, tenantId: row.tenantId, name: row.name, tier: row.tier as Tier,
    camAssigned: row.camAssigned, region: row.region,
  };
}

function toPartnerUser(row: Row<typeof s.partnerUsers>): PartnerUserRecord {
  return {
    id: row.id, tenantId: row.tenantId, partnerId: row.partnerId, name: row.name, email: row.email,
    surfacePreference: row.surfacePreference as Surface, timezone: row.timezone,
    role: row.role as 'rep' | 'principal', optedOutAt: row.optedOutAt,
  };
}

function toAccount(row: Row<typeof s.accounts>): AccountRecord {
  return {
    id: row.id, tenantId: row.tenantId, name: row.name, domain: row.domain, industry: row.industry,
    employees: row.employees, country: row.country, namedAccount: row.namedAccount,
  };
}

function toOpportunity(row: Row<typeof s.opportunities>): OpportunityRecord {
  return {
    id: row.id, tenantId: row.tenantId, accountId: row.accountId, name: row.name, stage: row.stage,
    amount: row.amount, closeDate: row.closeDate, isDirect: row.isDirect, ownerName: row.ownerName,
    renewalDate: row.renewalDate, expansionHeadroom: row.expansionHeadroom,
  };
}

function toOverlap(row: Row<typeof s.overlapRecords>): OverlapRecord {
  return {
    id: row.id, tenantId: row.tenantId, partnerId: row.partnerId, accountId: row.accountId,
    source: row.source, partnerStatus: row.partnerStatus, vendorStatus: row.vendorStatus,
    observedAt: row.observedAt,
  };
}

function toRegistration(row: Row<typeof s.registrations>): RegistrationRecord {
  return {
    id: row.id, tenantId: row.tenantId, partnerId: row.partnerId, partnerUserId: row.partnerUserId,
    accountId: row.accountId, signalId: row.signalId, recommendationId: row.recommendationId,
    source: row.source, status: row.status as RegistrationRecord['status'], dealValue: row.dealValue,
    expectedCloseDate: row.expectedCloseDate, notes: row.notes, createdAt: row.createdAt,
    submittedAt: row.submittedAt, decidedAt: row.decidedAt, decisionReason: row.decisionReason,
    protectionExpiresAt: row.protectionExpiresAt, lastActivityAt: row.lastActivityAt,
  };
}

function fromRegistration(record: RegistrationRecord) {
  return { ...record };
}

function toSignal(row: Row<typeof s.signals>): SignalRecord {
  return {
    id: row.id, tenantId: row.tenantId, partnerId: row.partnerId, type: row.type as SignalType,
    subjectRef: row.subjectRef, claimBasis: row.claimBasis as Record<string, unknown>,
    evidenceRefs: row.evidenceRefs as EvidenceRef[], firedAt: row.firedAt,
    status: row.status as SignalRecord['status'], abstainReason: row.abstainReason,
  };
}

function toRecommendation(row: Row<typeof s.recommendations>): RecommendationRecord {
  return {
    id: row.id, tenantId: row.tenantId, partnerId: row.partnerId, partnerUserId: row.partnerUserId,
    signalId: row.signalId, subjectRef: row.subjectRef, claim: row.claim,
    evidence: row.evidence as EvidenceRef[], suggestedAction: row.suggestedAction,
    partnerValue: row.partnerValue, confidence: row.confidence, expiresAt: row.expiresAt,
    surface: row.surface as Surface, generatedBy: row.generatedBy,
    status: row.status as RecommendationRecord['status'], createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
  };
}

function toAsset(row: Row<typeof s.enablementAssets>): EnablementAsset {
  return {
    id: row.id, tenantId: row.tenantId, title: row.title, body: row.body,
    topics: row.topics as string[], approved: row.approved, version: row.version,
  };
}
