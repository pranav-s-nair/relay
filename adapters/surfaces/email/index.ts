import type { RenderedMessage, SurfaceTransport } from '../types';

export interface EmailConfig {
  apiKey: string;
  fromAddress: string;
  apiBase?: string;
}

/** Transactional email out. One HTTP call, no SDK, so it swaps for another provider in an hour. */
export class EmailTransport implements SurfaceTransport {
  readonly surface = 'email' as const;

  constructor(
    private readonly config: EmailConfig,
    private readonly http: typeof fetch = fetch,
  ) {}

  async send(
    rendered: RenderedMessage,
    target: { partnerUserId: string; address: string },
  ): Promise<{ ok: boolean; ref?: string }> {
    const payload = rendered.payload as { subject: string; html: string; text: string };
    const response = await this.http(`${this.config.apiBase ?? 'https://api.resend.com'}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.config.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: this.config.fromAddress,
        to: target.address,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
    });
    if (!response.ok) throw new Error(`Email send failed (${response.status}): ${await response.text()}`);
    const body = (await response.json()) as { id?: string };
    return { ok: true, ref: body.id };
  }
}
