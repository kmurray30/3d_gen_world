/**
 * Token prices (design §4.3, cost counting): what a provider call costs, from the tokens it reports
 * (`stream_options: {include_usage: true}` on every stream, `usage` on every call).
 *
 * The rates are US dollars per million tokens. xAI's published list for the grok-4 fast models
 * (grok-4-1-fast-non-reasoning, grok-4-fast-non-reasoning) is $0.20 in and $0.50 out under 128k context; no
 * price list is in this repo, so treat these as an ESTIMATE and check console.x.ai when they matter. Cached
 * prompt tokens (cheaper at xAI) are counted at the full input rate. Embeddings (OpenAI text-embedding-3-small)
 * are $0.02 per million in. A model not listed costs nothing here (the mock), so a row says what was spent.
 */
export const MODEL_RATES: Readonly<Record<string, { inPerM: number; outPerM: number }>> = {
  'grok-4-1-fast-non-reasoning': { inPerM: 0.2, outPerM: 0.5 },
  'grok-4-1-fast-reasoning': { inPerM: 0.2, outPerM: 0.5 },
  'grok-4-fast-non-reasoning': { inPerM: 0.2, outPerM: 0.5 },
  'text-embedding-3-small': { inPerM: 0.02, outPerM: 0 },
};

/** What tokens cost on a model, in US dollars (0 for a model with no listed rate, such as the mock). */
export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const r = MODEL_RATES[model];
  if (!r) return 0;
  return (tokensIn * r.inPerM + tokensOut * r.outPerM) / 1e6;
}

/** Tokens one call used. */
export interface Usage {
  tokensIn: number;
  tokensOut: number;
}

/** About how many tokens a text is, for providers that report none (the mock): four characters a token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
