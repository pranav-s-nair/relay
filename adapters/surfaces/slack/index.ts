import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RenderedMessage, SurfaceTransport } from '../types';

/**
 * Slack, in HTTP mode. Socket Mode needs a persistent connection, which this platform does not
 * have (plan.md §1/§2), so every interaction arrives as an HTTP request we must answer in 3s.
 */
export interface SlackConfig {
  botToken: string;
  signingSecret: string;
  apiBase?: string;
}

export class SlackTransport implements SurfaceTransport {
  readonly surface = 'slack' as const;

  constructor(
    private readonly config: SlackConfig,
    private readonly http: typeof fetch = fetch,
  ) {}

  async send(
    rendered: RenderedMessage,
    target: { partnerUserId: string; address: string },
  ): Promise<{ ok: boolean; ref?: string }> {
    const response = await this.http(`${this.config.apiBase ?? 'https://slack.com/api'}/chat.postMessage`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.config.botToken}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ channel: target.address, ...rendered.payload }),
    });
    const body = (await response.json()) as { ok: boolean; ts?: string; error?: string };
    if (!body.ok) throw new Error(`Slack postMessage failed: ${body.error}`);
    return { ok: true, ref: body.ts };
  }
}

/**
 * Slack signs every request. Verifying it is the only thing standing between a public HTTPS
 * endpoint and anyone who finds the URL.
 */
export function verifySlackSignature(input: {
  signingSecret: string;
  signature: string;
  timestamp: string;
  rawBody: string;
  now: Date;
}): boolean {
  const age = Math.abs(input.now.getTime() / 1000 - Number(input.timestamp));
  if (!Number.isFinite(age) || age > 60 * 5) return false;

  const base = `v0:${input.timestamp}:${input.rawBody}`;
  const expected = `v0=${createHmac('sha256', input.signingSecret).update(base).digest('hex')}`;
  const a = Buffer.from(input.signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The 3-second rule (plan.md §1).
 *
 * Acknowledge first, do the work after. No AI call, no CRM write and no database transaction of
 * consequence happens inside a Slack request handler — it is enqueued and the message is updated
 * asynchronously. This helper exists so that pattern is the easy thing to do.
 */
export interface AckResult<T> {
  ack: { status: number; body: unknown };
  work: () => Promise<T>;
}

export function ackThenWork<T>(
  immediate: unknown,
  work: () => Promise<T>,
): AckResult<T> {
  return { ack: { status: 200, body: immediate ?? '' }, work };
}

/** A Block Kit modal for the registration confirm step (spec.md §5, J1 step 5). */
export function registrationModal(input: {
  registrationId: string;
  accountName: string;
  dealValue: number;
  expectedCloseDate: string;
}): Record<string, unknown> {
  return {
    type: 'modal',
    callback_id: 'confirm_registration',
    private_metadata: input.registrationId,
    title: { type: 'plain_text', text: 'Register this deal' },
    submit: { type: 'plain_text', text: 'Submit' },
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${input.accountName}*\nWe have pre-filled this from the vendor's own records. Change anything that is wrong.` },
      },
      {
        type: 'input', block_id: 'deal_value',
        label: { type: 'plain_text', text: 'Expected deal value' },
        element: { type: 'plain_text_input', action_id: 'value', initial_value: String(input.dealValue) },
      },
      {
        type: 'input', block_id: 'close_date',
        label: { type: 'plain_text', text: 'Expected close date' },
        element: { type: 'datepicker', action_id: 'value', initial_date: input.expectedCloseDate },
      },
    ],
  };
}
