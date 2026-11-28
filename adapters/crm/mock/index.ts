import {
  attributionStrategyFor, encodeAttributionNote,
  type ActivityWrite, type ChangeSet, type CrmAccount, type CrmAdapter, type CrmCapabilities,
  type CrmOpportunity, type CrmPartnerLink, type RegistrationUpsert, type UpsertResult,
} from '../contract';

/**
 * The second CRM (spec.md §8, plan.md §5).
 *
 * Its capability flags are deliberately *worse* than the primary adapter's: no native registration
 * object, no custom fields. So J1 running green against this adapter is not a tautology — the same
 * journey has to survive a CRM that cannot store `signal_id` in the obvious place, and attribution
 * degrades to a structured note that `decodeAttributionNote` can read back.
 *
 * This is how §8 gets proved without integrating a second real CRM.
 */
export interface MockCrmSeed {
  accounts?: CrmAccount[];
  opportunities?: CrmOpportunity[];
  partnerLinks?: CrmPartnerLink[];
  /**
   * Override the declared capabilities.
   *
   * This is what makes §13 step 9 a real test rather than a tautology: the same J1 journey runs
   * against two adapters whose flags differ, and `signal_id` has to survive both — once in a
   * custom field, once in a parseable note.
   */
  capabilities?: Partial<CrmCapabilities>;
}

export class MockCrmAdapter implements CrmAdapter {
  private readonly accounts: CrmAccount[];
  private readonly opportunities: CrmOpportunity[];
  private readonly partnerLinks: CrmPartnerLink[];
  /** externalId -> record. Also the idempotency ledger. */
  readonly registrations = new Map<string, RegistrationUpsert & { externalId: string }>();
  private readonly byIdempotencyKey = new Map<string, UpsertResult>();
  readonly activities: ActivityWrite[] = [];
  private counter = 0;
  private readonly capabilityOverrides: Partial<CrmCapabilities>;

  constructor(seed: MockCrmSeed = {}) {
    this.accounts = seed.accounts ?? [];
    this.opportunities = seed.opportunities ?? [];
    this.partnerLinks = seed.partnerLinks ?? [];
    this.capabilityOverrides = seed.capabilities ?? {};
  }

  describeCapabilities(): CrmCapabilities {
    return {
      id: 'mock',
      label: 'Mock CRM (reduced capability)',
      changes: 'poll',
      nativeRegistrationObject: false,
      customFields: { signalId: false, source: false },
      supportsActivityWrite: true,
      supportsPartnerLinks: false,
      supportsRegistrationReadback: true,
      maxBatchSize: 25,
      ...this.capabilityOverrides,
    };
  }

  async listAccounts(options: { since?: Date; limit?: number } = {}): Promise<CrmAccount[]> {
    return filterSince(this.accounts, options);
  }

  async listOpportunities(options: { since?: Date; limit?: number } = {}): Promise<CrmOpportunity[]> {
    return filterSince(this.opportunities, options);
  }

  async getPartnerLinks(partnerExternalId: string): Promise<CrmPartnerLink[]> {
    // Capability says we do not support partner links; be honest rather than quietly empty.
    if (!this.describeCapabilities().supportsPartnerLinks) {
      throw new Error('mock adapter: getPartnerLinks unsupported (capability flag is false)');
    }
    return this.partnerLinks.filter((l) => l.partnerExternalId === partnerExternalId);
  }

  async upsertRegistration(input: RegistrationUpsert): Promise<UpsertResult> {
    const replay = this.byIdempotencyKey.get(input.idempotencyKey);
    if (replay) return { ...replay, created: false };

    const existing = [...this.registrations.values()]
      .find((r) => r.relayRegistrationId === input.relayRegistrationId);

    const externalId = existing?.externalId ?? `MOCK-OPP-${++this.counter}`;
    this.registrations.set(externalId, { ...input, externalId });

    const strategy = attributionStrategyFor(this.describeCapabilities());
    if (strategy === 'structured_note') {
      // No custom field to hold signal_id, so attribution rides on a note we can parse back.
      this.activities.push({
        subjectExternalId: externalId,
        subjectType: 'registration',
        kind: 'relay_attribution',
        body: encodeAttributionNote({
          signalId: input.signalId, relayRegistrationId: input.relayRegistrationId,
        }),
        occurredAt: new Date(),
        idempotencyKey: `${input.idempotencyKey}:attr`,
      });
    }

    const result: UpsertResult = { externalId, created: !existing, attributionStrategy: strategy };
    this.byIdempotencyKey.set(input.idempotencyKey, result);
    return result;
  }

  async writeActivity(input: ActivityWrite): Promise<{ written: boolean; reason?: string }> {
    if (this.activities.some((a) => a.idempotencyKey === input.idempotencyKey)) {
      return { written: false, reason: 'duplicate' };
    }
    this.activities.push(input);
    return { written: true };
  }

  async subscribeChanges(since: Date): Promise<ChangeSet> {
    return {
      accounts: this.accounts.filter((a) => a.updatedAt > since),
      opportunities: this.opportunities.filter((o) => o.updatedAt > since),
      watermark: new Date(),
    };
  }

  async getRegistration(relayRegistrationId: string): Promise<{ externalId: string; status: string } | null> {
    const row = [...this.registrations.values()]
      .find((r) => r.relayRegistrationId === relayRegistrationId);
    return row ? { externalId: row.externalId, status: row.status } : null;
  }

  /** Test affordance: simulate the CRM being edited behind our back, for the reconciliation drill. */
  mutateRegistrationStatus(externalId: string, status: string): void {
    const current = this.registrations.get(externalId);
    if (current) this.registrations.set(externalId, { ...current, status });
  }
}

function filterSince<T extends { updatedAt: Date }>(
  rows: T[], options: { since?: Date; limit?: number },
): T[] {
  let out = options.since ? rows.filter((r) => r.updatedAt > options.since!) : [...rows];
  if (options.limit) out = out.slice(0, options.limit);
  return out;
}
