import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // PGlite boots a WASM Postgres per file; running files in sequence keeps memory sane.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@core': r('./core'),
      '@adapters': r('./adapters'),
      '@ai': r('./ai'),
      '@jobs': r('./jobs'),
      '@db': r('./db'),
      '@seed': r('./seed'),
      '@tests': r('./tests'),
    },
  },
});
