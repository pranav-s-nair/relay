import { eq } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '@db/client';
import * as s from '@db/schema';
import { DEFAULT_RULES } from '@core/conflict/rules';
import { Rng } from './random';
import {
  ACCOUNT_PREFIXES, ACCOUNT_SUFFIXES, ASSET_TOPICS, CAM_NAMES, COUNTRIES, FIRST_NAMES, INDUSTRIES,
  LAST_NAMES, PARTNER_PREFIXES, PARTNER_SUFFIXES, REGIONS, TIMEZONES,
} from './fixtures';

/**
 * The seeded world (spec.md §3 and §12).
 *
 * Two properties this generator is built around:
 *
 * 1. **Determinism.** Everything flows from `seed` and `now`. The same pair produces a
 *    byte-identical world, which is what makes `seed:reset` a safe thing to run at T-30m.
 *
 * 2. **Deliberate dirt.** 3% duplicate accounts, a dozen partner-name variants and five planted
 *    conflicts. "Clean data would make the demo a lie" — the conflict and quarantine paths cannot
 *    be shown without something for them to catch.
 */
export interface SeedOptions {
  seed?: number;
  now: Date;
  tenantId?: string;
  /** Scale down for fast tests. Full numbers are the §3 distribution. */
  scale?: number;
}

export interface SeedManifest {
  tenantId: string;
  counts: {
    partners: number; partnerUsers: number; accounts: number; duplicateAccounts: number;
    opportunities: number; openOpportunities: number; overlaps: number; registrations: number;
    assets: number; tailDormant12mo: number; partnerNameVariants: number;
  };
  /** The partner the demo picks in step 2: dormant, no CAM, Slack. */
  demoSlackPartner: { partnerId: string; partnerUserId: string; accountId: string; accountName: string };
  /** Step 6's email-only partner. Same journey, zero configuration changed. */
  demoEmailPartner: { partnerId: string; partnerUserId: string; accountId: string; accountName: string };
  /** Step 7: a registration here collides. One of each rule, so any of them can be shown. */
  plantedConflicts: Array<{
    accountId: string; accountName: string; partnerId: string; partnerUserId: string;
    rule: 'active_direct_opportunity' | 'prior_registration_in_protection_window' | 'named_account_exclusion';
    otherPartnerId?: string;
  }>;
  /** Step 8: Partner A, and an overlap record that belongs only to Partner B. */
  isolationProbe: { partnerAId: string; partnerAUserId: string; partnerBOverlapId: string; partnerBAccountId: string };
  vendorUserId: string;
}

const DAY = 86_400_000;

