import { createAppContext, type AppContext } from '@jobs/runtime';
import { createDb } from '@db/client';

/**
 * One app context per server process.
 *
 * On Vercel each cold start builds its own; nothing in the context holds a connection or a
 * subscription, which is what makes that safe (plan.md §1).
 */
let cached: Promise<AppContext> | null = null;

export function appContext(): Promise<AppContext> {
  if (!cached) {
    cached = (async () => {
      const db = await createDb({ dataDir: process.env.PGLITE_DIR ?? '.pglite' });
      return createAppContext({ db });
    })();
  }
  return cached;
}

export const DEMO_TENANT = process.env.RELAY_TENANT_ID ?? 'tenant_meridian';
