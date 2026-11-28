import { NextResponse } from 'next/server';
import { appContext, DEMO_TENANT } from '../../../lib/context';
import { reconcile } from '@jobs/reconcile';
import { authorizeCron } from '../auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Polls the CRM on a watermark and quarantines divergence. Never overwrites (§8). */
export async function GET(request: Request): Promise<Response> {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const ctx = await appContext();
  return NextResponse.json(await reconcile(ctx, { tenantId: DEMO_TENANT }));
}
