import { appContext, DEMO_TENANT } from '../../lib/context';
import { buildActivationView } from '@core/partners/activation';
import { abstentionSummary, outboxHealth, openQuarantine } from '@adapters/store/views';
import { Card, Empty, Pill, Stat, Table } from '../../ui';

export const dynamic = 'force-dynamic';

/**
 * spec.md §11.1 + §6 J4 — the activation view.
 *
 * Step 1 of the demo opens here. The two numbers that matter are the size of the tail and how
 * much of it is dormant; everything else on the page exists to make those two credible.
 */
export default async function ActivationPage() {
  const ctx = await appContext();
  const view = await buildActivationView({ tenantId: DEMO_TENANT }, { ports: ctx.ports, clock: ctx.clock });
  const [abstentions, outbox, quarantined] = await Promise.all([
    abstentionSummary(ctx.db, DEMO_TENANT),
    outboxHealth(ctx.db, DEMO_TENANT),
    openQuarantine(ctx.db, DEMO_TENANT),
  ]);

  return (
    <>
      <h1 style={{ fontSize: 20, margin: '0 0 18px', letterSpacing: '-0.02em' }}>Activation</h1>

      <Card title="The base" hint="Segmented by whether a partner has a channel account manager, not by tier.">
        <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap' }}>
          <Stat label="Partners" value={view.totals.partners} />
          <Stat label="Managed" value={view.totals.managed} note="has a CAM" />
          <Stat label="Tail" value={view.totals.tail} note="no CAM" />
          <Stat
            label="Dormant tail"
            value={view.totals.tailDormant12mo}
            note="no registration in 12 months"
          />
        </div>
      </Card>

      <Card title="Activation in the last 90 days" hint="An activation we cannot attribute is reported as unattributed, not counted as a win.">
        <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap', marginBottom: 18 }}>
          <Stat label="Activations" value={view.totals.activationsInPeriod} />
          <Stat label="From zero" value={view.totals.activatedFromZero} note="no prior 12-month activity" />
          <Stat label="Attributed to a signal" value={view.totals.attributedToSignal} />
          <Stat label="Unattributed" value={view.totals.unattributed} />
        </div>
        <Table
          head={['Segment', 'Partners', 'Activations', 'From zero']}
          rows={view.bySegment.map((segment) => [
            <Pill key="s" value={segment.segment} />,
            segment.partners,
            segment.activations,
            segment.activatedFromZero,
          ])}
        />
      </Card>

      <Card title="Recent activations" hint="Each row names the signal that caused it.">
        {view.rows.length === 0 ? <Empty>No activations in the period.</Empty> : (
          <Table
            head={['Partner', 'Segment', 'Account', 'Signal', 'From zero', 'When']}
            rows={view.rows.slice(0, 25).map((row) => [
              row.partnerName,
              <Pill key="seg" value={row.segment} />,
              row.accountId,
              row.signalType ?? <span style={{ color: '#8b9099' }}>unattributed</span>,
              row.activatedFromZero ? 'yes' : 'no',
              row.activatedAt.toDateString(),
            ])}
          />
        )}
      </Card>

      <Card
        title="What the AI declined to send"
        hint="spec.md §9.2 — an empty queue is a valid, correct output. Abstention you cannot see is indistinguishable from a bug."
      >
        {abstentions.length === 0 ? <Empty>No abstentions recorded yet.</Empty> : (
          <Table
            head={['Reason', 'Count']}
            rows={abstentions.map((a) => [a.reason.replace(/_/g, ' '), a.count])}
          />
        )}
      </Card>

      <Card title="Sync health" hint="Outbox depth and anything quarantined for a human.">
        <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap' }}>
          {Object.entries(outbox).map(([status, count]) => (
            <Stat key={status} label={status.replace(/_/g, ' ')} value={count} />
          ))}
          <Stat label="Quarantined" value={quarantined.length} note="awaiting channel ops" />
        </div>
      </Card>
    </>
  );
}
