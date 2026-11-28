import type { EvidenceRef } from '@core/types';
import type { PartnerAction, PartnerMessage, RenderedMessage } from './types';

/**
 * One message, two renderings. The action set is computed once, here, and both renderers consume
 * it — which is what makes "capability does not differ" structurally true rather than a thing we
 * remembered to check.
 */
export function renderSlack(message: PartnerMessage): RenderedMessage {
  const blocks: Array<Record<string, unknown>> = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${message.headline}*` } },
  ];

  for (const paragraph of message.body) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: paragraph } });
  }

  if (message.evidence.length > 0) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `*Why you're seeing this:* ${evidenceLine(message.evidence)}` }],
    });
  }

  const buttons = message.actions.filter((a) => a.id !== 'view_evidence');
  if (buttons.length > 0) {
    blocks.push({
      type: 'actions',
      elements: buttons.map((action) => ({
        type: 'button',
        text: { type: 'plain_text', text: action.label },
        action_id: action.id,
        value: action.value ?? action.id,
        ...(action.style === 'primary' ? { style: 'primary' } : {}),
        ...(action.style === 'danger' ? { style: 'danger' } : {}),
      })),
    });
  }

  if (message.footer) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: message.footer }] });
  }

  return {
    surface: 'slack',
    payload: { blocks, text: message.headline },
    actionIds: message.actions.map((a) => a.id),
    plainText: plain(message),
  };
}

export function renderEmail(message: PartnerMessage): RenderedMessage {
  const paragraphs = message.body.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');
  const evidence = message.evidence.length
    ? `<p class="evidence"><strong>Why you're seeing this:</strong> ${escapeHtml(evidenceLine(message.evidence))}</p>`
    : '';

  // Where email cannot match a multi-step modal it degrades to a single signed link to a
  // stateless action page — never to a portal login (spec.md §5).
  const buttons = message.actions
    .map((a) => `<a class="btn" href="${a.href ?? '#'}">${escapeHtml(a.label)}</a>`)
    .join(' ');

  const html = `<!doctype html><html><body>
<h2>${escapeHtml(message.headline)}</h2>
${paragraphs}
${evidence}
<p class="actions">${buttons}</p>
${message.footer ? `<p class="footer">${escapeHtml(message.footer)}</p>` : ''}
</body></html>`;

  return {
    surface: 'email',
    payload: { subject: message.headline, html, text: plain(message) },
    actionIds: message.actions.map((a) => a.id),
    plainText: plain(message),
  };
}

export function evidenceLine(evidence: Array<EvidenceRef & { label: string }>): string {
  return evidence.map((e) => e.label).join('; ');
}

function plain(message: PartnerMessage): string {
  return [
    message.headline,
    ...message.body,
    message.evidence.length ? `Why you're seeing this: ${evidenceLine(message.evidence)}` : '',
    message.actions.map((a) => `[${a.label}]${a.href ? ` ${a.href}` : ''}`).join(' '),
    message.footer ?? '',
  ].filter(Boolean).join('\n\n');
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The canonical action set for a delivered recommendation. Both surfaces get exactly this. */
export function recommendationActions(
  linkFor: (action: string) => string | undefined,
): PartnerAction[] {
  const mk = (id: PartnerAction['id'], label: string, style?: PartnerAction['style']): PartnerAction => {
    const href = linkFor(id);
    return href ? { id, label, href, style } : { id, label, value: id, style };
  };
  return [
    mk('interested', 'Interested', 'primary'),
    mk('not_now', 'Not now'),
    mk('not_my_account', 'Not my account'),
    mk('view_evidence', 'See the records behind this'),
    mk('opt_out', 'Stop sending these', 'danger'),
  ];
}
