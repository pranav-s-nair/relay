import { createDb, type Db } from '@db/client';
import { createPorts } from '@adapters/store/index';
import { createSurfaceRouter, RecordingTransport } from '@adapters/surfaces/router';
import { SlackTransport } from '@adapters/surfaces/slack/index';
import { EmailTransport } from '@adapters/surfaces/email/index';
import { MockCrmAdapter } from '@adapters/crm/mock/index';
import { SalesforceAdapter } from '@adapters/crm/salesforce/index';
import type { CrmAdapter } from '@adapters/crm/contract';
import type { SurfaceTransport } from '@adapters/surfaces/types';
import { DeterministicLlmClient, HostedLlmClient, type LlmClient } from '@ai/llm';
import { LlmRecommendationGenerator } from '@ai/generator';
import type { Ports } from '@core/ports/index';
import type { RecommendationGenerator } from '@core/recommendations/pipeline';
import { deterministicIds, systemClock, type Clock, type IdGenerator, type Surface } from '@core/types';

/**
 * The composition root. The only file in the repo that knows which concrete adapter is in play.
 *
 * Everything below `/core` is wired here and nowhere else, which is why swapping the CRM is a
 * one-line change in this file rather than a search across the codebase.
 */
export interface AppContext {
  db: Db;
  ports: Ports;
  crm: CrmAdapter;
  llm: LlmClient;
  generator: RecommendationGenerator;
  clock: Clock;
  ids: IdGenerator;
  transports: Partial<Record<Surface, SurfaceTransport>>;
  baseUrl: string;
  linkSecret: string;
}

export interface RuntimeOptions {
  db?: Db;
  clock?: Clock;
  ids?: IdGenerator;
  crm?: CrmAdapter;
  llm?: LlmClient;
  /** plan.md §9 failure drill: run the whole thing with Slack switched off. */
  disabledSurfaces?: Surface[];
  transports?: Partial<Record<Surface, SurfaceTransport>>;
}

export async function createAppContext(options: RuntimeOptions = {}): Promise<AppContext> {
  const db = options.db ?? (await createDb());
  const clock = options.clock ?? systemClock;
  const ids = options.ids ?? deterministicIds(Date.now() % 1000);
  const baseUrl = process.env.RELAY_BASE_URL ?? 'http://localhost:3000';
  const linkSecret = process.env.ACTION_LINK_SECRET ?? 'dev-only-insecure-secret';

  const crm = options.crm ?? defaultCrm();
  const llm = options.llm ?? defaultLlm();

  const transports: Partial<Record<Surface, SurfaceTransport>> = options.transports ?? defaultTransports();

  const ports = createPorts(db);
  // The real delivery port replaces the store's bare recorder: it renders, mints links and sends.
  ports.delivery = createSurfaceRouter({
    db, transports, baseUrl, linkSecret, clock, ids,
    disabledSurfaces: options.disabledSurfaces,
  });

  return {
    db, ports, crm, llm,
    generator: new LlmRecommendationGenerator(llm),
    clock, ids, transports, baseUrl, linkSecret,
  };
}

function defaultCrm(): CrmAdapter {
  const clientId = process.env.SALESFORCE_CLIENT_ID;
  const username = process.env.SALESFORCE_USERNAME;
  const privateKeyPem = process.env.SALESFORCE_PRIVATE_KEY;
  if (clientId && username && privateKeyPem) {
    return new SalesforceAdapter({
      clientId, username, privateKeyPem,
      loginUrl: process.env.SALESFORCE_LOGIN_URL ?? 'https://login.salesforce.com',
    });
  }
  // No credentials configured: run against the reduced-capability adapter rather than pretend.
  return new MockCrmAdapter();
}

function defaultLlm(): LlmClient {
  const apiKey = process.env.LLM_API_KEY;
  const endpoint = process.env.LLM_ENDPOINT;
  const model = process.env.LLM_MODEL;
  if (apiKey && endpoint && model) {
    return new HostedLlmClient({ apiKey, endpoint, model, maxTokensPerCall: 600 });
  }
  return new DeterministicLlmClient();
}

function defaultTransports(): Partial<Record<Surface, SurfaceTransport>> {
  const transports: Partial<Record<Surface, SurfaceTransport>> = {};

  transports.slack = process.env.SLACK_BOT_TOKEN
    ? new SlackTransport({
        botToken: process.env.SLACK_BOT_TOKEN,
        signingSecret: process.env.SLACK_SIGNING_SECRET ?? '',
      })
    : new RecordingTransport('slack');

  transports.email = process.env.RESEND_API_KEY
    ? new EmailTransport({
        apiKey: process.env.RESEND_API_KEY,
        fromAddress: process.env.EMAIL_FROM ?? 'relay@example.com',
      })
    : new RecordingTransport('email');

  return transports;
}
