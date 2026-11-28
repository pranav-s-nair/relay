import { NextResponse } from 'next/server';
import { appContext } from '../../../lib/context';
import { drainOutbox } from '@jobs/outbox-worker';
import { authorizeCron } from '../auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Drains the durable outbox. The single most important scheduled job in the system (§8). */
export async function GET(request: Request): Promise<Response> {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const ctx = await appContext();
  return NextResponse.json(await drainOutbox(ctx, { limit: 25 }));
}
