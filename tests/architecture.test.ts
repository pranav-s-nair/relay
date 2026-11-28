import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * plan.md §3: "nothing under /core may import from /adapters... Add it in Phase 0, not later."
 *
 * A lint rule nags; a test fails the build. This is the version that holds.
 */
describe('architecture boundaries', () => {
  it('keeps /core pure — no adapter imports, no CRM vendor names', () => {
    expect(() => execFileSync('node', ['scripts/check-boundaries.mjs'], { encoding: 'utf8' }))
      .not.toThrow();
  });

  it('keeps the §8 adapter contract free of any single vendor assumption', () => {
    const contract = readFileSync('adapters/crm/contract.ts', 'utf8');
    const body = contract.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const vendor of [/salesforce/i, /hubspot/i, /dynamics/i]) {
      expect(body).not.toMatch(vendor);
    }
  });

  it('routes every CRM write through the outbox — core never calls an adapter', () => {
    const files = walk('core');
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      expect(src, `${file} must not import an adapter`).not.toMatch(/from ['"]@adapters/);
      expect(src, `${file} must not import the job layer`).not.toMatch(/from ['"]@jobs/);
    }
  });
});

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * The deployment guard.
 *
 * `assertDeployable` exists so a serverless deploy without DATABASE_URL fails loudly instead of
 * serving an empty world from a per-invocation filesystem. It was briefly dead code — `createDb`
 * reached the embedded database without ever calling it — which is exactly the kind of guard that
 * passes review and protects nothing. These tests pin it to the path that actually runs.
 */
describe('deployment guard', () => {
  it('refuses the embedded database when running on Vercel without DATABASE_URL', async () => {
    const { assertDeployable } = await import('@db/client');
    expect(() => assertDeployable({ VERCEL: '1' } as unknown as NodeJS.ProcessEnv)).toThrowError(/DATABASE_URL/);
    expect(() => assertDeployable({ NODE_ENV: 'production' } as unknown as NodeJS.ProcessEnv))
      .toThrowError(/DATABASE_URL/);
  });

  it('allows the embedded database locally, and anywhere DATABASE_URL is set', async () => {
    const { assertDeployable } = await import('@db/client');
    expect(() => assertDeployable({} as unknown as NodeJS.ProcessEnv)).not.toThrow();
    expect(() => assertDeployable({ NODE_ENV: 'development' } as unknown as NodeJS.ProcessEnv)).not.toThrow();
    expect(() => assertDeployable(
      { VERCEL: '1', DATABASE_URL: 'postgres://x' } as unknown as NodeJS.ProcessEnv,
    )).not.toThrow();
  });

  it('is reached by createDb, not only by getDb', async () => {
    const { createDb } = await import('@db/client');
    const previous = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      await expect(createDb({ dataDir: undefined })).rejects.toThrow(/DATABASE_URL/);
    } finally {
      if (previous === undefined) delete process.env.VERCEL; else process.env.VERCEL = previous;
    }
  });
});