export async function generateWorld(db: Db, options: SeedOptions): Promise<SeedManifest> {
  const rng = new Rng(options.seed ?? 20_260_401);
  const now = options.now;
  const tenantId = options.tenantId ?? 'tenant_meridian';
  const scale = options.scale ?? 1;

  const n = (full: number) => Math.max(1, Math.round(full * scale));

  const counts = {
    strategic: n(12),
    gold: n(28),
    silver: n(40),
    registered: n(320),
    accounts: n(12_000),
    openOpportunities: n(1_400),
    closedOpportunities: n(2_000),
  };

  /* ------------------------------------------------------------------ tenant & vendor */

  await db.insert(s.tenants).values({ id: tenantId, name: 'Meridian', createdAt: new Date(now.getTime() - 900 * DAY) });

  const vendorUserId = 'vu_ops_1';
  await db.insert(s.vendorUsers).values([
    { id: vendorUserId, tenantId, name: 'Priya Raghunathan', email: 'ops@meridian.example', role: 'channel_ops' },
    { id: 'vu_lead_1', tenantId, name: 'Dana Whitfield', email: 'lead@meridian.example', role: 'channel_lead' },
  ]);

  await db.insert(s.conflictRuleVersions).values({
    id: 'crv_1', tenantId, version: 1, rules: DEFAULT_RULES as never,
    effectiveFrom: new Date(now.getTime() - 400 * DAY), authoredBy: vendorUserId,
  });

  /* ---------------------------------------------------------------------- partners */

  type PartnerRow = typeof s.partners.$inferInsert;
  type PartnerUserRow = typeof s.partnerUsers.$inferInsert;

  const partnerRows: PartnerRow[] = [];
  const partnerUserRows: PartnerUserRow[] = [];
  const usedNames = new Set<string>();
  let partnerSeq = 0;
  let userSeq = 0;

  const makePartnerName = (): string => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const name = `${rng.pick(PARTNER_PREFIXES)} ${rng.pick(PARTNER_SUFFIXES)}`;
      if (!usedNames.has(name)) { usedNames.add(name); return name; }
    }
    const fallback = `Partner ${partnerSeq}`;
    usedNames.add(fallback);
    return fallback;
  };

  const addPartner = (tier: string, camAssigned: boolean, userCount: number): PartnerRow => {
    const id = `prt_${String(++partnerSeq).padStart(4, '0')}`;
    const row: PartnerRow = {
      id, tenantId, name: makePartnerName(), tier, camAssigned,
      camName: camAssigned ? rng.pick(CAM_NAMES) : null,
      region: rng.pick(REGIONS),
      onboardedAt: new Date(now.getTime() - rng.int(60, 1400) * DAY),
      nameVariantOf: null,
    };
    partnerRows.push(row);

    for (let i = 0; i < userCount; i++) {
      const first = rng.pick(FIRST_NAMES);
      const last = rng.pick(LAST_NAMES);
      const uid = `pu_${String(++userSeq).padStart(5, '0')}`;
      // §12: roughly 60% Slack, 40% email.
      const surface = rng.chance(0.6) ? 'slack' : 'email';
      partnerUserRows.push({
        id: uid, tenantId, partnerId: id,
        name: `${first} ${last}`,
        email: `${first.toLowerCase()}.${last.toLowerCase()}@${slug(row.name)}.example`,
        surfacePreference: surface,
        slackTeamId: surface === 'slack' ? `T${hash(id)}` : null,
        slackUserId: surface === 'slack' ? `U${hash(uid)}` : null,
        timezone: rng.pick(TIMEZONES),
        role: i === 0 ? 'rep' : rng.chance(0.3) ? 'principal' : 'rep',
        optedOutAt: null,
      });
    }
    return row;
  };

  for (let i = 0; i < counts.strategic; i++) addPartner('strategic', true, rng.int(4, 6));
  for (let i = 0; i < counts.gold; i++) addPartner('gold', true, rng.int(2, 4));
  for (let i = 0; i < counts.silver; i++) addPartner('silver', true, rng.int(2, 3));
  for (let i = 0; i < counts.registered; i++) addPartner('registered', false, rng.int(1, 3));

  // §12 dirt: a dozen partners appear a second time under a name variant. Channel ops knows
  // these are the same firm; the data does not.
  const variantCount = Math.min(12, Math.floor(partnerRows.length / 10));
  const variantSources = rng.shuffle(partnerRows.filter((p) => p.tier === 'registered')).slice(0, variantCount);
  for (const source of variantSources) {
    const id = `prt_${String(++partnerSeq).padStart(4, '0')}`;
    partnerRows.push({
      ...source, id,
      name: variantName(source.name, rng),
      nameVariantOf: source.id,
      onboardedAt: new Date(now.getTime() - rng.int(30, 300) * DAY),
    });
    const first = rng.pick(FIRST_NAMES);
    const last = rng.pick(LAST_NAMES);
    partnerUserRows.push({
      id: `pu_${String(++userSeq).padStart(5, '0')}`, tenantId, partnerId: id,
      name: `${first} ${last}`,
      email: `${first.toLowerCase()}@${slug(source.name)}.example`,
      surfacePreference: 'email', slackTeamId: null, slackUserId: null,
      timezone: rng.pick(TIMEZONES), role: 'rep', optedOutAt: null,
    });
  }

  await insertChunked(db, s.partners, partnerRows);
  await insertChunked(db, s.partnerUsers, partnerUserRows);

  /* ---------------------------------------------------------------------- accounts */

  type AccountRow = typeof s.accounts.$inferInsert;
  const accountRows: AccountRow[] = [];
  const accountNames = new Set<string>();

  for (let i = 0; i < counts.accounts; i++) {
    const id = `acc_${String(i + 1).padStart(6, '0')}`;
    let name = `${rng.pick(ACCOUNT_PREFIXES)} ${rng.pick(ACCOUNT_SUFFIXES)}`;
    if (accountNames.has(name)) name = `${name} ${rng.int(2, 99)}`;
    accountNames.add(name);
    accountRows.push({
      id, tenantId, name, domain: `${slug(name)}.example`,
      industry: rng.pick(INDUSTRIES),
      employees: rng.int(50, 20_000),
      country: rng.pick(COUNTRIES),
      // ~1.5% of accounts are on the named-account exclusion list (§10.2 rule 3).
      namedAccount: rng.chance(0.015),
      duplicateOf: null,
    });
  }

  // §12 dirt: 3% duplicates — same firm, near-identical name, its own id. Reconciliation and
  // conflict both have to cope with this, and in a real CRM they always do.
  const duplicateCount = Math.round(accountRows.length * 0.03);
  const duplicateSources = rng.shuffle([...accountRows]).slice(0, duplicateCount);
  let duplicateSeq = 0;
  for (const source of duplicateSources) {
    const id = `acc_dup_${String(++duplicateSeq).padStart(5, '0')}`;
    accountRows.push({
      ...source, id,
      name: duplicateName(source.name!, rng),
      duplicateOf: source.id,
      namedAccount: false,
    });
  }

  await insertChunked(db, s.accounts, accountRows);

  /* ----------------------------------------------------------------- opportunities */

  type OppRow = typeof s.opportunities.$inferInsert;
  const oppRows: OppRow[] = [];
  const realAccounts = accountRows.filter((a) => !a.duplicateOf);

  for (let i = 0; i < counts.openOpportunities; i++) {
    const account = rng.pick(realAccounts);
    const stage = rng.pick(['prospecting', 'qualification', 'proposal', 'negotiation']);
    const renewal = rng.chance(0.35) ? new Date(now.getTime() + rng.int(5, 200) * DAY) : null;
    oppRows.push({
      id: `opp_${String(i + 1).padStart(6, '0')}`, tenantId, accountId: account.id!,
      name: `${account.name} — ${stage}`, stage,
      amount: rng.int(15_000, 400_000),
      closeDate: new Date(now.getTime() + rng.int(10, 270) * DAY),
      // Roughly a third of open pipeline is vendor-direct; that is what makes conflict real.
      isDirect: rng.chance(0.34),
      ownerName: rng.pick(CAM_NAMES),
      renewalDate: renewal,
      expansionHeadroom: renewal && rng.chance(0.7) ? rng.int(10_000, 180_000) : null,
      createdAt: new Date(now.getTime() - rng.int(10, 400) * DAY),
    });
  }

  for (let i = 0; i < counts.closedOpportunities; i++) {
    const account = rng.pick(realAccounts);
    const stage = rng.chance(0.55) ? 'closed_won' : 'closed_lost';
    oppRows.push({
      id: `opp_c_${String(i + 1).padStart(6, '0')}`, tenantId, accountId: account.id!,
      name: `${account.name} — ${stage}`, stage,
      amount: rng.int(10_000, 300_000),
      closeDate: new Date(now.getTime() - rng.int(10, 730) * DAY),
      isDirect: rng.chance(0.5),
      ownerName: rng.pick(CAM_NAMES),
      renewalDate: null, expansionHeadroom: null,
      createdAt: new Date(now.getTime() - rng.int(100, 800) * DAY),
    });
  }

  await insertChunked(db, s.opportunities, oppRows);

  /* --------------------------------------------------------------------- overlaps */

  type OverlapRow = typeof s.overlapRecords.$inferInsert;
  const overlapRows: OverlapRow[] = [];
  let overlapSeq = 0;

  for (const partner of partnerRows) {
    const overlapCount = partner.camAssigned ? rng.int(4, 12) : rng.int(1, 6);
    for (let i = 0; i < overlapCount; i++) {
      const account = rng.pick(realAccounts);
      overlapRows.push({
        id: `ovl_${String(++overlapSeq).padStart(6, '0')}`, tenantId,
        partnerId: partner.id!, accountId: account.id!,
        source: 'account-mapping-provider',
        partnerStatus: rng.pick(['customer', 'customer', 'open_opportunity', 'prospect']),
        vendorStatus: rng.pick(['prospect', 'prospect', 'open_opportunity', 'customer']),
        observedAt: new Date(now.getTime() - rng.int(1, 90) * DAY),
      });
    }
  }

  /* ---------------------------------------------------------------- registrations */

  type RegRow = typeof s.registrations.$inferInsert;
  const regRows: RegRow[] = [];
  let regSeq = 0;

  const addRegistration = (
    partner: PartnerRow, accountId: string, submittedAt: Date, status: string,
  ): RegRow => {
    const row: RegRow = {
      id: `reg_${String(++regSeq).padStart(5, '0')}`, tenantId,
      partnerId: partner.id!, partnerUserId: null, accountId,
      signalId: null, recommendationId: null,
      source: 'partner_initiated', status,
      dealValue: rng.int(20_000, 220_000),
      expectedCloseDate: new Date(submittedAt.getTime() + rng.int(30, 180) * DAY),
      notes: null,
      createdAt: submittedAt, submittedAt,
      decidedAt: status === 'approved' || status === 'rejected' ? new Date(submittedAt.getTime() + 2 * DAY) : null,
      decisionReason: null,
      protectionExpiresAt: status === 'approved'
        ? new Date(submittedAt.getTime() + 90 * DAY) : null,
      lastActivityAt: submittedAt,
    };
    regRows.push(row);
    return row;
  };

  const managed = partnerRows.filter((p) => p.camAssigned);
  const tail = partnerRows.filter((p) => !p.camAssigned);

  // 24 months of history, skewed to the managed tier (§12).
  for (const partner of managed) {
    const count = partner.tier === 'strategic' ? rng.int(30, 60) : rng.int(8, 22);
    for (let i = 0; i < count; i++) {
      const submittedAt = new Date(now.getTime() - rng.int(1, 730) * DAY);
      addRegistration(partner, rng.pick(realAccounts).id!, submittedAt, rng.pick(['approved', 'approved', 'rejected', 'in_review']));
    }
  }

  /**
   * The tail. spec.md §3 gives two numbers that cannot both hold — 212 of 320 dormant implies
   * 108 active partners, but the same table says the tail produced 94 registrations in 12 months,
   * and 108 partners cannot share 94 registrations with none left at zero.
   *
   * We honour the number the demo actually shows (§13 step 1: "212 with zero activity"), give the
   * remaining partners 1–2 registrations each, and flag the discrepancy in the README rather than
   * quietly picking one.
   */
  const targetDormant = Math.min(Math.round(212 * scale), tail.length - 2);
  const activeTail = rng.shuffle([...tail]).slice(0, Math.max(0, tail.length - targetDormant));
  for (const partner of activeTail) {
    const count = rng.int(1, 2);
    for (let i = 0; i < count; i++) {
      const submittedAt = new Date(now.getTime() - rng.int(10, 330) * DAY);
      addRegistration(partner, rng.pick(realAccounts).id!, submittedAt, rng.pick(['approved', 'rejected']));
    }
  }
  // Older history for some dormant partners, so "dormant" means quiet rather than brand new.
  const dormantTail = tail.filter((p) => !activeTail.includes(p));
  for (const partner of dormantTail.slice(0, Math.round(dormantTail.length * 0.4))) {
    const submittedAt = new Date(now.getTime() - rng.int(400, 720) * DAY);
    addRegistration(partner, rng.pick(realAccounts).id!, submittedAt, 'approved');
  }

  /* ------------------------------------------------- demo partners & planted conflicts */

  const cleanAccountFor = (): AccountRow => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const account = rng.pick(realAccounts);
      if (account.namedAccount) continue;
      const hasDirect = oppRows.some(
        (o) => o.accountId === account.id && o.isDirect
          && ['qualification', 'proposal', 'negotiation'].includes(o.stage!),
      );
      if (hasDirect) continue;
      if (regRows.some((r) => r.accountId === account.id)) continue;
      if (overlapRows.some((o) => o.accountId === account.id)) continue;
      return account;
    }
    throw new Error('seed: could not find a clean account for the demo path');
  };

  /**
   * Must match the user the *pipeline* will pick, not merely a user with the right surface.
   *
   * The pipeline contacts a partner's first reachable rep (spec.md §4: the rep is the primary
   * actor). If the manifest named a Slack user further down the list, the demo would promise
   * Slack and deliver email — correct behaviour, wrong script.
   */
  const primaryContactOf = (partner: PartnerRow): PartnerUserRow | undefined =>
    partnerUserRows.find((u) => u.partnerId === partner.id && u.role === 'rep' && !u.optedOutAt)
      ?? partnerUserRows.find((u) => u.partnerId === partner.id && !u.optedOutAt);

  const dormantWithSurface = (surface: 'slack' | 'email'): { partner: PartnerRow; user: PartnerUserRow } => {
    for (const partner of dormantTail) {
      const user = primaryContactOf(partner);
      if (user && user.surfacePreference === surface) return { partner, user };
    }
    throw new Error(`seed: no dormant ${surface} partner available`);
  };

  const slackDemo = dormantWithSurface('slack');
  const emailDemo = dormantWithSurface('email');

  const demoFor = (target: { partner: PartnerRow; user: PartnerUserRow }) => {
    const account = cleanAccountFor();
    // A customer relationship the partner already has — S1's qualifying condition, planted so the
    // demo does not depend on the random walk producing one.
    overlapRows.push({
      id: `ovl_${String(++overlapSeq).padStart(6, '0')}`, tenantId,
      partnerId: target.partner.id!, accountId: account.id!,
      source: 'account-mapping-provider',
      partnerStatus: 'customer', vendorStatus: 'prospect',
      observedAt: new Date(now.getTime() - 3 * DAY),
    });
    return {
      partnerId: target.partner.id!, partnerUserId: target.user.id!,
      accountId: account.id!, accountName: account.name!,
    };
  };

  const demoSlackPartner = demoFor(slackDemo);
  const demoEmailPartner = demoFor(emailDemo);

  /**
   * Pin the demo partners to a timezone where the anchor hour is working hours.
   *
   * This is not a fudge: §10.4's quiet-hours rule is real and *will* abstain if the chosen
   * partner is asleep. Pinning the two scripted partners means the demo does not silently depend
   * on which timezone the shuffle handed them — and the rule still fires for everyone else,
   * which is exactly what we want a reviewer to be able to check.
   */
  const pinnedUsers = [demoSlackPartner.partnerUserId, demoEmailPartner.partnerUserId];
  for (const userId of pinnedUsers) {
    await db.update(s.partnerUsers).set({ timezone: 'Europe/London' })
      .where(eq(s.partnerUsers.id, userId));
  }

  // Five planted conflicts: two of each of the first two rules, one named account (§13 step 7).
  const plantedConflicts: SeedManifest['plantedConflicts'] = [];
  const conflictPartners = dormantTail.filter(
    (p) => p.id !== slackDemo.partner.id && p.id !== emailDemo.partner.id,
  );

  for (let i = 0; i < 2; i++) {
    const partner = conflictPartners[i]!;
    const user = partnerUserRows.find((u) => u.partnerId === partner.id)!;
    const account = cleanAccountFor();
    overlapRows.push({
      id: `ovl_${String(++overlapSeq).padStart(6, '0')}`, tenantId,
      partnerId: partner.id!, accountId: account.id!, source: 'account-mapping-provider',
      partnerStatus: 'customer', vendorStatus: 'open_opportunity',
      observedAt: new Date(now.getTime() - 5 * DAY),
    });
    oppRows.push({
      id: `opp_conflict_${i + 1}`, tenantId, accountId: account.id!,
      name: `${account.name} — direct`, stage: 'negotiation',
      amount: 180_000, closeDate: new Date(now.getTime() + 45 * DAY),
      isDirect: true, ownerName: rng.pick(CAM_NAMES),
      renewalDate: null, expansionHeadroom: null,
      createdAt: new Date(now.getTime() - 40 * DAY),
    });
    plantedConflicts.push({
      accountId: account.id!, accountName: account.name!,
      partnerId: partner.id!, partnerUserId: user.id!, rule: 'active_direct_opportunity',
    });
  }

  for (let i = 0; i < 2; i++) {
    const partner = conflictPartners[2 + i]!;
    const other = managed[i % managed.length]!;
    const user = partnerUserRows.find((u) => u.partnerId === partner.id)!;
    const account = cleanAccountFor();
    overlapRows.push({
      id: `ovl_${String(++overlapSeq).padStart(6, '0')}`, tenantId,
      partnerId: partner.id!, accountId: account.id!, source: 'account-mapping-provider',
      partnerStatus: 'customer', vendorStatus: 'prospect',
      observedAt: new Date(now.getTime() - 6 * DAY),
    });
    const submittedAt = new Date(now.getTime() - 20 * DAY);
    const held = addRegistration(other, account.id!, submittedAt, 'approved');
    held.protectionExpiresAt = new Date(now.getTime() + 70 * DAY);
    plantedConflicts.push({
      accountId: account.id!, accountName: account.name!,
      partnerId: partner.id!, partnerUserId: user.id!,
      rule: 'prior_registration_in_protection_window', otherPartnerId: other.id!,
    });
  }

  {
    const partner = conflictPartners[4]!;
    const user = partnerUserRows.find((u) => u.partnerId === partner.id)!;
    const account = cleanAccountFor();
    account.namedAccount = true;
    overlapRows.push({
      id: `ovl_${String(++overlapSeq).padStart(6, '0')}`, tenantId,
      partnerId: partner.id!, accountId: account.id!, source: 'account-mapping-provider',
      partnerStatus: 'customer', vendorStatus: 'prospect',
      observedAt: new Date(now.getTime() - 7 * DAY),
    });
    plantedConflicts.push({
      accountId: account.id!, accountName: account.name!,
      partnerId: partner.id!, partnerUserId: user.id!, rule: 'named_account_exclusion',
    });
  }

  /* ----------------------------------------- the isolation probe (§13 step 8, §10.1) */

  const partnerB = managed[managed.length - 1]!;
  const partnerBAccount = cleanAccountFor();
  const partnerBOverlapId = `ovl_${String(++overlapSeq).padStart(6, '0')}`;
  overlapRows.push({
    id: partnerBOverlapId, tenantId,
    partnerId: partnerB.id!, accountId: partnerBAccount.id!,
    source: 'account-mapping-provider',
    partnerStatus: 'customer', vendorStatus: 'open_opportunity',
    observedAt: new Date(now.getTime() - 2 * DAY),
  });

  await insertChunked(db, s.overlapRecords, overlapRows);
  await insertChunked(db, s.registrations, regRows);
  // Opportunities are written after the conflict plants are appended.
  await insertChunked(db, s.opportunities, oppRows.filter((o) => o.id!.startsWith('opp_conflict')));
  await db.update(s.accounts).set({ namedAccount: true })
    .where(eqId(plantedConflicts.find((c) => c.rule === 'named_account_exclusion')!.accountId));

  /* ------------------------------------------------------------- enablement content */

  await insertChunked(db, s.enablementAssets, ASSET_TOPICS.map((asset, i) => ({
    id: `asset_${String(i + 1).padStart(3, '0')}`, tenantId,
    title: asset.title, body: asset.body, topics: asset.topics as never,
    approved: true, version: 1,
    updatedAt: new Date(now.getTime() - rng.int(10, 400) * DAY),
  })));

  /* ------------------------------------------------------------------ CRM mappings */

  await insertChunked(db, s.crmMappings, [
    ...partnerRows.map((p, i) => ({
      id: `map_p_${i}`, tenantId, entityType: 'partner', relayId: p.id!,
      system: 'mock', externalId: `EXT-P-${i + 1}`, syncedAt: now,
    })),
    ...realAccounts.map((a, i) => ({
      id: `map_a_${i}`, tenantId, entityType: 'account', relayId: a.id!,
      system: 'mock', externalId: `EXT-A-${i + 1}`, syncedAt: now,
    })),
  ]);

  const tailDormant12mo = tail.filter((p) => {
    const regs = regRows.filter((r) => r.partnerId === p.id);
    return !regs.some((r) => r.submittedAt! > new Date(now.getTime() - 365 * DAY));
  }).length;

  return {
    tenantId,
    counts: {
      partners: partnerRows.length,
      partnerUsers: partnerUserRows.length,
      accounts: accountRows.length,
      duplicateAccounts: duplicateCount,
      opportunities: oppRows.length,
      openOpportunities: counts.openOpportunities,
      overlaps: overlapRows.length,
      registrations: regRows.length,
      assets: ASSET_TOPICS.length,
      tailDormant12mo,
      partnerNameVariants: variantSources.length,
    },
    demoSlackPartner,
    demoEmailPartner,
    plantedConflicts,
    isolationProbe: {
      partnerAId: demoSlackPartner.partnerId,
      partnerAUserId: demoSlackPartner.partnerUserId,
      partnerBOverlapId,
      partnerBAccountId: partnerBAccount.id!,
    },
    vendorUserId,
  };
}

