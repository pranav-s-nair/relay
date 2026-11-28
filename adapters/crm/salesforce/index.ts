import {
  attributionStrategyFor,
  type ActivityWrite, type ChangeSet, type CrmAccount, type CrmAdapter, type CrmCapabilities,
  type CrmOpportunity, type CrmPartnerLink, type RegistrationUpsert, type UpsertResult,
} from '../contract';
import { SalesforceAuth, type SalesforceAuthConfig } from './auth';

/**
 * One implementation of the §8 contract. Not the shape of the product — one implementation of it.
 *
 * Two things here are worth a reviewer's attention:
 *
 * 1. `upsertRegistration` uses an external-id upsert (`PATCH .../Relay_Registration_Id__c/<id>`).
 *    The CRM itself enforces the idempotency; we are not deduplicating in application memory that
 *    a serverless function is about to throw away. A replay is a no-op at the far end.
 *
 * 2. `subscribeChanges` polls on `SystemModstamp`. Streaming CDC needs a persistent connection,
 *    which this platform does not have (plan.md §1). The capability flag says `poll`, so the
 *    degradation is declared rather than discovered.
 */
export interface SalesforceConfig extends SalesforceAuthConfig {
  apiVersion?: string;
  /** The custom object holding deal registrations in the target org. */
  registrationObject?: string;
}

const DEFAULT_API_VERSION = 'v62.0';

export class SalesforceAdapter implements CrmAdapter {
  private readonly auth: SalesforceAuth;
  private readonly apiVersion: string;
  private readonly registrationObject: string;

  constructor(
    private readonly config: SalesforceConfig,
    private readonly http: typeof fetch = fetch,
  ) {
    this.auth = new SalesforceAuth(config, http);
    this.apiVersion = config.apiVersion ?? DEFAULT_API_VERSION;
    this.registrationObject = config.registrationObject ?? 'Deal_Registration__c';
  }

  describeCapabilities(): CrmCapabilities {
    return {
      id: 'salesforce',
      label: 'Salesforce (JWT bearer)',
      changes: 'poll',
      nativeRegistrationObject: true,
      customFields: { signalId: true, source: true },
      supportsActivityWrite: true,
      supportsPartnerLinks: true,
      supportsRegistrationReadback: true,
      maxBatchSize: 200,
    };
  }

