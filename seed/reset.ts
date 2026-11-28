import { writeFileSync } from 'node:fs';
import { createDb, resetDb } from '@db/client';
import { generateWorld, type SeedManifest } from './generator';
import { seedAnchor } from './anchor';

/**
 * `npm run seed:reset` — plan.md §8, run at T-30m.
 *
 * Drops everything, rebuilds the §12 world from a fixed seed, and writes the manifest so the demo
 * script and the tests both know which partner is the dormant one and where the planted conflicts
 * are. Nobody has to find them by clicking around under time pressure.
 */
async function main(): Promise<void> {
  const started = Date.now();
  const now = seedAnchor();
  const scale = process.env.SEED_SCALE ? Number(process.env.SEED_SCALE) : 1;

  const db = await createDb({ dataDir: process.env.PGLITE_DIR ?? '.pglite' });
  await resetDb(db);

  const manifest = await generateWorld(db, { now, scale });
  writeFileSync('seed/manifest.json', JSON.stringify(manifest, null, 2));

  report(manifest, now, Date.now() - started);
}

export function report(manifest: SeedManifest, now: Date, elapsedMs: number): void {
  const c = manifest.counts;
  console.log(`\nRelay seed complete in ${(elapsedMs / 1000).toFixed(1)}s — anchored at ${now.toISOString()}\n`);
  console.log(`  partners            ${c.partners}   (${c.partnerNameVariants} name variants planted)`);
  console.log(`  partner users       ${c.partnerUsers}`);
  console.log(`  accounts            ${c.accounts}   (${c.duplicateAccounts} duplicates planted)`);
  console.log(`  opportunities       ${c.opportunities}   (${c.openOpportunities} open)`);
  console.log(`  overlap records     ${c.overlaps}`);
  console.log(`  registrations       ${c.registrations}`);
  console.log(`  enablement assets   ${c.assets}`);
  console.log(`  tail dormant 12mo   ${c.tailDormant12mo}`);
  console.log(`\n  demo partner (Slack)  ${manifest.demoSlackPartner.partnerId} → ${manifest.demoSlackPartner.accountName}`);
  console.log(`  demo partner (email)  ${manifest.demoEmailPartner.partnerId} → ${manifest.demoEmailPartner.accountName}`);
  console.log(`  planted conflicts     ${manifest.plantedConflicts.map((p) => p.rule).join(', ')}`);
  console.log('\n  manifest written to seed/manifest.json\n');
}

// Only run when invoked directly, so `scripts/provision.ts` can import `report` without
// triggering a local reset as a side effect of the import.
if (process.argv[1]?.includes('reset')) {
  main().catch((error) => {
    console.error('seed:reset failed:', error);
    process.exit(1);
  });
}
