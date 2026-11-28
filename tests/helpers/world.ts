import { createDb, resetDb, type Db } from '@db/client';
import { generateWorld, type SeedManifest } from '@seed/generator';
import { createAppContext, type AppContext } from '@jobs/runtime';
import { MockCrmAdapter } from '@adapters/crm/mock/index';
import { RecordingTransport } from '@adapters/surfaces/router';
import { DeterministicLlmClient } from '@ai/llm';
import { deterministicIds, fixedClock, type Surface } from '@core/types';

/**
 * One seeded world per test file.
 *
 * The clock is fixed and the ids are deterministic, so a failing assertion names the same record
 * on every run. The transports record instead of sending, which is how surface parity gets
 * asserted on the actual rendered output rather than on an intention.
 */
export const TEST_NOW = new Date('2026-11-27T09:00:00.000Z');
export const TEST_SCALE = 0.06;

export interface TestWorld {
  db: Db;
  ctx: AppContext;
  manifest: SeedManifest;
  crm: MockCrmAdapter;
  slack: RecordingTransport;
  email: RecordingTransport;
  clock: ReturnType<typeof fixedClock>;
  tenantId: string;
}

export async function buildWorld(options: {
  disabledSurfaces?: Surface[];
  scale?: number;
  db?: Db;
} = {}): Promise<TestWorld> {
  const db = options.db ?? (await createDb());
  await resetDb(db);

  const clock = fixedClock(TEST_NOW);
  const manifest = await generateWorld(db, {
    now: TEST_NOW, scale: options.scale ?? TEST_SCALE, seed: 20_260_401,
  });

  const crm = new MockCrmAdapter();
  const slack = new RecordingTransport('slack');
  const email = new RecordingTransport('email');

  const ctx = await createAppContext({
    db, clock, ids: deterministicIds(7), crm,
    llm: new DeterministicLlmClient(),
    transports: { slack, email },
    disabledSurfaces: options.disabledSurfaces,
  });

  return { db, ctx, manifest, crm, slack, email, clock, tenantId: manifest.tenantId };
}

/** Every message that actually reached a partner, in order, across both surfaces. */
export function allSent(world: TestWorld) {
  return [...world.slack.sent, ...world.email.sent];
}
