/**
 * spec.md §8 — the CRM adapter contract.
 *
 * Seven methods, one of which is load-bearing: `describeCapabilities`. Adapters declare what they
 * support and the product degrades by flag. A single `if (crm === '<vendor>')` in core logic is a
 * spec violation, and `npm run check:boundaries` fails the build on one.
 */
export interface CrmAccount {
  externalId: string;
  name: string;
  domain: string | null;
  industry: string;
  employees: number;
  country: string;
  updatedAt: Date;
}

export interface CrmOpportunity {
  externalId: string;
  accountExternalId: string;
  name: string;
  stage: string;
  amount: number;
  closeDate: Date;
  isDirect: boolean;
  ownerName: string;
  updatedAt: Date;
}

export interface CrmPartnerLink {
  externalId: string;
  partnerExternalId: string;
  accountExternalId: string;
  relationship: string;
}

export interface RegistrationUpsert {
  /** Relay's id. The adapter is responsible for mapping it to whatever the CRM calls things. */
  relayRegistrationId: string;
  partnerExternalId: string;
  accountExternalId: string;
  dealValue: number;
  expectedCloseDate: Date;
  status: string;
  /** J1 acceptance: this must survive the round trip, whatever the CRM supports. */
  signalId: string | null;
  source: 'relay';
  /** §8: deterministic. The adapter must treat a repeat as the same write. */
  idempotencyKey: string;
}

export interface UpsertResult {
  externalId: string;
  created: boolean;
  /** How the adapter satisfied attribution, given its capabilities. Surfaced in the demo. */
  attributionStrategy: 'native_field' | 'structured_note' | 'none';
}

export interface ActivityWrite {
  subjectExternalId: string;
  subjectType: 'account' | 'opportunity' | 'registration';
  kind: string;
  body: string;
  occurredAt: Date;
  idempotencyKey: string;
}

export interface ChangeSet {
  accounts: CrmAccount[];
  opportunities: CrmOpportunity[];
  /** The new watermark to persist. Polling adapters advance it; streaming ones would not. */
  watermark: Date;
}

export interface CrmCapabilities {
  /** Adapter id. Appears in `crm_mappings.system` and in the audit log. */
  id: string;
  label: string;
  /**
   * plan.md §1: serverless has no persistent connection, so streaming change data capture is not
   * viable on this platform. Declaring `poll` is the contract doing its job, not a compromise.
   */
  changes: 'poll' | 'stream' | 'none';
  /** Does the CRM have a first-class deal-registration object, or must we map onto opportunities? */
  nativeRegistrationObject: boolean;
  /** Can we write a custom field to carry `signal_id`? If not, attribution degrades to a note. */
  customFields: { signalId: boolean; source: boolean };
  supportsActivityWrite: boolean;
  supportsPartnerLinks: boolean;
  /** Can we read a registration back? Without it, reconciliation can only detect missing writes. */
  supportsRegistrationReadback: boolean;
  maxBatchSize: number;
}

export interface CrmAdapter {
  describeCapabilities(): CrmCapabilities;
  listAccounts(options?: { since?: Date; limit?: number }): Promise<CrmAccount[]>;
  listOpportunities(options?: { since?: Date; limit?: number }): Promise<CrmOpportunity[]>;
  getPartnerLinks(partnerExternalId: string): Promise<CrmPartnerLink[]>;
  upsertRegistration(input: RegistrationUpsert): Promise<UpsertResult>;
  writeActivity(input: ActivityWrite): Promise<{ written: boolean; reason?: string }>;
  /**
   * §8 + plan.md §1: on a serverless host this is cron-driven polling on a watermark. The caller
   * persists the returned watermark; the adapter never holds connection state.
   */
  subscribeChanges(since: Date): Promise<ChangeSet>;
  /**
   * Optional, declared by `supportsRegistrationReadback`. Reconciliation (§8) uses it to diff
   * Relay against the CRM; an adapter without it reconciles on presence alone and says so.
   */
  getRegistration?(relayRegistrationId: string): Promise<{ externalId: string; status: string } | null>;
}

/**
 * The degradation decision, in one place, driven by flags only.
 *
 * This function is the entire answer to "how do you stay CRM-agnostic?" — callers ask it what to
 * do, adapters declare what they can do, and nobody anywhere names a vendor.
 */
export function attributionStrategyFor(
  capabilities: CrmCapabilities,
): 'native_field' | 'structured_note' | 'none' {
  if (capabilities.customFields.signalId) return 'native_field';
  if (capabilities.supportsActivityWrite) return 'structured_note';
  return 'none';
}

/** A parseable attribution note, for adapters with no custom field to write into. */
export function encodeAttributionNote(input: { signalId: string | null; relayRegistrationId: string }): string {
  return `[relay] registration=${input.relayRegistrationId} signal=${input.signalId ?? 'none'} source=relay`;
}

export function decodeAttributionNote(note: string): { relayRegistrationId: string | null; signalId: string | null } {
  const reg = note.match(/registration=([^\s]+)/)?.[1] ?? null;
  const sig = note.match(/signal=([^\s]+)/)?.[1] ?? null;
  return { relayRegistrationId: reg, signalId: sig === 'none' ? null : sig };
}
