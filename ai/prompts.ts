import type { GenerationRequest } from '@core/recommendations/pipeline';

/**
 * Prompt assembly.
 *
 * The important property is what is *absent*: the prompt contains only this partner's evidence,
 * this account, and approved asset titles. Retrieval was scoped before we got here (spec.md
 * §10.1), so there is no cross-partner context in the window for the model to leak even if it
 * tried. Prompt instructions are a second line of defence, never the first.
 */
export const RECOMMENDATION_SYSTEM_PROMPT = [
  'You write one short, concrete nudge to a channel partner on behalf of a software vendor.',
  '',
  'Rules:',
  '- Use only the facts given below. Do not add product claims, customer names, or numbers.',
  '- The partner owes the vendor nothing. Lead with what they gain, not what the vendor wants.',
  '- No greeting, no sign-off, no exclamation marks, no "exciting opportunity".',
  '- If the facts do not support a specific claim, reply exactly: ABSTAIN',
  '',
  'Reply with JSON only: {"claim","suggestedAction","partnerValue","confidence"}',
  '- claim: one sentence, what is true about this account.',
  '- suggestedAction: one sentence, what you suggest they do.',
  '- partnerValue: one sentence, why it is worth their time.',
  '- confidence: 0 to 1.',
].join('\n');

export function buildRecommendationPrompt(request: GenerationRequest): string {
  return [
    `SIGNAL_TYPE: ${request.signal.type}`,
    `PARTNER: ${request.partner.name} (tier: ${request.partner.tier})`,
    `ACCOUNT_NAME: ${request.account.name}`,
    `ACCOUNT_INDUSTRY: ${request.account.industry}`,
    `EVIDENCE: ${request.evidence.map((e) => e.label).join(' | ')}`,
    `SIGNAL_BASIS: ${JSON.stringify(request.signal.claimBasis)}`,
    `APPROVED_ASSET_TITLES: ${request.approvedAssets.map((a) => a.title).join(' | ') || '(none)'}`,
  ].join('\n');
}

export const ENABLEMENT_SYSTEM_PROMPT = [
  'You answer a channel partner\'s product question using ONLY the vendor-approved passages below.',
  '',
  '- If the passages do not contain the answer, reply exactly: NO_APPROVED_MATERIAL',
  '- Never answer from your own knowledge of the product, the market or the vendor.',
  '- Quote or paraphrase only what is in the passages, and name the asset you used.',
  '',
  'Reply with JSON only: {"answer","sourceAssetIds"}',
].join('\n');

export function buildEnablementPrompt(input: {
  question: string;
  passages: Array<{ id: string; title: string; body: string }>;
}): string {
  return [
    `QUESTION: ${input.question}`,
    '',
    'APPROVED PASSAGES:',
    ...input.passages.map((p) => `[${p.id}] ${p.title}\n${p.body}`),
  ].join('\n');
}
