import type { Ports, RegistrationRecord } from '../ports/index';
import type { Clock, SignalType, TenantId } from '../types';

/**
 * spec.md §6 J4 — "is the tail moving?"
 *
 * The acceptance criterion is sharp: "A managed-only view that cannot isolate the tail fails this
 * journey." So `segment` is computed from `camAssigned`, not from tier, and every activation
 * carries the signal that caused it. An activation we cannot attribute is reported as
 * unattributed rather than quietly counted.
 */
export interface ActivationRow {
  partnerId: string;
  partnerName: string;
  tier: string;
  segment: 'managed' | 'tail';
  registrationId: string;
  accountId: string;
  signalId: string | null;
  signalType: SignalType | null;
  activatedAt: Date;
  /** The P3 number: this partner had no registration in the 12 months before this one. */
  activatedFromZero: boolean;
}

export interface ActivationView {
  generatedAt: Date;
  totals: {
    partners: number;
    managed: number;
    tail: number;
    tailDormant12mo: number;
    activationsInPeriod: number;
    activatedFromZero: number;
    attributedToSignal: number;
    unattributed: number;
  };
  bySegment: Array<{
    segment: 'managed' | 'tail';
    partners: number;
    activations: number;
    activatedFromZero: number;
  }>;
  rows: ActivationRow[];
}

const YEAR_MS = 365 * 86_400_000;

export async function buildActivationView(
  input: { tenantId: TenantId; periodDays?: number },
  deps: { ports: Ports; clock: Clock },
): Promise<ActivationView> {
  const now = deps.clock.now();
  const periodStart = new Date(now.getTime() - (input.periodDays ?? 90) * 86_400_000);

  const partners = await deps.ports.partners.listPartners(input.tenantId);
  const registrations = await deps.ports.registrations.listAll(input.tenantId);

  const byPartner = new Map<string, RegistrationRecord[]>();
  for (const reg of registrations) {
    const list = byPartner.get(reg.partnerId) ?? [];
    list.push(reg);
    byPartner.set(reg.partnerId, list);
  }

  const rows: ActivationRow[] = [];
  for (const partner of partners) {
    const regs = (byPartner.get(partner.id) ?? [])
      .filter((r) => r.submittedAt !== null)
      .sort((a, b) => (a.submittedAt!.getTime() - b.submittedAt!.getTime()));

    for (const reg of regs) {
      const at = reg.submittedAt!;
      if (at < periodStart) continue;

      const priorYear = regs.filter(
        (r) => r.submittedAt! < at && r.submittedAt!.getTime() > at.getTime() - YEAR_MS,
      );

      let signalType: SignalType | null = null;
      if (reg.signalId) {
        const signal = await deps.ports.signals.get(input.tenantId, reg.signalId);
        signalType = signal?.type ?? null;
      }

      rows.push({
        partnerId: partner.id,
        partnerName: partner.name,
        tier: partner.tier,
        segment: partner.camAssigned ? 'managed' : 'tail',
        registrationId: reg.id,
        accountId: reg.accountId,
        signalId: reg.signalId,
        signalType,
        activatedAt: at,
        activatedFromZero: priorYear.length === 0,
      });
    }
  }

  const dormantCutoff = new Date(now.getTime() - YEAR_MS);
  const tailPartners = partners.filter((p) => !p.camAssigned);
  const tailDormant = tailPartners.filter((p) => {
    const regs = byPartner.get(p.id) ?? [];
    return !regs.some((r) => (r.submittedAt ?? r.createdAt) > dormantCutoff);
  }).length;

  const segment = (s: 'managed' | 'tail') => {
    const segRows = rows.filter((r) => r.segment === s);
    return {
      segment: s,
      partners: partners.filter((p) => (p.camAssigned ? 'managed' : 'tail') === s).length,
      activations: segRows.length,
      activatedFromZero: segRows.filter((r) => r.activatedFromZero).length,
    };
  };

  return {
    generatedAt: now,
    totals: {
      partners: partners.length,
      managed: partners.filter((p) => p.camAssigned).length,
      tail: tailPartners.length,
      tailDormant12mo: tailDormant,
      activationsInPeriod: rows.length,
      activatedFromZero: rows.filter((r) => r.activatedFromZero).length,
      attributedToSignal: rows.filter((r) => r.signalId !== null).length,
      unattributed: rows.filter((r) => r.signalId === null).length,
    },
    bySegment: [segment('managed'), segment('tail')],
    rows: rows.sort((a, b) => b.activatedAt.getTime() - a.activatedAt.getTime()),
  };
}
