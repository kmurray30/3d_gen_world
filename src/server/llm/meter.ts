/**
 * Cost counting and per-command LLM budgets (design §4.3; "As built (fuzz, budgets and costs, minds)").
 *
 * Every provider call the server makes goes through a metered provider (and every embedding through a metered
 * embedder): the call's tokens, priced at the model's rates (usage.ts), are written to the `llm_calls` table with
 * its kind, world and command, so the owner's meter (GET /api/admin/costs) can sum them by day, kind and world.
 *
 * What a call is for comes from the context it runs in (`metered(ctx, fn)`, carried through awaits by
 * AsyncLocalStorage) and the job it is:
 *
 *   command   a typed command's stream          repair   a `[repair]` command's stream
 *   talk      a talk turn or suggestions        ladder   a rung-4 program write (and its repair turn)
 *   model     a generated model job             judge    the pairing harness's judge
 *   fill      anything the owner's bulk fill asks for (its program writes)
 *   embed     a phrase embedding (ladder rung 2)
 *
 * A typed command (and a talk turn) carries a budget: at most COMMAND_BUDGET.calls provider calls (its own stream,
 * rung-4 writes and their repair turns, model jobs it starts), COMMAND_BUDGET.tokens tokens and
 * COMMAND_BUDGET.costUsd dollars. A call past one is refused (BudgetExceeded) before it is made: the ladder treats
 * that as a failed write, so the call it was for is dropped with its error, and a refused command stream ends the
 * command with its actor saying it is out of ideas (routes/command.ts).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Db } from '../db';
import type { Embedder } from '../gen/embed';
import type { JobRequest, JobResult, LlmProvider, LlmRequest } from './provider';
import { costUsd, estimateTokens, type Usage } from './usage';

export const COST_KINDS = ['command', 'repair', 'talk', 'ladder', 'model', 'judge', 'fill', 'embed'] as const;
export type CostKind = (typeof COST_KINDS)[number];

/** One command's LLM budget. */
export const COMMAND_BUDGET = { calls: 6, tokens: 100_000, costUsd: 0.05 } as const;

/** What one command has spent so far, against its limits. */
export class Budget {
  calls = 0;
  tokens = 0;
  costUsd = 0;
  /** The limit it hit, once it hit one. */
  exceeded: 'calls' | 'tokens' | 'cost' | null = null;
  constructor(readonly limits: { calls: number; tokens: number; costUsd: number } = COMMAND_BUDGET) {}

  /** Before a call: take one, or say which limit refuses it. */
  take(): 'calls' | 'tokens' | 'cost' | null {
    const over = this.calls >= this.limits.calls ? 'calls' : this.tokens >= this.limits.tokens ? 'tokens' : this.costUsd >= this.limits.costUsd ? 'cost' : null;
    if (over) {
      this.exceeded ??= over;
      return over;
    }
    this.calls++;
    return null;
  }

  spend(tokens: number, cost: number): void {
    this.tokens += tokens;
    this.costUsd += cost;
  }
}

export class BudgetExceeded extends Error {
  constructor(readonly limit: 'calls' | 'tokens' | 'cost') {
    super(`the command's LLM budget is spent (${limit})`);
    this.name = 'BudgetExceeded';
  }
}

export interface MeterCtx {
  kind: CostKind;
  slug?: string;
  /** The command's id (its log row, or a stream's id). */
  cmd?: string;
  budget?: Budget;
}

const als = new AsyncLocalStorage<MeterCtx>();

/** Run `fn` (and everything it awaits) as `ctx`: its provider calls are counted under it. */
export function metered<T>(ctx: MeterCtx, fn: () => T): T {
  return als.run(ctx, fn);
}

/** The context calls are counted under now, if any. */
export function meterCtx(): MeterCtx | undefined {
  return als.getStore();
}

