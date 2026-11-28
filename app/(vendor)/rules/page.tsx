import { appContext, DEMO_TENANT } from '../../lib/context';
import { currentRules } from '@adapters/store/views';
import { SIGNAL_CATALOGUE } from '@core/signals/catalogue';
import { DEFAULT_BUDGET } from '@core/budget/budget';
import { Card, Table } from '../../ui';

export const dynamic = 'force-dynamic';

/** spec.md §11.3 — rules and programme config, and §7's catalogue with its honest stub column. */
export default async function RulesPage() {
  const ctx = await appContext();
  const rules = await currentRules(ctx.db, DEMO_TENANT);
  const ruleSet = rules?.rules as {
    protectionWindowDays: Record<string, number>;
    activeDirectStages: string[];
    autoApprove: Record<string, { enabled: boolean; maxDealValue: number; maxDaysToClose: number }>;
  } | undefined;
  const capabilities = ctx.crm.describeCapabilities();

  return (
    <>
      <h1 style={{ fontSize: 20, margin: '0 0 18px', letterSpacing: '-0.02em' }}>Rules</h1>

      <Card title={`Conflict rules — version ${rules?.version ?? 0}`} hint="Deterministic. Versioned. Every evaluation logs the version that ran.">
        <Table
          head={['Tier', 'Protection window', 'Auto-approve', 'Max value', 'Max days to close']}
          rows={Object.keys(ruleSet?.protectionWindowDays ?? {}).map((tier) => [
            tier,
            `${ruleSet?.protectionWindowDays[tier]} days`,
            ruleSet?.autoApprove[tier]?.enabled ? 'on' : 'off',
            `£${(ruleSet?.autoApprove[tier]?.maxDealValue ?? 0).toLocaleString()}`,
            ruleSet?.autoApprove[tier]?.maxDaysToClose ?? '—',
          ])}
        />
        <p style={{ fontSize: 12, color: '#8b9099', marginTop: 12 }}>
          Stages counted as an active direct motion: {ruleSet?.activeDirectStages?.join(', ')}.
          Named-account exclusions are enforced.
        </p>
      </Card>

      <Card title="Partner attention budget" hint="spec.md §10.4 — functional requirements, not polish.">
        <Table
          head={['Setting', 'Value']}
          rows={[
            ['Proactive touches per week', DEFAULT_BUDGET.maxTouchesPerWeek],
            ['Quiet hours (partner local)', `${DEFAULT_BUDGET.quietHours.startHour}:00 — ${DEFAULT_BUDGET.quietHours.endHour}:00`],
            ['Ignores before decay', DEFAULT_BUDGET.ignoresBeforeDecay],
            ['Decay pause', `${DEFAULT_BUDGET.decayPauseDays} days`],
            ['Opt-out', 'one click, no login, permanent'],
          ]}
        />
      </Card>

      <Card title="Signal catalogue" hint="Which signals are implemented against live data and which are seeded. Disclosed on purpose.">
        <Table
          head={['ID', 'Signal', 'Source', 'Claims to the partner', 'Status']}
          rows={Object.values(SIGNAL_CATALOGUE).map((signal) => [
            signal.id,
            signal.name,
            signal.source,
            signal.partnerClaim,
            signal.implemented ? 'implemented' : 'seeded',
          ])}
        />
      </Card>

      <Card title="CRM adapter capabilities" hint="spec.md §8 — the product degrades by flag, never by vendor name.">
        <Table
          head={['Capability', 'Value']}
          rows={[
            ['Adapter', capabilities.label],
            ['Change detection', capabilities.changes],
            ['Native registration object', String(capabilities.nativeRegistrationObject)],
            ['Custom field: signal_id', String(capabilities.customFields.signalId)],
            ['Activity write', String(capabilities.supportsActivityWrite)],
            ['Registration readback', String(capabilities.supportsRegistrationReadback)],
            ['Max batch size', capabilities.maxBatchSize],
          ]}
        />
      </Card>
    </>
  );
}
