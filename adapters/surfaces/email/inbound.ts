import type { PartnerResponse } from '@core/types';

/**
 * spec.md §6 J2 — reply-to-act.
 *
 * The acceptance names the hard case directly: "yes, but it's actually the Mumbai entity" must be
 * *routed to the AI contract rather than dropped*. So this parser has three outcomes, not two —
 * matched, matched-with-amendment, and unparsed — and the amendment path carries the free text on
 * to the AI layer rather than discarding it in favour of the clean intent.
 */
export type InboundIntent =
  | { kind: 'response'; response: PartnerResponse }
  | { kind: 'response_with_amendment'; response: PartnerResponse; amendment: string }
  | { kind: 'opt_out' }
  | { kind: 'question'; text: string }
  | { kind: 'unparsed'; text: string };

const AFFIRMATIVE = /\b(yes|yep|yeah|sure|interested|go ahead|please do|sounds good|ok|okay)\b/i;
const DEFER = /\b(not now|later|next quarter|maybe later|hold off|not right now)\b/i;
const DISOWN = /\b(not (my|our) (account|customer|client)|not mine|wrong account|don'?t know (them|this))\b/i;
const OPT_OUT = /\b(stop|unsubscribe|opt ?out|remove me|no more)\b/i;
const QUESTION = /\?\s*$/m;

export function parseInboundReply(rawBody: string): InboundIntent {
  const text = stripQuotedReply(rawBody).trim();
  if (!text) return { kind: 'unparsed', text: '' };

  if (OPT_OUT.test(text) && text.length < 80) return { kind: 'opt_out' };

  // Order matters: disowning and deferring are more specific than a bare yes, and a reply can
  // contain both ("yes but not my account" means the second thing).
  const response: PartnerResponse | null = DISOWN.test(text) ? 'not_my_account'
    : DEFER.test(text) ? 'not_now'
    : AFFIRMATIVE.test(text) ? 'interested'
    : null;

  if (response) {
    const amendment = extractAmendment(text);
    return amendment
      ? { kind: 'response_with_amendment', response, amendment }
      : { kind: 'response' , response };
  }

  if (QUESTION.test(text)) return { kind: 'question', text };
  return { kind: 'unparsed', text };
}

/**
 * Anything after a contrastive conjunction is the partner correcting us. It is the most valuable
 * sentence in the reply and the easiest one to throw away.
 */
function extractAmendment(text: string): string | null {
  const match = text.match(/\b(?:but|though|however|although|except)\b(.+)/is);
  if (!match || !match[1]) return null;
  const amendment = match[1].trim().replace(/^[,\s]+/, '');
  return amendment.length > 3 ? amendment : null;
}

/** Strip the quoted original so "Interested" in our own message is not read as the partner's reply. */
export function stripQuotedReply(body: string): string {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .+ wrote:\s*$/.test(line)) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    out.push(line);
  }
  return out.join('\n');
}
