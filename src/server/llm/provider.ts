import OpenAI from 'openai';
import type { CompactWorld } from '../../shared/schema';
import type { Step2 } from '../../shared/program/schema';
import { mockJob, mockJudge, mockModel, mockScript, mockTalk } from './mock-scripts';
import { estimateTokens, type Usage } from './usage';

export interface LlmRequest {
  system: string;
  user: string;
  /** raw inputs for providers that do not use the prompt (mock) */
  command: string;
  context: CompactWorld;
  signal: AbortSignal;
  /** Called once with the tokens the stream used, when the provider reports them (§4.3). */
  onUsage?: (u: Usage) => void;
}

/** One (actor, verb, target) triple the pairing harness asks the judge about (gen/pairing.ts): what was asked and
 *  a short trace of what happened when it played. */
export interface JudgeItem {
  id: number;
  actor: string;
  verb: string;
  target: string;
  /** The pairing as a plain sentence ("the horse runs over to the man"), so the judge reads the verb as meant. */
  what?: string;
  trace: string[];
}

/** What a generation job is, for providers that do not read the prompt (the mock): a program for a verb, a model
 *  for a word, or a batch of pairings to judge. `attempt` is 1 for the first answer, 2 for the repair turn. `regen`
 *  is the hash of a program or model the votes retired that this answer must not repeat (1f). */
export type JobMeta =
  | { job: 'program'; verb: string; phrase: string; attempt: number; regen?: string }
  | { job: 'model'; word: string; attempt: number; regen?: string }
  | { job: 'judge'; items: JudgeItem[]; attempt: number }
  /** A talk turn (routes/talk.ts): three lines to say to a character, or its answer to `line`. `near` is what is
   *  around it, for a mock answer that fetches or picks up. */
  | { job: 'talk'; mode: 'suggest' | 'say'; target: string; word: string; kind: string; line?: string; near: Array<{ id: string; word: string }>; turn: number; mood?: string };

/** One job call (§4.7): a JSON object written in one go, not streamed. */
export interface JobRequest {
  system: string;
  /** The conversation so far: the job's user message, then for a repair turn the answer and the report. */
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens: number;
  temperature: number;
  signal: AbortSignal;
  meta: JobMeta;
}

export interface JobResult {
  text: string;
  usage: Usage;
}

export interface LlmProvider {
  readonly name: string;
  stream(req: LlmRequest): AsyncIterable<string>;
  /** A job call (program and model jobs, §4.7); a provider without it writes no programs or models. */
  complete?(req: JobRequest): Promise<JobResult>;
}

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
    // the mock reports what a real model would have used, about, so cost rows are written on the mock too
    req.onUsage?.({ tokensIn: estimateTokens(req.system + req.user), tokensOut: estimateTokens(text) });
  }
  /** A job's answer: the canned programs, or the canned models (an unknown word gets none: the job fails, and the
   *  word keeps its card), or the canned judge's verdicts. */
  async complete(req: JobRequest): Promise<JobResult> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const m = req.meta;
    const text = JSON.stringify(
      m.job === 'model' ? (mockModel(m.word, m.regen) ?? { error: `the mock has no model for "${m.word}"` }) : m.job === 'judge' ? mockJudge(m.items) : m.job === 'talk' ? mockTalk(m) : mockJob(m, req.messages),
    );
    return { text, usage: { tokensIn: estimateTokens(req.system + req.messages.map((x) => x.content).join('')), tokensOut: estimateTokens(text) } };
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
        // the last chunk carries the tokens used (§4.3)
        stream_options: { include_usage: true },
        response_format: { type: 'json_object' },
      },
      { signal: req.signal },
    );
    for await (const chunk of completion) {
      if (chunk.usage) req.onUsage?.({ tokensIn: chunk.usage.prompt_tokens ?? 0, tokensOut: chunk.usage.completion_tokens ?? 0 });
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) yield delta;
    }
  }
  /** A job's call: not streamed, JSON only, usage read back (§4.7). */
  async complete(req: JobRequest): Promise<JobResult> {
    const res = await this.client.chat.completions.create(
      {
        model: this.model,
        messages: [{ role: 'system', content: req.system }, ...req.messages],
        temperature: req.temperature,
        max_tokens: req.maxTokens,
        response_format: { type: 'json_object' },
      },
      { signal: req.signal },
    );
    return { text: res.choices?.[0]?.message?.content ?? '', usage: { tokensIn: res.usage?.prompt_tokens ?? 0, tokensOut: res.usage?.completion_tokens ?? 0 } };
  }
}
