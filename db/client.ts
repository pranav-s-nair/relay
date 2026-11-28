/**
 * One schema, two drivers.
 *
 * **Local and tests** run PGlite — real Postgres compiled to WASM, no server. That matters more
 * than it sounds: the acceptance tests exercise the same SQL, the same constraints and the same
 * unique indexes that production will.
 *
 * **Production** (Vercel + Neon) sets `DATABASE_URL` and gets node-postgres. Vercel's filesystem
 * is ephemeral and per-invocation, so PGlite there would hand every request a fresh empty
 * database — `assertDeployable` refuses to let that happen quietly.
 */
import { drizzle as drizzleNodePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import { MIGRATIONS } from './migrations-bundle';

/**
 * Both drizzle instances expose an identical query surface; `NodePgDatabase` is the lowest common
 * denominator for typing, and the PGlite instance is cast to it inside this factory so the cast
 * lives in exactly one place. `execRaw` is attached here because the two drivers spell raw DDL
 * differently and no caller should have to care which one it holds.
 */
export type Db = NodePgDatabase<typeof schema> & {
  execRaw(sql: string): Promise<void>;
  driver: 'pglite' | 'node-postgres';
  close(): Promise<void>;
};

let singleton: Db | null = null;

export interface CreateDbOptions {
  /** PGlite only. Omit for in-memory. Ignored when a connection string is in play. */
  dataDir?: string;
  /** Overrides DATABASE_URL. Pass explicitly from scripts that target a deployed database. */
  connectionString?: string;
  /** Skip the migrations run, for scripts that want to control ordering. */
  skipMigrations?: boolean;
}

export async function createDb(options: CreateDbOptions = {}): Promise<Db> {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  // Checked here rather than only in getDb(), because callers reach the database both ways and a
  // guard that only some paths run is not a guard.
  if (!connectionString) assertDeployable();
  const db = connectionString
    ? createPostgresDb(connectionString)
    : await createPgliteDb(options.dataDir);
  if (!options.skipMigrations) await applyMigrations(db);
  return db;
}

function createPostgresDb(connectionString: string): Db {
  const pool = new Pool({
    connectionString,
    // Serverless means many short-lived instances each wanting very few connections. Neon's
    // pooled endpoint does the real pooling; this stops one instance hoarding.
    max: Number(process.env.PGPOOL_MAX ?? 3),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    ...(requiresSsl(connectionString) ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  const db = drizzleNodePg(pool, { schema }) as unknown as Db;
  db.execRaw = async (sql: string) => { await pool.query(sql); };
  db.driver = 'node-postgres';
  db.close = async () => { await pool.end(); };
  return db;
}

/**
 * Imported dynamically, and only when there is no connection string.
 *
 * PGlite ships a ~30MB WASM build of Postgres. A static import pulls it into every serverless
 * function bundle on a host that will never execute this branch, and Vercel has a hard limit on
 * unzipped function size. Loading it lazily keeps the deployed bundle to the code that runs.
 */
async function createPgliteDb(dataDir?: string): Promise<Db> {
  const [{ PGlite }, { drizzle: drizzlePglite }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('drizzle-orm/pglite'),
  ]);
  const client = new PGlite(dataDir);
  const db = drizzlePglite(client, { schema }) as unknown as Db;
  db.execRaw = async (sql: string) => { await client.exec(sql); };
  db.driver = 'pglite';
  db.close = async () => { await client.close(); };
  return db;
}

export async function getDb(): Promise<Db> {
  if (!singleton) singleton = await createDb({ dataDir: process.env.PGLITE_DIR });
  return singleton;
}

/**
 * Fail loudly rather than serve an empty world.
 *
 * On Vercel the filesystem is read-only apart from /tmp, and /tmp is not shared between
 * invocations. PGlite there would come up blank on every request — a deployment that looks fine
 * and is quietly broken, which is the worst kind of broken. So in production, no DATABASE_URL is
 * an error at startup rather than a mystery at demo time.
 */
export function assertDeployable(env: NodeJS.ProcessEnv = process.env): void {
  const isServerless = Boolean(env.VERCEL) || env.NODE_ENV === 'production';
  if (isServerless && !env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is not set. Relay cannot run on a serverless host with the embedded '
      + 'database: the filesystem is per-invocation, so every request would see an empty world. '
      + 'Provision Postgres (Neon) and set DATABASE_URL.',
    );
  }
}

/** Test and reset helper: throw the world away and build it again. */
export async function resetDb(db: Db): Promise<void> {
  await db.execRaw('drop schema public cascade; create schema public;');
  await applyMigrations(db);
}

export async function applyMigrations(db: Db): Promise<void> {
  for (const migration of MIGRATIONS) {
    for (const statement of migration.statements) {
      await db.execRaw(statement);
    }
  }
}

function requiresSsl(connectionString: string): boolean {
  if (/sslmode=disable/.test(connectionString)) return false;
  return !/^postgres(ql)?:\/\/[^/]*localhost/.test(connectionString);
}

export { schema };
