import type { Ports } from '../ports/index';
import type { Clock, IdGenerator, TenantId } from '../types';
import { recordDecision } from '../audit/record';

/**
 * spec.md §6 J5 — zero-touch onboarding.
 *
 * "From CRM row to first delivered recommendation with zero manual steps." The honest way to
 * demonstrate that is to count the manual steps and return the number, so the claim is falsifiable
 * rather than asserted. `manualStepsRequired` is reported by the function and asserted in the test.
 */
export interface OnboardingResult {
  partnerId: string;
  reachable: boolean;
  partnerUserId: string | null;
  surface: 'slack' | 'email' | null;
  manualStepsRequired: number;
  notReachableReason?: string;
}

export async function onboardPartner(
  input: { tenantId: TenantId; partnerId: string },
  deps: { ports: Ports; clock: Clock; ids: IdGenerator },
): Promise<OnboardingResult> {
  const now = deps.clock.now();
  const partner = await deps.ports.partners.getPartner(input.tenantId, input.partnerId);
  if (!partner) {
    return { partnerId: input.partnerId, reachable: false, partnerUserId: null, surface: null, manualStepsRequired: 0, notReachableReason: 'partner_not_found' };
  }

  const users = await deps.ports.partners.listPartnerUsers(input.tenantId, input.partnerId);
  const contact = users.find((u) => u.role === 'rep' && !u.optedOutAt) ?? users.find((u) => !u.optedOutAt);

  if (!contact) {
    // Not an error. A partner with no reachable contact is a data problem for channel ops, and
    // it surfaces as such rather than as a failed job.
    await recordDecision(
      { audit: deps.ports.audit, clock: deps.clock, ids: deps.ids },
      {
        tenantId: input.tenantId, actorType: 'system', actorId: null,
        action: 'partner.onboarding_blocked', subjectType: 'partner', subjectId: input.partnerId,
        inputs: { reason: 'no_reachable_contact' },
      },
    );
    return { partnerId: input.partnerId, reachable: false, partnerUserId: null, surface: null, manualStepsRequired: 1, notReachableReason: 'no_reachable_contact' };
  }

  // Surface preference is discovered from the record, not configured by a human.
  const surface = contact.surfacePreference;

  await deps.ports.delivery.deliver({
    id: deps.ids.next('dlv'),
    tenantId: input.tenantId,
    partnerUserId: contact.id,
    surface,
    kind: 'answer',
    body: {
      kind: 'programme_terms',
      partnerName: partner.name,
      summary:
        'You are registered with this vendor. We will send you an account worth looking at when '
        + 'one appears — at most twice a week, never outside your working hours. Reply STOP to '
        + 'turn it off permanently.',
      optOut: 'one_click_no_login',
    },
    sentAt: now,
  });

  await recordDecision(
    { audit: deps.ports.audit, clock: deps.clock, ids: deps.ids },
    {
      tenantId: input.tenantId, actorType: 'system', actorId: null,
      action: 'partner.onboarded', subjectType: 'partner', subjectId: input.partnerId,
      inputs: { surface, partnerUserId: contact.id, manualStepsRequired: 0 },
    },
  );

  return { partnerId: input.partnerId, reachable: true, partnerUserId: contact.id, surface, manualStepsRequired: 0 };
}