/** A row of the cost table. */
export interface CostRow {
  at: number;
  kind: CostKind;
  slug: string;
  cmd: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export interface CostSummary {
  today: { day: string; calls: number; tokens: number; costUsd: number };
  last7: { calls: number; tokens: number; costUsd: number; days: Array<{ day: string; calls: number; costUsd: number }> };
  /** Today and the last 7 days by kind. */
  byKind: Record<string, { calls: number; costUsd: number; today: number }>;
  /** The worlds that cost most in the last 7 days. */
  topWorlds: Array<{ slug: string; calls: number; costUsd: number }>;
  /** Per-command budget limits. */
  budget: typeof COMMAND_BUDGET;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Writes every call's cost and answers the owner's meter. */
export class CostMeter {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** Record one call (the kind and world from the context unless given). */
  record(model: string, u: Usage, kind?: CostKind): CostRow {
    const ctx = als.getStore();
    const cost = costUsd(model, u.tokensIn, u.tokensOut);
    const row: CostRow = { at: this.now(), kind: kind ?? ctx?.kind ?? 'command', slug: ctx?.slug ?? '', cmd: ctx?.cmd ?? '', model, tokensIn: u.tokensIn, tokensOut: u.tokensOut, costUsd: cost };
    this.db.logLlmCall({ ...row, day: day(row.at) });
    ctx?.budget?.spend(u.tokensIn + u.tokensOut, cost);
    return row;
  }

  /** Before a call: refuse it when the command's budget is spent. */
  private take(): void {
    const b = als.getStore()?.budget;
    const over = b?.take();
    if (over) throw new BudgetExceeded(over);
  }

  /** What a job call is for: a fill's writes are the fill's, else the job's own kind. */
  private jobKind(req: JobRequest): CostKind {
    const ctx = als.getStore();
    if (ctx?.kind === 'fill') return 'fill';
    const j = req.meta.job;
    return j === 'program' ? 'ladder' : j === 'model' ? 'model' : j === 'judge' ? 'judge' : 'talk';
  }

  /** The provider with every call counted (and refused past the command's budget). */
  provider(p: LlmProvider): LlmProvider {
    const meter = this;
    const out: LlmProvider = {
      name: p.name,
      async *stream(req: LlmRequest): AsyncIterable<string> {
        meter.take();
        let usage: Usage | null = null;
        let text = '';
        const onUsage = (u: Usage) => {
          usage = u;
          req.onUsage?.(u);
        };
        try {
          for await (const chunk of p.stream({ ...req, onUsage })) {
            text += chunk;
            yield chunk;
          }
        } finally {
          // a stream cut short reports no usage: what was sent and streamed, estimated
          meter.record(p.name, usage ?? { tokensIn: estimateTokens(req.system + req.user), tokensOut: estimateTokens(text) });
        }
      },
    };
    if (p.complete) {
      out.complete = async (req: JobRequest): Promise<JobResult> => {
        meter.take();
        const kind = meter.jobKind(req);
        try {
          const res = await p.complete!(req);
          meter.record(p.name, res.usage, kind);
          return res;
        } catch (err) {
          // a failed call is counted as what was sent
          meter.record(p.name, { tokensIn: estimateTokens(req.system + req.messages.map((m) => m.content).join('')), tokensOut: 0 }, kind);
          throw err;
        }
      };
    }
    return out;
  }

  /** The embedder with every call counted (not against a command's call budget: rung 2 is cheap). */
  embedder(e: Embedder): Embedder {
    const meter = this;
    return {
      name: e.name,
      async embed(texts: string[]) {
        const r = await e.embed(texts);
        meter.record(e.name, r.usage, als.getStore()?.kind === 'fill' ? 'fill' : 'embed');
        return r;
      },
    };
  }

  /** Today, the last 7 days, by kind and the top worlds. */
  summary(): CostSummary {
    const now = this.now();
    const today = day(now);
    const from = day(now - 6 * 86400_000);
    const rows = this.db.llmCalls(from);
    const sum = (list: typeof rows) => ({ calls: list.length, tokens: list.reduce((a, r) => a + r.tokens_in + r.tokens_out, 0), costUsd: list.reduce((a, r) => a + r.cost_usd, 0) });
    const todays = rows.filter((r) => r.day === today);
    const byKind: CostSummary['byKind'] = {};
    for (const k of COST_KINDS) byKind[k] = { calls: 0, costUsd: 0, today: 0 };
    for (const r of rows) {
      const k = (byKind[r.kind] ??= { calls: 0, costUsd: 0, today: 0 });
      k.calls++;
      k.costUsd += r.cost_usd;
      if (r.day === today) k.today += r.cost_usd;
    }
    const days = new Map<string, { calls: number; costUsd: number }>();
    for (let i = 6; i >= 0; i--) days.set(day(now - i * 86400_000), { calls: 0, costUsd: 0 });
    for (const r of rows) {
      const d = days.get(r.day);
      if (d) {
        d.calls++;
        d.costUsd += r.cost_usd;
      }
    }
    const worlds = new Map<string, { calls: number; costUsd: number }>();
    for (const r of rows) {
      if (!r.slug) continue;
      const w = worlds.get(r.slug) ?? { calls: 0, costUsd: 0 };
      w.calls++;
      w.costUsd += r.cost_usd;
      worlds.set(r.slug, w);
    }
    const topWorlds = [...worlds].map(([slug, w]) => ({ slug, ...w })).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls || (a.slug < b.slug ? -1 : 1)).slice(0, 10);
    return {
      today: { day: today, ...sum(todays) },
      last7: { ...sum(rows), days: [...days].map(([d, v]) => ({ day: d, ...v })) },
      byKind,
      topWorlds,
      budget: COMMAND_BUDGET,
    };
  }
}
