import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '@db/client';
import * as s from '@db/schema';

/**
 * Read models for the vendor-side app (spec.md §11).
 *
 * Reads only. The vendor app never mutates through these; anything it changes goes through the
 * same core services the partner surfaces use, so there is one path to a decision and one audit
 * trail of it.
 */
export async function registrationQueue(db: Db, tenantId: string) {
  const rows = await db.select({
    registration: s.registrations,
    partnerName: s.partners.name,
    partnerTier: s.partners.tier,
    camAssigned: s.partners.camAssigned,
    accountName: s.accounts.name,
  })
    .from(s.registrations)
    .innerJoin(s.partners, eq(s.registrations.partnerId, s.partners.id))
    .innerJoin(s.accounts, eq(s.registrations.accountId, s.accounts.id))
    .where(and(
      eq(s.registrations.tenantId, tenantId),
      sql`${s.registrations.status} in ('submitted','in_review','conflicted','auto_approved')`,
    ))
    .orderBy(desc(s.registrations.submittedAt))
    .limit(100);

  const out = [];
  for (const row of rows) {
    const [evaluation] = await db.select().from(s.conflictEvaluations).where(and(
      eq(s.conflictEvaluations.tenantId, tenantId),
      eq(s.conflictEvaluations.registrationId, row.registration.id),
    )).orderBy(desc(s.conflictEvaluations.evaluatedAt)).limit(1);
    out.push({ ...row, evaluation: evaluation ?? null });
  }
  return out;
}

export async function contentLibrary(db: Db, tenantId: string) {
  const [assets, gaps] = await Promise.all([
    db.select().from(s.enablementAssets)
      .where(eq(s.enablementAssets.tenantId, tenantId))
      .orderBy(desc(s.enablementAssets.updatedAt)),
    db.select({ gap: s.contentGaps, partnerName: s.partners.name })
      .from(s.contentGaps)
      .innerJoin(s.partners, eq(s.contentGaps.partnerId, s.partners.id))
      .where(and(eq(s.contentGaps.tenantId, tenantId), isNull(s.contentGaps.resolvedAt)))
      .orderBy(desc(s.contentGaps.askedAt)),
  ]);
  return { assets, gaps };
}

export async function auditTrail(db: Db, tenantId: string, limit = 200) {
  return db.select().from(s.auditLog)
    .where(eq(s.auditLog.tenantId, tenantId))
    .orderBy(desc(s.auditLog.at))
    .limit(limit);
}

export async function currentRules(db: Db, tenantId: string) {
  const [row] = await db.select().from(s.conflictRuleVersions)
    .where(eq(s.conflictRuleVersions.tenantId, tenantId))
    .orderBy(desc(s.conflictRuleVersions.version)).limit(1);
  return row ?? null;
}

export async function openQuarantine(db: Db, tenantId: string) {
  return db.select().from(s.quarantine).where(and(
    eq(s.quarantine.tenantId, tenantId),
    isNull(s.quarantine.resolvedAt),
  )).orderBy(desc(s.quarantine.detectedAt));
}

/** Abstentions are a first-class number: an empty queue must be visibly correct, not silent. */
export async function abstentionSummary(db: Db, tenantId: string) {
  const rows = await db.select({
    reason: s.signals.abstainReason,
    count: sql<number>`count(*)::int`,
  })
    .from(s.signals)
    .where(and(eq(s.signals.tenantId, tenantId), eq(s.signals.status, 'abstained')))
    .groupBy(s.signals.abstainReason);
  return rows.filter((r) => r.reason !== null) as Array<{ reason: string; count: number }>;
}

export async function outboxHealth(db: Db, tenantId: string) {
  const rows = await db.select({ status: s.outbox.status, count: sql<number>`count(*)::int` })
    .from(s.outbox).where(eq(s.outbox.tenantId, tenantId)).groupBy(s.outbox.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.count])) as Record<string, number>;
}
