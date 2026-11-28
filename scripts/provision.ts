/**
 * Migrate and seed a *deployed* database.
 *
 * Run once after the Vercel project and its Postgres exist:
 *
 *     DATABASE_URL='postgres://…' npx tsx scripts/provision.ts
 *
 * Safe to re-run: it drops and rebuilds the world from the fixed seed, which is the same thing
 * `npm run seed:reset` does locally and what the runbook asks for at T-30m.
 */
import { createDb, resetDb } from '@db/client';
import { generateWorld } from '@seed/generator';
import { seedAnchor } from '@seed/anchor';
import { report } from '@seed/reset';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL is required. This script is for a deployed database;');
    console.error('use `npm run seed:reset` for the local embedded one.');
    process.exit(1);
  }

  const host = connectionString.replace(/:[^:@/]*@/, ':***@').replace(/\?.*$/, '');
  console.log(`\nProvisioning ${host}`);

  const started = Date.now();
  const now = seedAnchor();
  const scale = process.env.SEED_SCALE ? Number(process.env.SEED_SCALE) : 1;

  const db = await createDb({ connectionString });
  console.log(`  driver: ${db.driver}`);
  await resetDb(db);

  const manifest = await generateWorld(db, { now, scale, seed: 20_260_401 });
  report(manifest, now, Date.now() - started);
  await db.close();
}

main().catch((error) => {
  console.error('provision failed:', error);
  process.exit(1);
});
