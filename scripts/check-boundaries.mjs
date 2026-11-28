#!/usr/bin/env node
/**
 * plan.md §3: "nothing under /core may import from /adapters".
 *
 * We enforce the stronger, actually-useful version: /core may import from /core,
 * node builtins and zod — nothing else. That is what makes spec.md §8's
 * "no vendor-name conditional in core logic" structurally true rather than a
 * good intention. We also ban the literal vendor names from /core source.
 *
 * Run by `npm run check:boundaries`, in CI, and as a test (tests/architecture.test.ts),
 * so it fails the build rather than nagging in an editor.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const ALLOWED_FROM_CORE = [/^@core\//, /^\.\.?\//, /^node:/, /^zod$/];
/**
 * Banned in /core: CRM vendors and infrastructure vendors.
 *
 * NOT banned: 'slack' and 'email'. spec.md §5 makes the two surfaces domain vocabulary — a
 * partner user genuinely has a surface preference, and the parity rule is stated in those terms.
 * What core may not do is *talk* to Slack, which the import rule above already prevents.
 * §8's prohibition is specifically on CRM vendor conditionals in core logic.
 */
const BANNED_IDENTIFIERS = [
  /\bsalesforce\b/i,
  /\bsfdc\b/i,
  /\bhubspot\b/i,
  /\bdynamics\b/i,
  /\bresend\b/i,
  /\bpostmark\b/i,
  /\bvercel\b/i,
  /\binngest\b/i,
  /\bqstash\b/i,
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(full)) out.push(full);
  }
  return out;
}

const violations = [];
const coreDir = join(ROOT, 'core');

for (const file of walk(coreDir)) {
  const rel = relative(ROOT, file);
  const src = readFileSync(file, 'utf8');

  for (const m of src.matchAll(/(?:^|\n)\s*import[^;]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    if (!ALLOWED_FROM_CORE.some((re) => re.test(spec))) {
      violations.push(`${rel}: /core may not import "${spec}"`);
    }
    if (/^\.\.?\//.test(spec) && /\.\.\/\.\.\/(adapters|ai|jobs|db|app)/.test(spec)) {
      violations.push(`${rel}: /core may not reach outside /core ("${spec}")`);
    }
  }

  // Vendor names in core = the spec violation named in spec.md §8.
  const withoutComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const re of BANNED_IDENTIFIERS) {
    const hit = withoutComments.match(re);
    if (hit) violations.push(`${rel}: vendor name "${hit[0]}" appears in /core (spec.md §8)`);
  }
}

export function checkBoundaries() {
  return violations;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (violations.length) {
    console.error('Architecture boundary violations:\n' + violations.map((v) => '  - ' + v).join('\n'));
    process.exit(1);
  }
  console.log('Architecture boundaries OK: /core is pure.');
}
