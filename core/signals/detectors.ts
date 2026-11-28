import type { Clock, EvidenceRef, IdGenerator, PartnerId, SignalType, TenantId } from '../types';
import type { CrmMirrorPort, RegistrationPort, SignalRecord } from '../ports/index';
import { RENEWAL_WINDOW_DAYS, STALL_DAYS } from './catalogue';

export interface SignalCandidate {
  type: SignalType;
  partnerId: PartnerId;
  subjectRef: string;
  claimBasis: Record<string, unknown>;
  evidenceRefs: EvidenceRef[];
}

export interface DetectorDeps {
  crmMirror: CrmMirrorPort;
  registrations: RegistrationPort;
  clock: Clock;
}

/**
 * S1 — Account overlap.
 *
 * Consumes overlap records from an account-mapping provider; it does not rebuild account mapping
 * (spec.md §14 excludes that). Fires where the partner already has the relationship and has not
 * registered the account.
 */
export async function detectS1(
  tenantId: TenantId,
  partnerId: PartnerId,
  deps: DetectorDeps,
): Promise<SignalCandidate[]> {
  const overlaps = await deps.crmMirror.listOverlapsForPartner(tenantId, partnerId);
  const existing = await deps.registrations.listForPartner(tenantId, partnerId);
  const alreadyRegistered = new Set(existing.map((r) => r.accountId));

  const out: SignalCandidate[] = [];
  for (const overlap of overlaps) {
    if (alreadyRegistered.has(overlap.accountId)) continue;
    if (!['customer', 'open_opportunity'].includes(overlap.partnerStatus)) continue;

    const account = await deps.crmMirror.getAccount(tenantId, overlap.accountId);
    if (!account) continue;

    out.push({
      type: 'S1',
      partnerId,
      subjectRef: overlap.accountId,
      claimBasis: {
        partnerStatus: overlap.partnerStatus,
        vendorStatus: overlap.vendorStatus,
        source: overlap.source,
        accountName: account.name,
      },
      // Both references are records the partner may inspect: their own overlap row and the
      // account itself. Nothing here is another partner's.
      evidenceRefs: [
        { kind: 'overlap', id: overlap.id, label: `Your ${overlap.partnerStatus.replace('_', ' ')} relationship with ${account.name}` },
        { kind: 'account', id: account.id, label: `${account.name} — ${account.industry}, ${account.employees} employees` },
      ],
    });
  }
  return out;
}

/** S2 — Renewal / expansion window, from the vendor CRM. */
export async function detectS2(
  tenantId: TenantId,
  partnerId: PartnerId,
  deps: DetectorDeps,
): Promise<SignalCandidate[]> {
  const now = deps.clock.now();
  const horizon = new Date(now.getTime() + RENEWAL_WINDOW_DAYS * 86_400_000);

  const overlaps = await deps.crmMirror.listOverlapsForPartner(tenantId, partnerId);
  const linkedAccounts = new Set(overlaps.map((o) => o.accountId));
  if (linkedAccounts.size === 0) return [];

  const renewals = await deps.crmMirror.listRenewalWindowOpportunities(tenantId, { from: now, to: horizon });

  const out: SignalCandidate[] = [];
  for (const opp of renewals) {
    if (!linkedAccounts.has(opp.accountId)) continue;
    if (!opp.expansionHeadroom || opp.expansionHeadroom <= 0) continue;

    const account = await deps.crmMirror.getAccount(tenantId, opp.accountId);
    if (!account) continue;
    const daysToRenewal = Math.round(((opp.renewalDate?.getTime() ?? 0) - now.getTime()) / 86_400_000);

    out.push({
      type: 'S2',
      partnerId,
      subjectRef: opp.accountId,
      claimBasis: {
        daysToRenewal,
        expansionHeadroom: opp.expansionHeadroom,
        accountName: account.name,
      },
      evidenceRefs: [
        { kind: 'opportunity', id: opp.id, label: `${account.name} renewal in ${daysToRenewal} days` },
        { kind: 'account', id: account.id, label: `${account.name} — ${account.industry}` },
      ],
    });
  }
  return out;
}

/** S4 — Stalled registration. Relay's own data; the one signal about us, not the vendor. */
export async function detectS4(
  tenantId: TenantId,
  partnerId: PartnerId,
  deps: DetectorDeps,
): Promise<SignalCandidate[]> {
  const now = deps.clock.now();
  const cutoff = new Date(now.getTime() - STALL_DAYS * 86_400_000);
  const stalled = await deps.registrations.listStalled(tenantId, cutoff);

  const out: SignalCandidate[] = [];
  for (const reg of stalled) {
    if (reg.partnerId !== partnerId) continue;
    const account = await deps.crmMirror.getAccount(tenantId, reg.accountId);
    out.push({
      type: 'S4',
      partnerId,
      subjectRef: reg.accountId,
      claimBasis: {
        registrationId: reg.id,
        daysSinceActivity: Math.round((now.getTime() - reg.lastActivityAt.getTime()) / 86_400_000),
      },
      evidenceRefs: [
        { kind: 'registration', id: reg.id, label: `Your registration on ${account?.name ?? reg.accountId}` },
      ],
    });
  }
  return out;
}

export async function detectAll(
  tenantId: TenantId,
  partnerId: PartnerId,
  deps: DetectorDeps,
): Promise<SignalCandidate[]> {
  const [s1, s2, s4] = await Promise.all([
    detectS1(tenantId, partnerId, deps),
    detectS2(tenantId, partnerId, deps),
    detectS4(tenantId, partnerId, deps),
  ]);
  return [...s1, ...s2, ...s4];
}

export function toSignalRecord(
  candidate: SignalCandidate,
  tenantId: TenantId,
  ids: IdGenerator,
  at: Date,
): SignalRecord {
  return {
    id: ids.next('sig'),
    tenantId,
    partnerId: candidate.partnerId,
    type: candidate.type,
    subjectRef: candidate.subjectRef,
    claimBasis: candidate.claimBasis,
    evidenceRefs: candidate.evidenceRefs,
    firedAt: at,
    status: 'fired',
    abstainReason: null,
  };
}
