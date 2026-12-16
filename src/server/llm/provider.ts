import OpenAI from 'openai';
import type { CompactWorld } from '../../shared/schema';
import type { Step2 } from '../../shared/program/schema';
import { mockModel, mockScript } from './mock-scripts';

export interface LlmRequest {
  system: string;
  user: string;
  /** raw inputs for providers that do not use the prompt (mock) */
  command: string;
  context: CompactWorld;
  signal: AbortSignal;
}

export interface LlmProvider {
  readonly name: string;
  stream(req: LlmRequest): AsyncIterable<string>;
  /** One whole JSON answer for a generation job (§4.7), with what it used. */
  complete?(req: JobRequest): Promise<JobResult>;
}

/* ----- 1e: generation jobs (model jobs; §4.7) ----- */

export interface JobRequest {
  /** What the job writes ('model'), and for what (the word): the mock answers from these. */
  kind: string;
  key: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxTokens: number;
  temperature: number;
  signal: AbortSignal;
}
export interface JobResult {
  text: string;
  /** Tokens the call used (the mock estimates them from the text). */
  usage: { in: number; out: number };
  /** US dollars, from the model's price per token (0 for the mock). */
  costUsd: number;
}

/** xAI's price for grok-4-1-fast, US dollars per million tokens (input, output); unknown models are costed the same. */
export const PRICE_PER_MTOK: Record<string, [number, number]> = { 'grok-4-1-fast-non-reasoning': [0.2, 0.5], 'grok-4-1-fast-reasoning': [0.2, 0.5] };
export function costUsd(model: string, tin: number, tout: number): number {
  const [pi, po] = PRICE_PER_MTOK[model] ?? [0.2, 0.5];
  return (tin * pi + tout * po) / 1e6;
}
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/** Plays canned scripts chunk by chunk so the whole streaming path is exercised without an API key. */
export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  constructor(private readonly delayMs = 12) {}
  async *stream(req: LlmRequest): AsyncIterable<string> {
    const steps: Step2[] = mockScript(req.command, req.context);
    const text = JSON.stringify({ steps }, null, 1);
    for (let i = 0; i < text.length; i += 24) {
      if (req.signal.aborted) return;
      yield text.slice(i, i + 24);
      if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    }
  }
  /** A model job's answer from the canned models (an unknown word gets none: the job fails, the card stays). */
  async complete(req: JobRequest): Promise<JobResult> {
    const body = req.kind === 'model' ? mockModel(req.key) : null;
    const text = JSON.stringify(body ?? { error: `the mock has no ${req.kind} for "${req.key}"` });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    return { text, usage: { in: estimateTokens(req.messages.map((m) => m.content).join('\n')), out: estimateTokens(text) }, costUsd: 0 };
  }
}

/** Any OpenAI-compatible chat completions endpoint (xAI Grok by default). */
export class OpenAICompatProvider implements LlmProvider {
  readonly name: string;
  private readonly client: OpenAI;
  constructor(
    private readonly model: string,
    apiKey: string,
    baseURL: string,
    private readonly temperature = 0.4,
  ) {
    this.client = new OpenAI({ apiKey, baseURL });
    this.name = model;
  }
  async *stream(req: LlmRequest): AsyncIterable<string> {
    const completion = await this.client.chat.completions.create(
      {
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        temperature: this.temperature,
        max_tokens: 2000,
        stream: true,
        response_format: { type: 'json_object' },
      },
      { signal: req.signal },
    );
    for await (const chunk of completion) {
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) yield delta;
    }
  }
  /** A job's call: not streamed, JSON only, usage read back (§4.7: 4,000 tokens for model jobs, temperature 0.2). */
  async complete(req: JobRequest): Promise<JobResult> {
    const r = await this.client.chat.completions.create(
      { model: this.model, messages: req.messages, temperature: req.temperature, max_tokens: req.maxTokens, response_format: { type: 'json_object' } },
      { signal: req.signal },
    );
    const text = r.choices?.[0]?.message?.content ?? '';
    const tin = r.usage?.prompt_tokens ?? 0;
    const tout = r.usage?.completion_tokens ?? 0;
    return { text, usage: { in: tin, out: tout }, costUsd: costUsd(this.model, tin, tout) };
  }
}
