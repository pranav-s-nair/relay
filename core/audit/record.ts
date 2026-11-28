import type { AuditPort } from '../ports/index';
import type { Clock, IdGenerator, TenantId } from '../types';

/** spec.md §10.3: every automated action is reversible for 24 hours and visible before it is final. */
export const REVERSIBILITY_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface AuditContext {
  audit: AuditPort;
  clock: Clock;
  ids: IdGenerator;
}

export async function recordDecision(
  ctx: AuditContext,
  entry: {
    tenantId: TenantId;
    actorType: 'system' | 'partner_user' | 'vendor_user';
    actorId: string | null;
    action: string;
    subjectType: string;
    subjectId: string;
    inputs: Record<string, unknown>;
    ruleVersion?: number | null;
    evidence?: unknown;
    /** Automated and reversible by default; a human decision is final when made. */
    reversible?: boolean;
  },
): Promise<void> {
  const at = ctx.clock.now();
  const reversible = entry.reversible ?? entry.actorType === 'system';
  await ctx.audit.write({
    id: ctx.ids.next('aud'),
    tenantId: entry.tenantId,
    at,
    actorType: entry.actorType,
    actorId: entry.actorId,
    action: entry.action,
    subjectType: entry.subjectType,
    subjectId: entry.subjectId,
    inputs: entry.inputs,
    ruleVersion: entry.ruleVersion ?? null,
    evidence: entry.evidence ?? null,
    reversibleUntil: reversible ? new Date(at.getTime() + REVERSIBILITY_WINDOW_MS) : null,
  });
}
