import { createDb, type Db } from '@db/client';

let shared: Db | null = null;

/** One PGlite instance per test process; each suite reseeds the world it needs. */
export async function testDb(): Promise<Db> {
  if (!shared) shared = await createDb();
  return shared;
}