  async listAccounts(options: { since?: Date; limit?: number } = {}): Promise<CrmAccount[]> {
    const where = options.since ? `WHERE SystemModstamp > ${options.since.toISOString()}` : '';
    const limit = options.limit ? `LIMIT ${options.limit}` : '';
    const rows = await this.query<SfAccount>(
      `SELECT Id, Name, Website, Industry, NumberOfEmployees, BillingCountry, SystemModstamp
       FROM Account ${where} ORDER BY SystemModstamp ASC ${limit}`,
    );
    return rows.map((r) => ({
      externalId: r.Id,
      name: r.Name,
      domain: r.Website ? r.Website.replace(/^https?:\/\//, '').replace(/\/.*$/, '') : null,
      industry: r.Industry ?? 'Unknown',
      employees: r.NumberOfEmployees ?? 0,
      country: r.BillingCountry ?? 'Unknown',
      updatedAt: new Date(r.SystemModstamp),
    }));
  }

  async listOpportunities(options: { since?: Date; limit?: number } = {}): Promise<CrmOpportunity[]> {
    const where = options.since ? `WHERE SystemModstamp > ${options.since.toISOString()}` : '';
    const limit = options.limit ? `LIMIT ${options.limit}` : '';
    const rows = await this.query<SfOpportunity>(
      `SELECT Id, AccountId, Name, StageName, Amount, CloseDate, Owner.Name, Partner_Sourced__c,
              SystemModstamp
       FROM Opportunity ${where} ORDER BY SystemModstamp ASC ${limit}`,
    );
    return rows.map((r) => ({
      externalId: r.Id,
      accountExternalId: r.AccountId,
      name: r.Name,
      stage: normaliseStage(r.StageName),
      amount: r.Amount ?? 0,
      closeDate: new Date(r.CloseDate),
      // "Direct" is the absence of partner sourcing. Expressed here, in the adapter, so the
      // domain never has to know what this org calls it.
      isDirect: r.Partner_Sourced__c !== true,
      ownerName: r.Owner?.Name ?? 'Unknown',
      updatedAt: new Date(r.SystemModstamp),
    }));
  }

  async getPartnerLinks(partnerExternalId: string): Promise<CrmPartnerLink[]> {
    const rows = await this.query<SfPartnerLink>(
      `SELECT Id, Partner__c, Account__c, Relationship__c
       FROM Partner_Account_Link__c WHERE Partner__c = '${escapeSoql(partnerExternalId)}'`,
    );
    return rows.map((r) => ({
      externalId: r.Id,
      partnerExternalId: r.Partner__c,
      accountExternalId: r.Account__c,
      relationship: r.Relationship__c ?? 'unknown',
    }));
  }

  async upsertRegistration(input: RegistrationUpsert): Promise<UpsertResult> {
    const session = await this.auth.getSession();
    const url = `${session.instanceUrl}/services/data/${this.apiVersion}/sobjects/`
      + `${this.registrationObject}/Relay_Registration_Id__c/${encodeURIComponent(input.relayRegistrationId)}`;

    const body: Record<string, unknown> = {
      Partner__c: input.partnerExternalId,
      Account__c: input.accountExternalId,
      Amount__c: input.dealValue,
      Expected_Close_Date__c: input.expectedCloseDate.toISOString().slice(0, 10),
      Status__c: input.status,
      Relay_Source__c: 'relay',
      // J1 acceptance: the originating signal_id is persisted on the record itself.
      Relay_Signal_Id__c: input.signalId,
      Relay_Idempotency_Key__c: input.idempotencyKey,
    };

    const response = await this.http(url, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (response.status === 401) {
      this.auth.invalidate();
      throw new Error('Salesforce session expired; retry will re-authenticate');
    }
    if (!response.ok) {
      throw new Error(`Salesforce upsert failed (${response.status}): ${await response.text()}`);
    }

    // 204 means the record already existed and was patched — i.e. a replay, or an update.
    if (response.status === 204) {
      return {
        externalId: input.relayRegistrationId,
        created: false,
        attributionStrategy: attributionStrategyFor(this.describeCapabilities()),
      };
    }
    const result = (await response.json()) as { id: string; created: boolean };
    return {
      externalId: result.id,
      created: result.created,
      attributionStrategy: attributionStrategyFor(this.describeCapabilities()),
    };
  }

  async writeActivity(input: ActivityWrite): Promise<{ written: boolean; reason?: string }> {
    const session = await this.auth.getSession();
    const response = await this.http(
      `${session.instanceUrl}/services/data/${this.apiVersion}/sobjects/Task`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          WhatId: input.subjectExternalId,
          Subject: input.kind,
          Description: input.body,
          ActivityDate: input.occurredAt.toISOString().slice(0, 10),
          Status: 'Completed',
          Relay_Idempotency_Key__c: input.idempotencyKey,
        }),
      },
    );
    if (response.status === 409) return { written: false, reason: 'duplicate' };
    if (!response.ok) throw new Error(`Salesforce activity write failed (${response.status})`);
    return { written: true };
  }

  async getRegistration(relayRegistrationId: string): Promise<{ externalId: string; status: string } | null> {
    const rows = await this.query<{ Id: string; Status__c: string }>(
      `SELECT Id, Status__c FROM ${this.registrationObject}
       WHERE Relay_Registration_Id__c = '${escapeSoql(relayRegistrationId)}' LIMIT 1`,
    );
    const row = rows[0];
    return row ? { externalId: row.Id, status: row.Status__c } : null;
  }

  async subscribeChanges(since: Date): Promise<ChangeSet> {
    const [accounts, opportunities] = await Promise.all([
      this.listAccounts({ since, limit: 500 }),
      this.listOpportunities({ since, limit: 500 }),
    ]);
    const watermark = [...accounts, ...opportunities]
      .reduce((max, r) => (r.updatedAt > max ? r.updatedAt : max), since);
    return { accounts, opportunities, watermark };
  }

  private async query<T>(soql: string): Promise<T[]> {
    const session = await this.auth.getSession();
    const url = `${session.instanceUrl}/services/data/${this.apiVersion}/query?q=`
      + encodeURIComponent(soql.replace(/\s+/g, ' ').trim());
    const response = await this.http(url, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    });
    if (!response.ok) {
      throw new Error(`Salesforce query failed (${response.status}): ${await response.text()}`);
    }
    const body = (await response.json()) as { records: T[] };
    return body.records;
  }
}

function normaliseStage(stage: string): string {
  return stage.toLowerCase().replace(/[\s/]+/g, '_');
}

function escapeSoql(value: string): string {
  return value.replace(/['\\]/g, '\\$&');
}

interface SfAccount {
  Id: string; Name: string; Website: string | null; Industry: string | null;
  NumberOfEmployees: number | null; BillingCountry: string | null; SystemModstamp: string;
}
interface SfOpportunity {
  Id: string; AccountId: string; Name: string; StageName: string; Amount: number | null;
  CloseDate: string; Owner?: { Name: string }; Partner_Sourced__c: boolean | null; SystemModstamp: string;
}
interface SfPartnerLink {
  Id: string; Partner__c: string; Account__c: string; Relationship__c: string | null;
}
