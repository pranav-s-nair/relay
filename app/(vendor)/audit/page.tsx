import { appContext, DEMO_TENANT } from '../../lib/context';
import { auditTrail, openQuarantine } from '@adapters/store/views';
import { Card, Empty, Table } from '../../ui';

export const dynamic = 'force-dynamic';

/** spec.md §11.5 — every automated action, its inputs, its evidence and its reversal state. */
export default async function AuditPage() {
  const ctx = await appContext();
  const [entries, quarantined] = await Promise.all([
    auditTrail(ctx.db, DEMO_TENANT, 150),
    openQuarantine(ctx.db, DEMO_TENANT),
  ]);

  return (
    <>
      <h1 style={{ fontSize: 20, margin: '0 0 18px', letterSpacing: '-0.02em' }}>Audit</h1>

      <Card title={`Quarantined (${quarantined.length})`} hint="spec.md §8 — divergence we refused to guess at. A human decides.">
        {quarantined.length === 0 ? <Empty>Nothing quarantined.</Empty> : (
          <Table
            head={['Entity', 'Relay id', 'External id', 'Divergence', 'Detected']}
            rows={quarantined.map((row) => [
              row.entityType,
              row.relayId,
              row.externalId ?? '—',
              <code key="d" style={{ fontSize: 12 }}>{JSON.stringify(row.divergence)}</code>,
              row.detectedAt.toDateString(),
            ])}
          />
        )}
      </Card>

      <Card title="Decision log" hint="Inputs, rule version, actor and reversal window for every automated action.">
        <Table
          head={['When', 'Action', 'Actor', 'Subject', 'Rule v', 'Reversible until']}
          rows={entries.map((entry) => [
            entry.at.toISOString().replace('T', ' ').slice(0, 19),
            <code key="a" style={{ fontSize: 12 }}>{entry.action}</code>,
            `${entry.actorType}${entry.actorId ? `: ${entry.actorId}` : ''}`,
            `${entry.subjectType} ${entry.subjectId}`,
            entry.ruleVersion ?? '—',
            entry.reversibleUntil
              ? entry.reversibleUntil.toISOString().slice(0, 16).replace('T', ' ')
              : 'final',
          ])}
        />
      </Card>
    </>
  );
}
