import { createSign } from 'node:crypto';

/**
 * JWT bearer flow — server-to-server, no interactive login during a demo (plan.md §2).
 *
 * The connected app's certificate signs a short-lived assertion; Salesforce returns an access
 * token. There is no refresh token and no browser step, which is exactly what a 7-minute demo
 * and a cron-triggered serverless function both need.
 */
export interface SalesforceAuthConfig {
  clientId: string;
  username: string;
  privateKeyPem: string;
  loginUrl: string;
}

export interface SalesforceSession {
  accessToken: string;
  instanceUrl: string;
  expiresAt: Date;
}

const TOKEN_TTL_MS = 25 * 60 * 1000;

export class SalesforceAuth {
  private session: SalesforceSession | null = null;

  constructor(
    private readonly config: SalesforceAuthConfig,
    private readonly http: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getSession(): Promise<SalesforceSession> {
    if (this.session && this.session.expiresAt > new Date(this.now().getTime() + 60_000)) {
      return this.session;
    }
    const assertion = this.buildAssertion();
    const response = await this.http(`${this.config.loginUrl}/services/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });

    if (!response.ok) {
      throw new Error(`Salesforce JWT auth failed (${response.status}): ${await response.text()}`);
    }
    const body = (await response.json()) as { access_token: string; instance_url: string };
    this.session = {
      accessToken: body.access_token,
      instanceUrl: body.instance_url,
      expiresAt: new Date(this.now().getTime() + TOKEN_TTL_MS),
    };
    return this.session;
  }

  /** Forces the next call to re-auth. The demo-day runbook calls this at T-30m. */
  invalidate(): void {
    this.session = null;
  }

  private buildAssertion(): string {
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({
      iss: this.config.clientId,
      sub: this.config.username,
      aud: this.config.loginUrl,
      exp: Math.floor(this.now().getTime() / 1000) + 180,
    }));
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const signature = signer.sign(this.config.privateKeyPem).toString('base64url');
    return `${header}.${claims}.${signature}`;
  }
}

function b64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}
