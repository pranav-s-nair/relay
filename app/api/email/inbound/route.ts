import { after, NextResponse } from 'next/server';
import { appContext, DEMO_TENANT } from '../../../lib/context';
import { handleInboundEmail } from '@jobs/actions';
import { kickOutbox } from '@jobs/kick';

export const dynamic = 'force-dynamic';

/**
 * Inbound email webhook — reply-to-act (spec.md §6 J2).
 *
 * Provider-shaped payloads differ; the parsing of *intent* does not, and lives in
 * adapters/surfaces/email/inbound.ts where it is unit-tested without a webhook.
 */
export async function POST(request: Request): Promise<Response> {
  const ctx = await appContext();
  const payload = (await request.json()) as {
    from?: string; sender?: string;
    text?: string; 'body-plain'?: string; plain?: string;
  };

  const fromEmail = extractAddress(payload.from ?? payload.sender ?? '');
  const body = payload.text ?? payload['body-plain'] ?? payload.plain ?? '';
  if (!fromEmail) return NextResponse.json({ ok: false, reason: 'no_sender' }, { status: 400 });

  const outcome = await handleInboundEmail(ctx, { tenantId: DEMO_TENANT, fromEmail, body });
  after(() => kickOutbox(ctx));
  return NextResponse.json({ ok: true, outcome: outcome.kind });
}

function extractAddress(raw: string): string | null {
  const match = raw.match(/<([^>]+)>/);
  const address = (match?.[1] ?? raw).trim().toLowerCase();
  return address.includes('@') ? address : null;
}