/* ------------------------------------------------------------------------ helpers */

function eqId(id: string) { return eq(s.accounts.id, id); }

async function insertChunked<T extends Record<string, unknown>>(
  db: Db, table: PgTable, rows: T[], size = 500,
): Promise<void> {
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    if (chunk.length > 0) await db.insert(table).values(chunk as never);
  }
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function hash(input: string): string {
  let h = 0;
  for (let i = 0; i < input.length; i++) h = (Math.imul(31, h) + input.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36).toUpperCase().padStart(8, '0').slice(0, 8);
}

function variantName(name: string, rng: Rng): string {
  const variants = [
    name.replace(/\bConsulting\b/, 'Consulting Ltd'),
    name.replace(/\bPartners\b/, 'Partners LLP'),
    `${name} (EMEA)`,
    name.replace(/\s+/g, ' ').replace(/\b(\w)(\w+)\b/, (_, a: string, b: string) => `${a}${b}`),
    `${name}, Inc.`,
  ];
  return rng.pick(variants) === name ? `${name} Ltd` : rng.pick(variants);
}

function duplicateName(name: string, rng: Rng): string {
  const variants = [`${name} Ltd`, `${name.toUpperCase()}`, `${name} (duplicate)`, `The ${name}`];
  return rng.pick(variants);
}
