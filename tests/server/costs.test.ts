/**
 * Cost counting and per-command LLM budgets (llm/meter.ts; design "As built (fuzz, budgets and costs, minds)"):
 * every call is a row with its kind, world and command; the owner's meter sums them; a command past its budget
 * stops with its actor saying so.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider, type JobRequest, type JobResult, type LlmProvider, type LlmRequest } from '../../src/server/llm/provider';
import { Budget, BudgetExceeded, COMMAND_BUDGET, CostMeter, metered } from '../../src/server/llm/meter';
import { Vocab } from '../../src/server/vocab';
import { MODEL_RATES } from '../../src/server/llm/usage';
import { compactWorld } from '../../src/client/net/api';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { CONTRACT } from '../../src/shared/program/schema';
import type { StreamEvent } from '../../src/shared/schema';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const OWNER = 'owner-pass';

/** The mock, priced as the first model with listed rates (usage.ts) so costs are not zero. */
class Priced implements LlmProvider {
  readonly name = Object.keys(MODEL_RATES)[0];
  private readonly mock: MockProvider;
  constructor(delayMs: number) {
    this.mock = new MockProvider(delayMs);
  }
  stream(req: LlmRequest): AsyncIterable<string> {
    return this.mock.stream(req);
  }
  complete(req: JobRequest): Promise<JobResult> {
    return this.mock.complete(req);
  }
}

function server(o: { budget?: { calls: number; tokens: number; costUsd: number } } = {}) {
  const db = new Db(':memory:');
  const app = createApp({
    vocab,
    provider: new Priced(0),
    db,
    version: 't',
    auth: { passcode: '', ownerPasscode: OWNER, secret: 's', secure: false },
    dailyCap: 1000,
    limits: { perIpPerMin: 1000, perSlugPerMin: 1000 },
    router: false,
    ...(o.budget ? { llmBudget: o.budget } : {}),
  });
  return { app, db };
}

async function post(app: ReturnType<typeof createApp>, slug: string, command: string, context: unknown): Promise<StreamEvent[]> {
  const res = await app.request(`/api/worlds/${slug}/command`, { method: 'POST', body: JSON.stringify({ command, context, contract: CONTRACT }), headers: { 'content-type': 'application/json' } });
  expect(res.status).toBe(200);
  return (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as StreamEvent);
}

const ctxOf = () => compactWorld(labEngine([labThing('man_1', 'man', [0, 0, 0]), labThing('woman_1', 'woman', [3, 0, 0])], { player: [0, 1.6, 6] }), undefined, 40);
const stepsOf = (evs: StreamEvent[]) => evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);

async function ownerCookie(app: ReturnType<typeof createApp>): Promise<string> {
  const res = await app.request('/api/auth', { method: 'POST', body: JSON.stringify({ passcode: OWNER }), headers: { 'content-type': 'application/json' } });
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .filter((c) => !c.endsWith('='))
    .join('; ');
}

