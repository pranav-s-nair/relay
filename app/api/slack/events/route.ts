import { after, NextResponse } from 'next/server';
import { appContext, DEMO_TENANT } from '../../../lib/context';
import { verifySlackSignature } from '@adapters/surfaces/slack/index';
import { answerFromApprovedContent } from '@ai/enablement';
import { eq, and } from 'drizzle-orm';
import * as s from '@db/schema';

export const dynamic = 'force-dynamic';

/** Slack events: URL verification, then J6 questions answered in the thread. Ack first. */
export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const ctx = await appContext();

  const body = JSON.parse(rawBody) as {
    type?: string; challenge?: string;
    event?: { type?: string; text?: string; user?: string; bot_id?: string };
  };

  if (body.type === 'url_verification') {
    return NextResponse.json({ challenge: body.challenge });
  }

  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (signingSecret && !verifySlackSignature({
    signingSecret,
    signature: request.headers.get('x-slack-signature') ?? '',
    timestamp: request.headers.get('x-slack-request-timestamp') ?? '',
    rawBody,
    now: ctx.clock.now(),
  })) {
    return new NextResponse('invalid signature', { status: 401 });
  }

  after(async () => {
    try {
      const event = body.event;
      if (!event || event.bot_id || !event.text || !event.user) return;

      const [user] = await ctx.db.select().from(s.partnerUsers).where(and(
        eq(s.partnerUsers.tenantId, DEMO_TENANT),
        eq(s.partnerUsers.slackUserId, event.user),
      )).limit(1);
      if (!user) return;

      const result = await answerFromApprovedContent(
        {
          tenantId: DEMO_TENANT, partnerId: user.partnerId,
          question: event.text, surface: 'slack',
        },
        { content: ctx.ports.content, llm: ctx.llm, clock: ctx.clock, ids: ctx.ids },
      );

      await ctx.ports.delivery.deliver({
        id: ctx.ids.next('dlv'),
        tenantId: DEMO_TENANT,
        partnerUserId: user.id,
        surface: 'slack',
        kind: 'answer',
        body: result.kind === 'answer'
          ? { answer: result.answer, sources: result.sources.map((x) => x.title) }
          : { answer: result.message, sources: [] },
        sentAt: ctx.clock.now(),
      });
    } catch (error) {
      console.error('[slack.events] deferred work failed', error);
    }
  });

  return new NextResponse('', { status: 200 });
}
