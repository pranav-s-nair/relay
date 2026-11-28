import type { ContentPort, EnablementAsset } from '@core/ports/index';
import type { Clock, IdGenerator, Surface, TenantId } from '@core/types';
import type { LlmClient } from './llm';
import { buildEnablementPrompt, ENABLEMENT_SYSTEM_PROMPT } from './prompts';

/**
 * spec.md §6 J6 — enablement answered in place.
 *
 * "No answer is produced from outside the approved corpus. An unanswerable question produces an
 * explicit 'I don't have approved material on this' plus a logged content gap — never a plausible
 * guess."
 *
 * Two gates, both ours: retrieval returns nothing relevant → we never call the model at all; the
 * model answers but cites an asset it was not given → we discard the answer and log the gap.
 */
export type EnablementResult =
  | { kind: 'answer'; answer: string; sources: Array<{ id: string; title: string }> }
  | { kind: 'gap'; message: string };

export const NO_MATERIAL_MESSAGE =
  'I do not have approved material on that. I have logged it with the vendor’s channel team '
  + 'and you will get an answer from a person rather than a guess from me.';

export async function answerFromApprovedContent(
  input: { tenantId: TenantId; partnerId: string; question: string; surface: Surface },
  deps: { content: ContentPort; llm: LlmClient; clock: Clock; ids: IdGenerator },
): Promise<EnablementResult> {
  const assets = await deps.content.listApproved(input.tenantId);
  const passages = retrieve(input.question, assets);

  if (passages.length === 0) {
    await logGap(input, deps);
    return { kind: 'gap', message: NO_MATERIAL_MESSAGE };
  }

  let raw: string;
  try {
    raw = await deps.llm.complete({
      system: ENABLEMENT_SYSTEM_PROMPT,
      user: buildEnablementPrompt({
        question: input.question,
        passages: passages.map((p) => ({ id: p.id, title: p.title, body: p.body })),
      }),
      maxTokens: 400,
      temperature: 0,
    });
  } catch {
    // §9.5: the model being down is not an excuse to answer from memory.
    await logGap(input, deps);
    return { kind: 'gap', message: NO_MATERIAL_MESSAGE };
  }

  if (raw.trim().toUpperCase().includes('NO_APPROVED_MATERIAL')) {
    await logGap(input, deps);
    return { kind: 'gap', message: NO_MATERIAL_MESSAGE };
  }

  let parsed: { answer?: string; sourceAssetIds?: string[] };
  try {
    parsed = JSON.parse(extractJson(raw)) as { answer?: string; sourceAssetIds?: string[] };
  } catch {
    await logGap(input, deps);
    return { kind: 'gap', message: NO_MATERIAL_MESSAGE };
  }

  const allowed = new Set(passages.map((p) => p.id));
  const cited = (parsed.sourceAssetIds ?? []).filter((id) => allowed.has(id));

  // An answer with no citation to a passage we supplied is, by definition, from somewhere else.
  if (!parsed.answer || cited.length === 0) {
    await logGap(input, deps);
    return { kind: 'gap', message: NO_MATERIAL_MESSAGE };
  }

  return {
    kind: 'answer',
    answer: parsed.answer.trim(),
    sources: cited.map((id) => {
      const asset = passages.find((p) => p.id === id)!;
      return { id: asset.id, title: asset.title };
    }),
  };
}

/** Keyword retrieval over the approved corpus. Small corpus, no embedding service, no index to leak. */
export function retrieve(question: string, assets: EnablementAsset[], limit = 4): EnablementAsset[] {
  const terms = tokenise(question);
  if (terms.length === 0) return [];

  const scored = assets
    .filter((a) => a.approved)
    .map((asset) => {
      const haystack = tokenise(`${asset.title} ${asset.topics.join(' ')} ${asset.body}`);
      const set = new Set(haystack);
      const overlap = terms.filter((t) => set.has(t)).length;
      const topicHit = asset.topics.some((t) => terms.includes(t.toLowerCase())) ? 2 : 0;
      return { asset, overlap, score: overlap + topicHit };
    })
    /**
     * Two independent content words, minimum, before a passage is considered relevant.
     *
     * A single shared word is not relevance: "who else is working this account?" overlaps
     * "Working with the vendor channel team" on two incidental words and would otherwise be
     * answered from it. J6's promise is that an unanswerable question produces a logged gap
     * rather than a plausible passage, so the bar for "we have material" has to be real.
     */
    .filter((r) => r.overlap >= 2 && r.score >= 3)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((r) => r.asset);
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'do', 'does', 'did', 'what', 'how', 'why', 'when', 'can', 'we',
  'you', 'your', 'our', 'for', 'to', 'of', 'in', 'on', 'with', 'and', 'or', 'it', 'this', 'that',
  'have', 'has', 'i', 'me', 'my', 'be', 'if', 'about', 'there', 'any',
]);

function tokenise(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g)?.filter((t) => t.length > 2 && !STOP_WORDS.has(t)) ?? [];
}

async function logGap(
  input: { tenantId: TenantId; partnerId: string; question: string; surface: Surface },
  deps: { content: ContentPort; clock: Clock; ids: IdGenerator },
): Promise<void> {
  await deps.content.logGap({
    id: deps.ids.next('gap'),
    tenantId: input.tenantId,
    partnerId: input.partnerId,
    question: input.question,
    surface: input.surface,
    askedAt: deps.clock.now(),
  });
}

function extractJson(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) return fenced[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  return start >= 0 && end > start ? raw.slice(start, end + 1) : raw;
}
