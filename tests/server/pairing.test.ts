/**
 * The pairing harness end to end on the mock (design §8.4, 1f): sample, play with a stubbed resolver, judge in
 * batches, report; the admin route is owner only and returns the report; `GET /api/models` lists the models to rate.
 */
import path from 'node:path';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider, type JobRequest, type JobResult, type LlmProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';
import { libraryResolver, pairingSummary, brief, runPairing, type ProgramResolver } from '../../src/server/gen/pairing';
import { pairingRoutes } from '../../src/server/routes/pairing';

/** The mock, counting its judge calls and the items in each. */
class CountingJudge implements LlmProvider {
  readonly name = 'grok-4-1-fast-non-reasoning';
  readonly batches: number[] = [];
  private readonly mock = new MockProvider(0);
  constructor(private readonly drop = new Set<number>()) {}
  stream = this.mock.stream.bind(this.mock);
  async complete(req: JobRequest): Promise<JobResult> {
    if (req.meta.job === 'judge') this.batches.push(req.meta.items.length);
    const res = await this.mock.complete(req);
    if (req.meta.job !== 'judge' || !this.drop.size) return res;
    // forget some verdicts on the first ask, to see them asked again
    const j = JSON.parse(res.text) as { verdicts: Array<{ id: number }> };
    j.verdicts = j.verdicts.filter((v) => !this.drop.delete(v.id));
    return { ...res, text: JSON.stringify(j) };
  }
}

/** The library, except that a cat never gets a program (a stand-in for a rung that has nothing). */
const stub: ProgramResolver = (engine, verb, roles) => (engine.world.get('actor')?.word === 'cat' ? { error: 'stub: no program for cats' } : libraryResolver(engine, verb, roles));

describe('pairing harness on the mock', () => {
  it('plays, judges in batches and reports', async () => {
    const judge = new CountingJudge(new Set([0, 1, 2, 3]));
    const r = await runPairing({ n: 45, seed: 9, batch: 20, provider: judge, resolve: stub });
    expect(r.n).toBe(45);
    expect(r.cases).toHaveLength(45);
    // only clean runs are judged, 20 to a call, plus one call for the verdicts the first answer left out
    expect(r.judge.judged).toBe(r.ranClean);
    const dropped = r.cases.filter((c) => c.i < 4 && !c.play.strict.length).length;
    expect(dropped).toBeGreaterThan(0);
    expect(judge.batches.every((b) => b <= 20)).toBe(true);
    expect(judge.batches.length).toBe(Math.ceil(r.ranClean / 20) + 1);
    expect(judge.batches[1]).toBe(dropped);
    expect(judge.batches.reduce((a, b) => a + b, 0)).toBe(r.ranClean + dropped);
    expect(r.judge.unanswered).toBe(0);
    expect(r.cases.filter((c) => !c.play.strict.length).every((c) => c.judged)).toBe(true);
    // the cats' triples fail with the stub's reason, under their verbs
    const cats = r.cases.filter((c) => c.actor === 'cat');
    for (const c of cats) expect(c).toMatchObject({ sensible: false, reason: 'stub: no program for cats' });
    // the numbers add up
    expect(r.sensible).toBe(r.cases.filter((c) => c.sensible).length);
    expect(Object.values(r.byVerb).reduce((n, v) => n + v.n, 0)).toBe(45);
    expect(Object.values(r.failures).reduce((n, v) => n + v.length, 0)).toBe(45 - r.sensible);
    expect(r.lo).toBeLessThanOrEqual(r.sensible / r.n);
    expect(r.pass).toBe(r.lo >= 0.9);
    expect(r.tokensIn).toBeGreaterThan(0);
    // priced at the model's rates
    expect(r.costUsd).toBeGreaterThan(0);
    expect(r.costUsd).toBeLessThan(0.01);
    const text = pairingSummary(brief(r));
    expect(text).toMatch(/of 45 triples sensible/);
    expect(text).toMatch(/needs a lower bound of 90\.0%/);
  });

  it('sees both verdicts from the mock judge: a small creature doing a person thing is absurd', async () => {
    const r = await runPairing({ n: 400, seed: 1, provider: new MockProvider(0), resolve: libraryResolver });
    expect(r.n).toBe(400);
    const judged = r.cases.filter((c) => c.judged);
    expect(judged.some((c) => c.judged!.sensible)).toBe(true);
    expect(judged.some((c) => !c.judged!.sensible)).toBe(true);
    for (const c of judged.filter((x) => !x.judged!.sensible)) expect(['ladybug', 'butterfly', 'spider', 'goldfish'].includes(c.actor) || !c.play.trace.length).toBe(true);
    expect(r.judge.calls).toBe(Math.ceil(r.ranClean / 20));
  });
});

describe('the admin route', () => {
  const app = (owner?: boolean) => {
    const a = new Hono();
    a.route('/p', pairingRoutes({ provider: new MockProvider(0), resolve: libraryResolver, ...(owner === undefined ? {} : { isOwner: () => owner }) }));
    return a;
  };
  const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

  it('refuses anyone but the owner, and with no way to tell, everyone', async () => {
    expect((await app(false).request('/p', post({ n: 5 }))).status).toBe(403);
    expect((await app().request('/p')).status).toBe(403);
    // an app-wide middleware may give the routes the check through the context
    const viaCtx = new Hono<{ Variables: { isOwner: () => boolean } }>();
    viaCtx.use('*', async (c, next) => {
      c.set('isOwner', () => true);
      await next();
    });
    viaCtx.route('/p', pairingRoutes({ provider: new MockProvider(0), resolve: libraryResolver }));
    expect((await viaCtx.request('/p')).status).toBe(200);
  });

  it('runs for the owner and keeps the last report', async () => {
    const a = app(true);
    expect(((await (await a.request('/p')).json()) as { last: unknown }).last).toBeNull();
    expect((await a.request('/p', post({ n: 'many' }))).status).toBe(400);
    const res = await a.request('/p', post({ n: 12, seed: 4 }));
    expect(res.status).toBe(200);
    const j = (await res.json()) as { ok: boolean; report: { n: number; seed: number; sensible: number; lo: number; pass: boolean; failures: object }; summary: string; cases: unknown[] };
    expect(j.report).toMatchObject({ n: 12, seed: 4 });
    expect(j.cases).toHaveLength(12);
    expect(j.summary).toMatch(/^# Pairing harness/);
    const last = (await (await a.request('/p')).json()) as { running: boolean; last: { n: number; cases?: unknown }; summary: string };
    expect(last.running).toBe(false);
    expect(last.last.n).toBe(12);
    expect(last.last.cases).toBeUndefined();
    // not waiting: 202 at once, then the report when it is done
    const started = await a.request('/p', post({ n: 6, seed: 5, wait: false }));
    expect(started.status).toBe(202);
    for (let i = 0; i < 100; i++) {
      const g = (await (await a.request('/p?cases=1')).json()) as { running: boolean; last: { seed: number }; cases?: unknown[] };
      if (!g.running) {
        expect(g.last.seed).toBe(5);
        expect(g.cases).toHaveLength(6);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the run did not end');
  });

  it('is mounted on the app, owner only', async () => {
    const vocab = Vocab.load(path.resolve('assets/manifest.json'));
    const a = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 't', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    // no owner check is wired in this app: nobody may run it
    expect((await a.request('/api/admin/pairing')).status).toBe(403);
    // the models to rate: none yet
    const m = await a.request('/api/models');
    expect(m.status).toBe(200);
    expect(await m.json()).toEqual({ models: [] });
  });
});
