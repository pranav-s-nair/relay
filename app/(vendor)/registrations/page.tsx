import { appContext, DEMO_TENANT } from '../../lib/context';
import { registrationQueue } from '@adapters/store/views';
import { Card, Empty, Pill, Table } from '../../ui';

export const dynamic = 'force-dynamic';

/**
 * spec.md §11.2 — the registration queue: pending, conflicted and auto-approved, each with the
 * rule that fired and the full evidence.
 *
 * This page shows the *internal* side of a conflict, including the other partner. That is correct
 * here and would be a spec violation on a partner surface; the two views are produced by
 * different code paths for exactly that reason.
 */
export default async function RegistrationsPage() {
  const ctx = await appContext();
  const queue = await registrationQueue(ctx.db, DEMO_TENANT);

  const conflicted = queue.filter((row) => row.registration.status === 'conflicted');
  const pending = queue.filter((row) => row.registration.status === 'in_review');
  const approved = queue.filter((row) => row.registration.status === 'auto_approved');

  return (
    <>
      <h1 style={{ fontSize: 20, margin: '0 0 18px', letterSpacing: '-0.02em' }}>Registrations</h1>

      <Card title={`Conflicted — needs a human (${conflicted.length})`} hint="Never auto-approved, at any confidence. The rule that fired is named.">
        {conflicted.length === 0 ? <Empty>Nothing conflicted.</Empty> : (
          <Table
            head={['Partner', 'Account', 'Value', 'Rule fired', 'Rule version', 'Submitted']}
            rows={conflicted.map((row) => [
              row.partnerName,
              row.accountName,
              `£${row.registration.dealValue.toLocaleString()}`,
              <code key="r" style={{ fontSize: 12 }}>
                {firedRuleNames(row.evaluation?.firedRules).join(', ') || '—'}
              </code>,
              row.evaluation?.ruleVersion ?? '—',
              row.registration.submittedAt?.toDateString() ?? '—',
            ])}
          />
        )}
      </Card>

      <Card title={`Awaiting review (${pending.length})`} hint="Clean, but outside the tier's auto-approve envelope.">
        {pending.length === 0 ? <Empty>Nothing waiting.</Empty> : (
          <Table
            head={['Partner', 'Tier', 'Account', 'Value', 'Reason', 'Submitted']}
            rows={pending.map((row) => [
              row.partnerName,
              <Pill key="t" value={row.camAssigned ? 'managed' : 'tail'} />,
              row.accountName,
              `£${row.registration.dealValue.toLocaleString()}`,
              row.registration.decisionReason?.replace(/_/g, ' ') ?? '—',
              row.registration.submittedAt?.toDateString() ?? '—',
            ])}
          />
        )}
      </Card>

      <Card title={`Auto-approved (${approved.length})`} hint="Inside the envelope, protected, already written to the CRM.">
        {approved.length === 0 ? <Empty>None yet.</Empty> : (
          <Table
            head={['Partner', 'Segment', 'Account', 'Value', 'Protected until', 'Source']}
            rows={approved.slice(0, 25).map((row) => [
              row.partnerName,
              <Pill key="s" value={row.camAssigned ? 'managed' : 'tail'} />,
              row.accountName,
              `£${row.registration.dealValue.toLocaleString()}`,
              row.registration.protectionExpiresAt?.toDateString() ?? '—',
              row.registration.source,
            ])}
          />
        )}
      </Card>
    </>
  );
}

function firedRuleNames(firedRules: unknown): string[] {
  if (!Array.isArray(firedRules)) return [];
  return firedRules.map((r) => String((r as { rule?: string }).rule ?? 'unknown'));
}
