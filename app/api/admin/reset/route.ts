import { NextResponse } from 'next/server';
import { createDb, resetDb } from '@db/client';
import { generateWorld } from '@seed/generator';
import { seedAnchor } from '@seed/anchor';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * `seed:reset`, against the deployed database.
 *
 * plan.md §8 puts a reset at T-30m in the runbook. Locally that is a shell command; on a
 * serverless host there is no shell, so the runbook needs an endpoint. It is destructive, so it
 * requires CRON_SECRET and refuses outright if that is unset — there is no "development
 * convenience" path that could survive into production by accident.
 */
export async function POST(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: 'CRON_SECRET is not set; refusing to expose a destructive endpoint.' },
      { status: 503 },
    );
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new NextResponse('unauthorized', { status: 401 });
  }

  const url = new URL(request.url);
  const scale = Number(url.searchParams.get('scale') ?? process.env.SEED_SCALE ?? 1);
  const started = Date.now();

  const db = await createDb();
  await resetDb(db);
  const manifest = await generateWorld(db, { now: seedAnchor(), scale, seed: 20_260_401 });

  return NextResponse.json({
    ok: true,
    driver: db.driver,
    elapsedMs: Date.now() - started,
    counts: manifest.counts,
    demoSlackPartner: manifest.demoSlackPartner,
    demoEmailPartner: manifest.demoEmailPartner,
    plantedConflicts: manifest.plantedConflicts.map((c) => ({ rule: c.rule, account: c.accountName })),
  });
}
