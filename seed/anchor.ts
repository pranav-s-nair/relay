/**
 * The seed anchor.
 *
 * plan.md Phase 0 wants `seed:reset` to return a byte-identical world, but the world contains
 * relative dates — renewals "within 90 days", registrations "in the last 12 months" — so a world
 * anchored to the wall clock differs between two resets a minute apart.
 *
 * The resolution: anchor to the start of the current UTC day. Resets on the same day are
 * byte-identical, and the relative dates stay meaningful. `RELAY_DEMO_NOW` pins it absolutely for
 * a rehearsal that must match a recording.
 */
export function seedAnchor(env: NodeJS.ProcessEnv = process.env): Date {
  const pinned = env.RELAY_DEMO_NOW;
  if (pinned) {
    const parsed = new Date(pinned);
    if (!Number.isNaN(parsed.getTime())) return parsed;
    throw new Error(`RELAY_DEMO_NOW is not a valid date: ${pinned}`);
  }
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9, 0, 0, 0));
}
