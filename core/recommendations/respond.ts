import type { Ports, RegistrationRecord } from '../ports/index';
import type { Clock, IdGenerator, PartnerResponse, Surface, TenantId } from '../types';
import { DomainError } from '../types';
import { draftRegistration } from '../registrations/service';
import { recordDecision } from '../audit/record';

/**
 * spec.md §6 J1 step 4-5: the partner responds in place, with no login, and `Interested` produces
 * a pre-filled draft rather than a form.
 *
 * The pre-fill comes from the vendor's own records — that is the whole point. A partner who has
 * to type what the vendor already knows has been handed a portal with extra steps.
 */
export interface RespondInput {
  tenantId: TenantId;
  recommendationId: string;
  response: PartnerResponse;
  surface: Surface;
  rawText?: string | null;
  /** J2: free text the partner added, routed on to the AI rather than dropped. */
  amendment?: string | null;
}

export type RespondOutcome =
  | { kind: 'draft_ready'; registration: RegistrationRecord; amendment: string | null }
  | { kind: 'acknowledged'; response: PartnerResponse };

export async function handleRecommendationResponse(
  input: RespondInput,
  deps: { ports: Ports; clock: Clock; ids: IdGenerator },
): Promise<RespondOutcome> {
  const { ports, clock, ids } = deps;
  const now = clock.now();

  const recommendation = await ports.recommendations.get(input.tenantId, input.recommendationId);
  if (!recommendation) throw new DomainError('Recommendation not found', 'RECOMMENDATION_NOT_FOUND');

  await ports.recommendations.recordResponse({
    id: ids.next('resp'),
    tenantId: input.tenantId,
    recommendationId: recommendation.id,
    response: input.response,
    rawText: input.rawText ?? null,
    surface: input.surface,
    respondedAt: now,
  });

  await recordDecision(
    { audit: ports.audit, clock, ids },
    {
      tenantId: input.tenantId,
      actorType: 'partner_user',
      actorId: recommendation.partnerUserId,
      action: `recommendation.${input.response}`,
      subjectType: 'recommendation',
      subjectId: recommendation.id,
      inputs: { surface: input.surface, amendment: input.amendment ?? null },
      reversible: false,
    },
  );

  const signal = await ports.signals.get(input.tenantId, recommendation.signalId);

  if (input.response === 'not_my_account') {
    // The partner has told us our data is wrong. Suppressing the signal type for this partner is
    // the least we can do; the account itself is a data-quality item for channel ops.
    await ports.budget.suppress({
      id: ids.next('sup'),
      tenantId: input.tenantId,
      partnerId: recommendation.partnerId,
      partnerUserId: recommendation.partnerUserId,
      signalType: signal?.type ?? 'S1',
      pausedUntil: new Date(now.getTime() + 90 * 86_400_000),
      reason: 'partner_request',
      createdAt: now,
    });
    return { kind: 'acknowledged', response: input.response };
  }

  if (input.response === 'not_now') {
    // Deliberately nothing else. "Not now" is a *response*, and §10.4's decay counts consecutive
    // *ignores* — a partner who answers has told us the channel works. Decay is applied at the
    // delivery gate instead, where silence is what we actually observe.
    return { kind: 'acknowledged', response: input.response };
  }

  /* --------------------------------------------------- interested: draft, pre-filled */

  const account = await ports.crmMirror.getAccount(input.tenantId, recommendation.subjectRef);
  if (!account) throw new DomainError('Subject account missing', 'ACCOUNT_NOT_FOUND');

  const opportunities = await ports.crmMirror.listOpportunitiesForAccount(input.tenantId, account.id);
  const comparable = opportunities.filter((o) => o.stage === 'closed_won');
  const estimate = comparable.length > 0
    ? Math.round(comparable.reduce((sum, o) => sum + o.amount, 0) / comparable.length)
    : estimateFromSize(account.employees);

  const registration = await draftRegistration(
    {
      tenantId: input.tenantId,
      partnerId: recommendation.partnerId,
      partnerUserId: recommendation.partnerUserId,
      accountId: account.id,
      dealValue: estimate,
      expectedCloseDate: new Date(now.getTime() + 90 * 86_400_000),
      notes: input.amendment ?? null,
      signalId: recommendation.signalId,
      recommendationId: recommendation.id,
      source: 'relay',
    },
    { ports, clock, ids },
  );

  return { kind: 'draft_ready', registration, amendment: input.amendment ?? null };
}

/** A defensible starting number the partner can correct. Not a prediction. */
function estimateFromSize(employees: number): number {
  if (employees > 10_000) return 180_000;
  if (employees > 2_000) return 95_000;
  if (employees > 500) return 55_000;
  return 30_000;
}
