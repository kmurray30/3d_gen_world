/**
 * Phrase embeddings for rung 2 of the ladder (design §4.1, §4.7, decision 5 option (a)): OpenAI's
 * `text-embedding-3-small` truncated to 256 dimensions, through the OpenAI SDK pointed at api.openai.com, when
 * OPENAI_API_KEY is set. With no key there is no embedder and the rung is skipped; it is never replaced by lexical
 * matching. A failed call throws, and the ladder skips the rung for that request.
 */
import OpenAI from 'openai';
import type { Usage } from '../llm/usage';

export const EMBED_MODEL = 'text-embedding-3-small';
export const EMBED_DIMS = 256;

export interface Embedder {
  readonly name: string;
  /** Unit vectors, one per text, with the tokens the call used. */
  embed(texts: string[]): Promise<{ vecs: Float32Array[]; usage: Usage }>;
}

/** Scale a vector to unit length (cosine is then a dot product). */
export function unit(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const k = n > 0 ? 1 / Math.sqrt(n) : 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * k;
  return out;
}

/** Cosine similarity of two unit vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  let d = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) d += a[i] * b[i];
  return d;
}

export class OpenAIEmbedder implements Embedder {
  readonly name = EMBED_MODEL;
  private readonly client: OpenAI;
  constructor(apiKey: string, private readonly timeoutMs = 3000) {
    this.client = new OpenAI({ apiKey, baseURL: 'https://api.openai.com/v1' });
  }
  async embed(texts: string[]): Promise<{ vecs: Float32Array[]; usage: Usage }> {
    const res = await this.client.embeddings.create({ model: EMBED_MODEL, input: texts, dimensions: EMBED_DIMS }, { signal: AbortSignal.timeout(this.timeoutMs) });
    const vecs = res.data.sort((a, b) => a.index - b.index).map((d) => unit(d.embedding));
    return { vecs, usage: { tokensIn: res.usage?.prompt_tokens ?? 0, tokensOut: 0 } };
  }
}

/** The hosted embedder when OPENAI_API_KEY is set, else null (rung 2 is skipped). */
export function makeEmbedder(apiKey: string | undefined): Embedder | null {
  return apiKey ? new OpenAIEmbedder(apiKey) : null;
}
