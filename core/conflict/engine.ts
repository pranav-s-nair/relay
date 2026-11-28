import type { AccountId, PartnerId, TenantId, Tier } from '../types';
import type { CrmMirrorPort, RegistrationPort, RegistrationRecord, PartnerPort } from '../ports/index';
import type { ConflictRuleSet, FiredRule } from './rules';

export interface ConflictInput {
  tenantId: TenantId;
  partnerId: PartnerId;
  accountId: AccountId;
  /** The registration being evaluated, excluded from its own prior-registration check. */
  registrationId: string | null;
  at: Date;
}

export interface ConflictResult {
  outcome: 'clean' | 'conflict';
  firedRules: FiredRule[];
  inputs: Record<string, unknown>;
}

/**
 * spec.md §10.2 / §9.4 tier 3: adjudication is deterministic. The AI never decides this.
 *
 * Note the signature: there is no confidence score, no model output and no override flag in it.
 * J3's acceptance — "never auto-approved, under any confidence score" — is enforced by the
 * absence of the parameter, not by a check on its value.
 */
export async function evaluateConflict(
  input: ConflictInput,
  rules: ConflictRuleSet,
  deps: { crmMirror: CrmMirrorPort; registrations: RegistrationPort; partners: PartnerPort },
): Promise<ConflictResult> {
  const fired: FiredRule[] = [];
  const { tenantId, accountId, partnerId, at } = input;

  const account = await deps.crmMirror.getAccount(tenantId, accountId);

  // Rule 1 — active direct opportunity on the account.
  const opportunities = await deps.crmMirror.listOpportunitiesForAccount(tenantId, accountId);
  const activeDirect = opportunities.filter(
    (o) => o.isDirect && rules.activeDirectStages.includes(o.stage),
  );
  if (activeDirect.length > 0) {
    const opp = activeDirect[0]!;
    fired.push({
      rule: 'active_direct_opportunity',
      internalDetail: {
        opportunityId: opp.id, stage: opp.stage, amount: opp.amount, ownerName: opp.ownerName,
      },
      partnerSafeReason:
        'This account already has an active sales motion that predates this registration.',
      redactTokens: [opp.ownerName, opp.id, opp.name],
    });
  }

  // Rule 2 — prior registration inside the protection window.
  const existing = await deps.registrations.listForAccount(tenantId, accountId);
  for (const reg of existing) {
    if (reg.id === input.registrationId) continue;
    if (reg.partnerId === partnerId) continue;
    if (!isProtected(reg, rules, at)) continue;
    const otherPartner = await deps.partners.getPartner(tenantId, reg.partnerId);
    fired.push({
      rule: 'prior_registration_in_protection_window',
      internalDetail: {
        registrationId: reg.id,
        partnerId: reg.partnerId,
        partnerName: otherPartner?.name ?? null,
        protectionExpiresAt: reg.protectionExpiresAt,
        registeredAt: reg.submittedAt ?? reg.createdAt,
      },
      // No count, no tier, no date that narrows the field. "Another partner" is the most the
      // registering partner may learn.
      partnerSafeReason:
        'This account is inside an active registration protection window held by another partner.',
      redactTokens: [
        reg.id, reg.partnerId, otherPartner?.name ?? '',
        ...(otherPartner?.name ? otherPartner.name.split(/\s+/) : []),
      ].filter((t) => t.length > 2),
    });
    break; // One finding is enough. Listing them would itself be a signal about the other side.
  }

  // Rule 3 — named-account exclusion list.
  if (rules.enforceNamedAccounts && account?.namedAccount) {
    fired.push({
      rule: 'named_account_exclusion',
      internalDetail: { accountId, accountName: account.name },
      partnerSafeReason:
        'This account is on the vendor’s named-account list and is not open for registration.',
      redactTokens: [],
    });
  }

  return {
    outcome: fired.length > 0 ? 'conflict' : 'clean',
    firedRules: fired,
    inputs: {
      accountId, partnerId, evaluatedAt: at.toISOString(),
      openDirectOpportunities: activeDirect.length,
      priorRegistrationsOnAccount: existing.length,
      namedAccount: account?.namedAccount ?? false,
    },
  };
}

function isProtected(reg: RegistrationRecord, rules: ConflictRuleSet, at: Date): boolean {
  const holdsProtection = ['approved', 'auto_approved', 'in_review', 'submitted'].includes(reg.status);
  if (!holdsProtection) return false;
  if (reg.protectionExpiresAt) return reg.protectionExpiresAt > at;
  const anchor = reg.submittedAt ?? reg.createdAt;
  const days = rules.protectionWindowDays.registered;
  return anchor.getTime() + days * 86_400_000 > at.getTime();
}

/** §6 J3 step 3. Only reachable when the conflict evaluation came back clean. */
export function withinAutoApproveEnvelope(
  rules: ConflictRuleSet,
  tier: Tier,
  deal: { dealValue: number; expectedCloseDate: Date },
  at: Date,
): { ok: true } | { ok: false; reason: string } {
  const envelope = rules.autoApprove[tier];
  if (!envelope.enabled) return { ok: false, reason: 'auto_approve_disabled_for_tier' };
  if (deal.dealValue > envelope.maxDealValue) return { ok: false, reason: 'deal_value_above_envelope' };
  const days = (deal.expectedCloseDate.getTime() - at.getTime()) / 86_400_000;
  if (days > envelope.maxDaysToClose) return { ok: false, reason: 'close_date_beyond_envelope' };
  if (days < 0) return { ok: false, reason: 'close_date_in_the_past' };
  return { ok: true };
}
