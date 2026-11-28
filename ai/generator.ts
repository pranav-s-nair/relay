import { Abstention } from '@core/recommendations/contract';
import type { GeneratedCopy, GenerationRequest, RecommendationGenerator } from '@core/recommendations/pipeline';
import { assertGrounded } from '@core/recommendations/contract';
import type { LlmClient } from './llm';
import { buildRecommendationPrompt, RECOMMENDATION_SYSTEM_PROMPT } from './prompts';

/**
 * The generator. Calls the model, then checks the model.
 *
 * Three ways out of this function and only one of them delivers: valid grounded copy, an explicit
 * ABSTAIN from the model, or an abstention we impose because the output failed a check we own.
 */
export class LlmRecommendationGenerator implements RecommendationGenerator {
  constructor(private readonly llm: LlmClient) {}

  async generate(request: GenerationRequest): Promise<GeneratedCopy | Abstention> {
    const raw = await this.llm.complete({
      system: RECOMMENDATION_SYSTEM_PROMPT,
      user: buildRecommendationPrompt(request),
      maxTokens: 400,
      temperature: 0.2,
    });

    if (raw.trim().toUpperCase().startsWith('ABSTAIN')) {
      return new Abstention('claim_not_grounded', 'model abstained');
    }

    let parsed: Partial<GeneratedCopy>;
    try {
      parsed = JSON.parse(extractJson(raw)) as Partial<GeneratedCopy>;
    } catch {
      return new Abstention('claim_not_grounded', 'model output was not valid JSON');
    }

    if (!parsed.claim || !parsed.suggestedAction || !parsed.partnerValue) {
      return new Abstention('claim_not_grounded', 'model output missing a required field');
    }

    // §9.3: every entity named in partner-facing text must have been in scope. The scope is the
    // account, the partner, the evidence labels and the approved asset titles — nothing else.
    const scope = {
      allowedEntityNames: [
        request.account.name, request.partner.name, request.partnerUser.name,
        ...request.evidence.map((e) => e.label),
        ...splitWords(request.account.name),
        request.account.industry,
      ],
      allowedAssetTitles: request.approvedAssets.map((a) => a.title),
    };

    for (const field of [parsed.claim, parsed.suggestedAction, parsed.partnerValue]) {
      const grounded = assertGrounded(field, scope);
      if (!grounded.grounded) {
        return new Abstention('claim_not_grounded', `ungrounded reference: ${grounded.offending}`);
      }
    }

    return {
      claim: parsed.claim.trim(),
      suggestedAction: parsed.suggestedAction.trim(),
      partnerValue: parsed.partnerValue.trim(),
      confidence: clamp(parsed.confidence ?? 0.5),
      generatedBy: this.llm.id,
    };
  }
}

function extractJson(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) return fenced[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  return start >= 0 && end > start ? raw.slice(start, end + 1) : raw;
}

function clamp(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0.5));
}

function splitWords(name: string): string[] {
  return name.split(/[\s,.\-]+/).filter((w) => w.length > 2);
}