describe('cost counting', () => {
  it('records every LLM call of a command (its stream and its rung-4 write) with kind, world, command and cost', async () => {
    const { app, db } = server();
    await post(app, 'w1', 'the man does a rain dance', ctxOf());
    const rows = db.llmCalls('2000-01-01');
    expect(rows.map((r) => r.kind).sort()).toEqual(['command', 'ladder']);
    for (const r of rows) {
      expect(r.slug).toBe('w1');
      expect(r.cmd).toMatch(/^w1:/);
      expect(r.tokens_in).toBeGreaterThan(0);
      expect(r.cost_usd).toBeGreaterThan(0);
    }
    // both calls belong to one command, and its log row's cost is theirs together
    expect(new Set(rows.map((r) => r.cmd)).size).toBe(1);
    const logged = db.commandCosts().at(-1)!;
    expect(logged.cost_usd).toBeCloseTo(rows.reduce((a, r) => a + r.cost_usd, 0), 9);
  });

  it('counts talk, judge, fill and embeddings under their own kinds', async () => {
    const db = new Db(':memory:');
    const meter = new CostMeter(db);
    const p = meter.provider(new Priced(0));
    const job = (meta: JobRequest['meta']): JobRequest => ({ system: 's', messages: [{ role: 'user', content: 'u' }], maxTokens: 100, temperature: 0, signal: AbortSignal.timeout(1000), meta });
    await p.complete!(job({ job: 'judge', items: [], attempt: 1 }));
    await metered({ kind: 'fill' }, () => p.complete!(job({ job: 'program', verb: 'wave', phrase: 'wave', attempt: 1 })));
    await p.complete!(job({ job: 'program', verb: 'wave', phrase: 'wave', attempt: 1 }));
    await metered({ kind: 'talk', slug: 'w2' }, () => p.complete!(job({ job: 'talk', mode: 'say', target: 'man_1', word: 'man', kind: 'human', near: [], turn: 0, line: 'hi' })));
    const e = meter.embedder({ name: Object.keys(MODEL_RATES).at(-1)!, embed: async (t) => ({ vecs: t.map(() => new Float32Array(2)), usage: { tokensIn: 10, tokensOut: 0 } }) });
    await e.embed(['a phrase']);
    expect(db.llmCalls('2000-01-01').map((r) => `${r.kind}:${r.slug}`)).toEqual(['judge:', 'fill:', 'ladder:', 'talk:w2', 'embed:']);
  });

  it('serves the owner a cost meter: today, the last 7 days, by kind, the top worlds; nobody else', async () => {
    const { app } = server();
    await post(app, 'w1', 'the man does a rain dance', ctxOf());
    await post(app, 'w1', 'a dog walks up to me', ctxOf());
    await post(app, 'w2', 'a dog walks up to me', ctxOf());
    expect((await app.request('/api/admin/costs')).status).toBe(403);
    const res = await app.request('/api/admin/costs', { headers: { cookie: await ownerCookie(app) } });
    expect(res.status).toBe(200);
    const c = (await res.json()) as { today: { calls: number; costUsd: number }; last7: { calls: number; days: unknown[] }; byKind: Record<string, { calls: number; today: number }>; topWorlds: Array<{ slug: string; calls: number }>; budget: unknown };
    expect(c.today.calls).toBe(4);
    expect(c.today.costUsd).toBeGreaterThan(0);
    expect(c.last7.calls).toBe(4);
    expect(c.last7.days).toHaveLength(7);
    expect(c.byKind.command.calls).toBe(3);
    expect(c.byKind.ladder.calls).toBe(1);
    expect(c.byKind.judge.calls).toBe(0);
    expect(c.topWorlds.map((w) => w.slug)).toEqual(['w1', 'w2']);
    expect(c.budget).toEqual(COMMAND_BUDGET);
  });
});

describe('per-command LLM budgets', () => {
  it('refuses a call past the budget, and counts the ones it let through', async () => {
    const db = new Db(':memory:');
    const p = new CostMeter(db).provider(new Priced(0));
    const budget = new Budget({ calls: 1, tokens: 1e9, costUsd: 1 });
    const job: JobRequest = { system: 's', messages: [{ role: 'user', content: 'u' }], maxTokens: 100, temperature: 0, signal: AbortSignal.timeout(1000), meta: { job: 'judge', items: [], attempt: 1 } };
    await metered({ kind: 'command', budget }, async () => {
      await p.complete!(job);
      await expect(p.complete!(job)).rejects.toBeInstanceOf(BudgetExceeded);
    });
    expect(budget.calls).toBe(1);
    expect(budget.exceeded).toBe('calls');
    expect(budget.tokens).toBeGreaterThan(0);
    expect(db.llmCalls('2000-01-01')).toHaveLength(1);
    // tokens and cost limit too
    const tight = new Budget({ calls: 10, tokens: 1, costUsd: 1 });
    await metered({ kind: 'command', budget: tight }, async () => {
      await p.complete!(job);
      await expect(p.complete!(job)).rejects.toBeInstanceOf(BudgetExceeded);
    });
    expect(tight.exceeded).toBe('tokens');
  });

  it('stops a command whose rung-4 write is past its budget, with its actor saying so', async () => {
    const { app, db } = server({ budget: { calls: 1, tokens: 1e9, costUsd: 1 } });
    const evs = await post(app, 'w1', 'the man does a rain dance', ctxOf());
    const steps = stepsOf(evs);
    // the call could not be written, so it is not there; the man says he is out of ideas
    expect(steps.some((s) => s.op === 'call')).toBe(false);
    expect(steps.at(-1)).toMatchObject({ op: 'say', id: 'man_1', text: "That's all I can think of for now." });
    expect(evs.at(-1)).toMatchObject({ t: 'done', reason: 'budget' });
    expect(db.llmCalls('2000-01-01').map((r) => r.kind)).toEqual(['command']);
    expect(db.jobs('program')[0]).toMatchObject({ state: 'failed' });
  });

  it('stops a command whose own stream is past its budget before it is asked', async () => {
    const { app, db } = server({ budget: { calls: 0, tokens: 1e9, costUsd: 1 } });
    const evs = await post(app, 'w1', 'a dog walks up to me', ctxOf());
    expect(stepsOf(evs)).toEqual([{ op: 'say', text: "That's all I can think of for now." }]);
    expect(evs.at(-1)).toMatchObject({ t: 'done', reason: 'budget' });
    expect(db.llmCalls('2000-01-01')).toHaveLength(0);
  });
});
