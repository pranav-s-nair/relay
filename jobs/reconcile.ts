import { and, eq } from 'drizzle-orm';
import * as s from '@db/schema';
import type { AppContext } from './runtime';

/**
 * spec.md §8 — "a scheduled job diffs Relay against the CRM and quarantines divergence rather
 * than silently overwriting."
 *
 * The word that matters is *quarantines*. Every automated reconciliation system eventually meets
 * two records that disagree, and the tempting thing is to pick one. This picks neither and puts
 * the pair in front of channel ops.
 */
export interface ReconcileResult {
  watermarkAdvancedTo: Date | null;
  accountsUpdated: number;
  opportunitiesUpdated: number;
  registrationsChecked: number;
  divergences: number;
  missingInCrm: number;
}

export async function reconcile(
  ctx: AppContext,
  input: { tenantId: string },
): Promise<ReconcileResult> {
  const capabilities = ctx.crm.describeCapabilities();
  const system = capabilities.id;
  const now = ctx.clock.now();

  const result: ReconcileResult = {
    watermarkAdvancedTo: null, accountsUpdated: 0, opportunitiesUpdated: 0,
    registrationsChecked: 0, divergences: 0, missingInCrm: 0,
  };

  /* -------------------------------------- inbound: poll changes on the watermark (§8, plan §1) */

  const [watermarkRow] = await ctx.db.select().from(s.syncWatermarks).where(and(
    eq(s.syncWatermarks.tenantId, input.tenantId),
    eq(s.syncWatermarks.system, system),
    eq(s.syncWatermarks.entityType, 'all'),
  )).limit(1);

  const since = watermarkRow?.watermark ?? new Date(0);
  const changes = await ctx.crm.subscribeChanges(since);

  for (const account of changes.accounts) {
    const relayId = await relayIdFor(ctx, input.tenantId, system, 'account', account.externalId);
    if (!relayId) continue;
    await ctx.db.update(s.accounts)
      .set({ name: account.name, industry: account.industry, employees: account.employees })
      .where(and(eq(s.accounts.tenantId, input.tenantId), eq(s.accounts.id, relayId)));
    result.accountsUpdated += 1;
  }

  for (const opportunity of changes.opportunities) {
    const relayId = await relayIdFor(ctx, input.tenantId, system, 'opportunity', opportunity.externalId);
    if (!relayId) continue;
    await ctx.db.update(s.opportunities)
      .set({ stage: opportunity.stage, amount: opportunity.amount, isDirect: opportunity.isDirect })
      .where(and(eq(s.opportunities.tenantId, input.tenantId), eq(s.opportunities.id, relayId)));
    result.opportunitiesUpdated += 1;
  }

  await ctx.db.insert(s.syncWatermarks).values({
    id: ctx.ids.next('wm'),
    tenantId: input.tenantId,
    system,
    entityType: 'all',
    watermark: changes.watermark,
  }).onConflictDoUpdate({
    target: [s.syncWatermarks.tenantId, s.syncWatermarks.system, s.syncWatermarks.entityType],
    set: { watermark: changes.watermark },
  });
  result.watermarkAdvancedTo = changes.watermark;

  /* ----------------------------------------------- outbound: did our writes actually land? */

  const mappings = await ctx.db.select().from(s.crmMappings).where(and(
    eq(s.crmMappings.tenantId, input.tenantId),
    eq(s.crmMappings.entityType, 'registration'),
    eq(s.crmMappings.system, system),
  ));

  for (const mapping of mappings) {
    result.registrationsChecked += 1;
    const [local] = await ctx.db.select().from(s.registrations).where(and(
      eq(s.registrations.tenantId, input.tenantId),
      eq(s.registrations.id, mapping.relayId),
    )).limit(1);
    if (!local) continue;

    if (!capabilities.supportsRegistrationReadback || !ctx.crm.getRegistration) {
      // Declared degradation: without readback we can confirm the mapping exists and no more.
      continue;
    }

    const remote = await ctx.crm.getRegistration(mapping.relayId);
    if (!remote) {
      result.missingInCrm += 1;
      await quarantine(ctx, input.tenantId, mapping.relayId, mapping.externalId, {
        reason: 'missing_in_crm', localStatus: local.status,
      }, now);
      continue;
    }

    if (remote.status !== local.status) {
      result.divergences += 1;
      await quarantine(ctx, input.tenantId, mapping.relayId, mapping.externalId, {
        reason: 'status_divergence', localStatus: local.status, remoteStatus: remote.status,
      }, now);
    }
  }

  return result;
}

async function relayIdFor(
  ctx: AppContext, tenantId: string, system: string, entityType: string, externalId: string,
): Promise<string | null> {
  const [row] = await ctx.db.select().from(s.crmMappings).where(and(
    eq(s.crmMappings.tenantId, tenantId),
    eq(s.crmMappings.system, system),
    eq(s.crmMappings.entityType, entityType),
    eq(s.crmMappings.externalId, externalId),
  )).limit(1);
  return row?.relayId ?? null;
}

async function quarantine(
  ctx: AppContext, tenantId: string, relayId: string, externalId: string | null,
  divergence: Record<string, unknown>, at: Date,
): Promise<void> {
  const existing = await ctx.db.select().from(s.quarantine).where(and(
    eq(s.quarantine.tenantId, tenantId),
    eq(s.quarantine.relayId, relayId),
  )).limit(1);
  // One open quarantine per record; re-detecting the same divergence is not news.
  if (existing.some((row) => row.resolvedAt === null)) return;

  await ctx.db.insert(s.quarantine).values({
    id: ctx.ids.next('qtn'),
    tenantId,
    entityType: 'registration',
    relayId,
    externalId,
    divergence: divergence as never,
    detectedAt: at,
    resolvedAt: null,
    resolvedBy: null,
  });
}
