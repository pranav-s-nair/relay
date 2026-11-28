/**
 * The entire surface area the model gets.
 *
 * plan.md §2, non-negotiable: "the LLM sits behind our own interface, and the grounding, evidence
 * and abstention rules (§9) are enforced in our code before and after the call." One interface,
 * two implementations, and the provider is a config line.
 */
export interface LlmClient {
  id: string;
  complete(request: {
    system: string;
    user: string;
    maxTokens?: number;
    temperature?: number;
  }): Promise<string>;
}

export interface HostedLlmConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  /** A build-time spend guard. An unbounded demo budget is how a capstone ends up costing £400. */
  maxTokensPerCall?: number;
}

/** OpenAI-compatible chat completions. Most hosted providers speak this, including via a gateway. */
export class HostedLlmClient implements LlmClient {
  readonly id: string;

  constructor(
    private readonly config: HostedLlmConfig,
    private readonly http: typeof fetch = fetch,
  ) {
    this.id = `hosted:${config.model}`;
  }

  async complete(request: { system: string; user: string; maxTokens?: number; temperature?: number }): Promise<string> {
    const response = await this.http(this.config.endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.config.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        max_tokens: Math.min(request.maxTokens ?? 500, this.config.maxTokensPerCall ?? 800),
        temperature: request.temperature ?? 0.2,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      }),
    });
    if (!response.ok) {
      // Thrown, not swallowed. The pipeline turns this into an abstention (§9.5), which is a
      // correct outcome — but it must be a visible one, not a silently empty recommendation.
      throw new Error(`LLM call failed (${response.status}): ${await response.text()}`);
    }
    const body = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    return body.choices[0]?.message?.content ?? '';
  }
}

/**
 * The offline implementation. Same interface, deterministic output, no network.
 *
 * This is not a pretend model. It exists so the acceptance tests assert the *contract* — evidence
 * binding, grounding, abstention — without a network call deciding whether CI is green, and so
 * `npm run demo` works on conference wifi (plan.md §9, local replay mode).
 */
export class DeterministicLlmClient implements LlmClient {
  readonly id = 'deterministic:template-v1';

  async complete(request: { system: string; user: string }): Promise<string> {
    if (request.user.includes('APPROVED PASSAGES:')) return this.answerFromPassages(request.user);

    const facts = parseFacts(request.user);
    const account = facts.account ?? 'this account';
    const evidence = facts.evidence ?? '';

    switch (facts.signalType) {
      case 'S1':
        return json({
          claim: `${account} is in play, and you already have the relationship.`,
          suggestedAction: `Register ${account} before someone else does, and we will pre-fill it from the vendor's own records.`,
          partnerValue: `You keep the account you already own, with deal protection and margin attached to it instead of nothing.`,
          confidence: 0.82,
        });
      case 'S2':
        return json({
          claim: `${account} renews soon and has room to grow.`,
          suggestedAction: `Take the renewal conversation now and attach the expansion to it.`,
          partnerValue: `A renewal you are already close to is the cheapest expansion you will see this quarter.`,
          confidence: 0.78,
        });
      case 'S4':
        return json({
          claim: `Your registration on ${account} has not moved in three weeks.`,
          suggestedAction: `Tell us whether it is still live, and we will either chase it or close it out.`,
          partnerValue: `A stalled registration still occupies your protection window. Clearing it frees the account.`,
          confidence: 0.9,
        });
      default:
        return json({
          claim: `There is something worth your attention on ${account}.`,
          suggestedAction: 'Take a look and tell us whether it is worth pursuing.',
          partnerValue: `It came out of records you already have access to${evidence ? `: ${evidence}` : ''}.`,
          confidence: 0.6,
        });
    }
  }

  /**
   * J6's offline path. It answers *only* from the passages it was handed and cites the one it
   * used — which is the behaviour the enablement guardrail checks for. A template that answered
   * from nowhere would make the J6 test pass for the wrong reason.
   */
  private answerFromPassages(user: string): string {
    const question = user.match(/QUESTION:\s*(.+)/)?.[1]?.trim() ?? '';
    const blocks = [...user.matchAll(/\[(asset_\d+)\]\s*(.+)\n([\s\S]*?)(?=\n\[asset_|$)/g)];
    const first = blocks[0];
    if (!first) return 'NO_APPROVED_MATERIAL';

    const [, id, , body] = first;
    const sentences = (body ?? '').trim().split(/(?<=\.)\s+/).slice(0, 2).join(' ');
    if (!sentences) return 'NO_APPROVED_MATERIAL';

    return json({
      answer: sentences,
      sourceAssetIds: [id],
      question,
    });
  }
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function parseFacts(user: string): { signalType?: string; account?: string; evidence?: string } {
  return {
    signalType: user.match(/SIGNAL_TYPE:\s*(\S+)/)?.[1],
    account: user.match(/ACCOUNT_NAME:\s*(.+)/)?.[1]?.trim(),
    evidence: user.match(/EVIDENCE:\s*(.+)/)?.[1]?.trim(),
  };
}
