import { after, NextResponse } from 'next/server';
import { appContext, DEMO_TENANT } from '../../../lib/context';
import { verifySlackSignature } from '@adapters/surfaces/slack/index';
import { handleRecommendationResponse } from '@core/recommendations/respond';
import { submitRegistration } from '@core/registrations/service';
import { kickOutbox } from '@jobs/kick';
import type { PartnerResponse } from '@core/types';

export const dynamic = 'force-dynamic';

/**
 * Slack interactions — the 3-second rule (plan.md §1).
 *
 * The handler verifies, acknowledges, and returns. Everything of consequence runs in `after()`,
 * once the response is already on its way to Slack. No model call, no CRM write and no conflict
 * evaluation happens before the acknowledgement.
 */
export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const ctx = await appContext();

  const signature = request.headers.get('x-slack-signature') ?? '';
  const timestamp = request.headers.get('x-slack-request-timestamp') ?? '';
  const signingSecret = process.env.SLACK_SIGNING_SECRET;

  if (signingSecret && !verifySlackSignature({
    signingSecret, signature, timestamp, rawBody, now: ctx.clock.now(),
  })) {
    return new NextResponse('invalid signature', { status: 401 });
  }

  const payload = parsePayload(rawBody);
  const actionId = payload?.actions?.[0]?.action_id;
  const value = payload?.actions?.[0]?.value;

  // Acknowledged first. Always.
  after(async () => {
    try {
      if (!actionId || !value) return;
      if (isPartnerResponse(actionId)) {
        const result = await handleRecommendationResponse(
          {
            tenantId: DEMO_TENANT, recommendationId: value,
            response: actionId, surface: 'slack',
          },
          { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
        );
        if (result.kind === 'draft_ready') {
          // The draft is delivered back to the partner for confirmation — tier 1, never auto.
          await ctx.ports.delivery.deliver({
            id: ctx.ids.next('dlv'),
            tenantId: DEMO_TENANT,
            partnerUserId: result.registration.partnerUserId!,
            surface: 'slack',
            kind: 'confirmation',
            body: {
              status: 'draft',
              whatHappensNext: 'Check the numbers and confirm. Nothing is submitted until you do.',
              protectedUntil: null,
            },
            registrationId: result.registration.id,
            sentAt: ctx.clock.now(),
          });
        }
      }

      if (actionId === 'confirm_registration') {
        const registration = await ctx.ports.registrations.get(DEMO_TENANT, value);
        if (registration?.partnerUserId) {
          await submitRegistration(
            {
              tenantId: DEMO_TENANT, registrationId: value,
              confirmedByPartnerUserId: registration.partnerUserId, surface: 'slack',
            },
            { ports: ctx.ports, clock: ctx.clock, ids: ctx.ids },
          );
        }
      }

      if (actionId === 'opt_out' && payload?.user?.id) {
        await ctx.ports.partners.markOptedOut(DEMO_TENANT, value, ctx.clock.now());
      }
    } catch (error) {
      console.error('[slack.interaction] deferred work failed', error);
    }
    // The response already went back to Slack; this is pure latency work.
    await kickOutbox(ctx);
  });

  return new NextResponse('', { status: 200 });
}

interface SlackPayload {
  actions?: Array<{ action_id?: string; value?: string }>;
  user?: { id?: string };
}

function parsePayload(rawBody: string): SlackPayload | null {
  try {
    const params = new URLSearchParams(rawBody);
    const payload = params.get('payload');
    return payload ? (JSON.parse(payload) as SlackPayload) : (JSON.parse(rawBody) as SlackPayload);
  } catch {
    return null;
  }
}

function isPartnerResponse(action: string): action is PartnerResponse {
  return action === 'interested' || action === 'not_now' || action === 'not_my_account';
}
