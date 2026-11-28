import { NextResponse } from 'next/server';
import { appContext, DEMO_TENANT } from '../../../lib/context';
import { scanPartners } from '@jobs/signal-scan';
import { authorizeCron } from '../auth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Scheduled signal scan.
 *
 * Chunked: one invocation scans a bounded slice of the base, driven by `offset`/`limit`, so the
 * job never approaches the function duration limit however large the partner base gets
 * (plan.md §1).
 */
export async function GET(request: Request): Promise<Response> {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const url = new URL(request.url);
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Number(url.searchParams.get('limit') ?? 25);

  const ctx = await appContext();
  const partners = await ctx.ports.partners.listPartners(DEMO_TENANT, { camAssigned: false });
  const slice = partners.slice(offset, offset + limit).map((p) => p.id);

  const result = await scanPartners(ctx, { tenantId: DEMO_TENANT, partnerIds: slice });
  const nextOffset = offset + limit < partners.length ? offset + limit : null;

  return NextResponse.json({ ...result, nextOffset, totalPartners: partners.length });
}
