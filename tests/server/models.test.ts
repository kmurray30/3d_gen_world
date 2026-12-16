/**
 * Generated models end to end (design §4.6, §4.8, 1e): a command spawns a word nothing draws, the mock model job
 * writes it, the checks pass it, it is stored as a trial for the world that asked, sent on the stream before the
 * step that spawns it, served by `GET /api/models/:word` and with the world's load, and a second client (a fresh
 * module registry, as a new tab has) builds the same figure with the same anchors from what it receives.
 */
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { Db } from '../../src/server/db';
import { MockProvider, type JobRequest, type JobResult, type LlmProvider } from '../../src/server/llm/provider';
import { mockModel } from '../../src/server/llm/mock-scripts';
import { ModelService } from '../../src/server/gen/models';
import { Vocab } from '../../src/server/vocab';
import type { StreamEvent } from '../../src/shared/schema';
import type { ModelDelivery } from '../../src/shared/figure/model';
import type { World } from '../../src/shared/types';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const json = (body: unknown, method = 'POST') => ({ method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const context = { player: { pos: [0, 0, 0] as [number, number, number], yaw: 0 }, entities: [] };

async function events(res: Response): Promise<StreamEvent[]> {
  return (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as StreamEvent);
}
type ModelEv = Extract<StreamEvent, { t: 'model' }>;
type StepEv = Extract<StreamEvent, { t: 'step' }>;

function makeApp(db = new Db(':memory:')) {
  return { db, app: createApp({ vocab, provider: new MockProvider(0), db, version: 't', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 }) };
}

describe('model jobs through the command route (mock)', () => {
  const { db, app } = makeApp();

  it('spawn a segway: the model job writes it, the stream sends it before the spawn, the store keeps it as a trial', async () => {
    const evs = await events(await app.request('/api/worlds/sunny-meadow-1234/command', json({ command: 'spawn a segway', context })));
    const mi = evs.findIndex((e) => e.t === 'model');
    const si = evs.findIndex((e) => e.t === 'step' && (e as StepEv).step.op === 'spawn');
    expect(mi).toBeGreaterThan(0);
    expect(si).toBeGreaterThan(mi);
    const model = evs[mi] as ModelEv;
    expect(model.word).toBe('segway');
    expect(model.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(model.body.rig).toBe('prop');
    expect(model.anchors.list.map((a) => a.type)).toEqual(expect.arrayContaining(['stand', 'wheel', 'grip', 'base', 'top']));
    const spawn = evs[si] as StepEv;
    expect(spawn.step).toMatchObject({ op: 'spawn', word: 'segway' });
    expect(spawn.res?.words?.segway).toMatchObject({ word: 'segway', placeholder: false, kind: 'object' });
    expect(spawn.res!.words!.segway.heightM).toBeCloseTo(1.18, 1);
    // stored as a trial for the world that asked, with its anchors; the job's row has its tokens (the mock's cost 0)
    const rows = db.genModelsFor('segway');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ hash: model.hash, status: 'trial', requester: 'world:sunny-meadow-1234' });
    expect(JSON.parse(rows[0].anchors).hash).toBe(model.anchors.hash);
    const jobs = db.genJobs('model').filter((j) => j.key === 'segway');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ state: 'done', attempts: 1, cost_usd: 0 });
    expect(jobs[0].tokens_in).toBeGreaterThan(1000);
    expect(jobs[0].tokens_out).toBeGreaterThan(100);
  });

  it('a second command in the same world gets the stored model again, without a job', async () => {
    const evs = await events(await app.request('/api/worlds/sunny-meadow-1234/command', json({ command: 'spawn a segway', context })));
    expect(evs.filter((e) => e.t === 'model')).toHaveLength(1);
    expect(db.genJobs('model').filter((j) => j.key === 'segway')).toHaveLength(1);
  });

  it('a jackalope is a creature: the quad kit with antlers as extras', async () => {
    const evs = await events(await app.request('/api/worlds/sunny-meadow-1234/command', json({ command: 'spawn a jackalope', context })));
    const model = evs.find((e) => e.t === 'model') as ModelEv;
    expect(model.body).toMatchObject({ word: 'jackalope', rig: 'quad' });
    const types = model.anchors.list.map((a) => a.type);
    expect(types.filter((t) => t === 'foot')).toHaveLength(4);
    expect(types).toEqual(expect.arrayContaining(['hip', 'head', 'mouth']));
    const spawn = evs.find((e) => e.t === 'step') as StepEv;
    expect(spawn.res?.words?.jackalope).toMatchObject({ word: 'jackalope', kind: 'animal', placeholder: false });
  });

  it('another world sees the card until the model is live (decision 3), and starts no job of its own', async () => {
    expect((await app.request('/api/models/segway?world=other-world-0001')).status).toBe(404);
    const evs = await events(await app.request('/api/worlds/other-world-0001/command', json({ command: 'spawn a segway', context })));
    expect(evs.some((e) => e.t === 'model')).toBe(false);
    const spawn = evs.find((e) => e.t === 'step') as StepEv;
    expect(spawn.res?.words?.segway).toMatchObject({ placeholder: true });
    expect(db.genJobs('model').filter((j) => j.key === 'segway')).toHaveLength(1);
  });

  it('a word the mock has no model for keeps its card', async () => {
    const evs = await events(await app.request('/api/worlds/sunny-meadow-1234/command', json({ command: 'spawn a wolpertinger', context })));
    expect(evs.some((e) => e.t === 'model')).toBe(false);
    expect((evs.find((e) => e.t === 'step') as StepEv).res?.words?.wolpertinger).toMatchObject({ placeholder: true });
    const job = db.genJobs('model').find((j) => j.key === 'wolpertinger');
    expect(job).toMatchObject({ state: 'failed', attempts: 2 });
  });
});

describe('delivery to a second client (§4.8)', () => {
  it('GET /api/models/:word and a world load bring the model; a fresh registry builds the same figure and anchors', async () => {
    const { app } = makeApp();
    const created = (await (await app.request('/api/worlds', { method: 'POST' })).json()) as { slug: string; world: World };
    const slug = created.slug;
    // the first client: a command spawns a segway and a jackalope; it saves its world with them in it
    const first = [
      ...(await events(await app.request(`/api/worlds/${slug}/command`, json({ command: 'spawn a segway', context })))),
      ...(await events(await app.request(`/api/worlds/${slug}/command`, json({ command: 'spawn a jackalope', context })))),
    ];
    const sent = first.filter((e): e is ModelEv => e.t === 'model');
    expect(sent.map((m) => m.word)).toEqual(['segway', 'jackalope']);
    const spawned = (word: string, i: number) => ({ ...created.world.entities[0], id: `${word}_1`, word, label: word, pos: [i * 2, 0, -3] });
    const world = { ...created.world, rev: 2, entities: [...created.world.entities, spawned('segway', 1), spawned('jackalope', 2)] };
    expect((await app.request(`/api/worlds/${slug}`, json({ world }, 'PUT'))).status).toBe(200);

    // the model route, as this world sees it
    const got = await app.request(`/api/models/segway?world=${slug}`);
    expect(got.status).toBe(200);
    const d = (await got.json()) as ModelDelivery;
    expect(d.hash).toBe(sent[0].hash);

    // the second client opens the world: its load carries every generated word it contains
    const load = (await (await app.request(`/api/worlds/${slug}`)).json()) as { world: World; models: ModelDelivery[] };
    expect(load.models.map((m) => m.word).sort()).toEqual(['jackalope', 'segway']);

    // a new tab: a registry that has never seen either word
    vi.resetModules();
    const items = await import('../../src/shared/figure/items');
    const model = await import('../../src/shared/figure/model');
    const { Engine } = await import('../../src/shared/engine/index');
    const { figureOfEntity } = await import('../../src/shared/engine/transform');
    const { anchorsOf } = await import('../../src/shared/figure/anchors');
    expect(items.figureFor('segway')).toBeNull();
    expect(items.figureFor('jackalope')).toBeNull();
    for (const m of load.models) {
      const c = model.receiveModel(m)!;
      expect(c.hash).toBe(m.hash);
      expect(c.anchors.hash).toBe(m.anchors.hash);
    }
    const engine = new Engine(load.world);
    for (const [id, sentModel] of [['segway_1', sent[0]], ['jackalope_1', sent[1]]] as const) {
      const fig = figureOfEntity(engine.world.get(id)!);
      expect(fig?.key).toBe(sentModel.word);
      expect(anchorsOf(fig!).hash).toBe(sentModel.anchors.hash);
    }
    expect(figureOfEntity(engine.world.get('jackalope_1')!)!.rig).toBe('quad');
  });
});

describe('the model job', () => {
  /** A provider that answers from a list, recording what it was asked. */
  class Scripted implements LlmProvider {
    // (named as the real model, so its calls are priced)
    readonly name = 'grok-4-1-fast-non-reasoning';
    readonly asked: JobRequest[] = [];
    constructor(private readonly answers: unknown[]) {}
    // eslint-disable-next-line require-yield
    async *stream(): AsyncIterable<string> {
      return;
    }
    async complete(req: JobRequest): Promise<JobResult> {
      this.asked.push({ ...req, messages: [...req.messages] });
      const a = this.answers[this.asked.length - 1];
      return { text: typeof a === 'string' ? a : JSON.stringify(a), usage: { tokensIn: 1000, tokensOut: 300 } };
    }
  }
  const segway = mockModel('segway') as { parts: Array<Record<string, unknown>> };

  it('gets one repair turn with the check report, and records both calls', async () => {
    // the first answer's column floats above the deck
    const bad = { ...segway, parts: segway.parts.map((p) => (p.name === 'column' ? { ...p, at: [0, 0.7, 0.04] } : p)) };
    const provider = new Scripted([bad, segway]);
    const db = new Db(':memory:');
    const svc = new ModelService(db, provider, vocab);
    const r = await svc.generate('segway', 'repair-world-0001');
    expect(r.attempts).toBe(2);
    expect(r.delivery?.word).toBe('segway');
    expect(provider.asked).toHaveLength(2);
    const repair = provider.asked[1].messages;
    expect(repair.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(repair[2].content).toContain('part "column"');
    expect(provider.asked[0]).toMatchObject({ meta: { job: 'model', word: 'segway', attempt: 1 }, maxTokens: 4000, temperature: 0.2 });
    const job = db.genJobs('model')[0];
    expect(job).toMatchObject({ state: 'done', attempts: 2, tokens_in: 2000, tokens_out: 600 });
    expect(job.cost_usd).toBeCloseTo(0.0007, 6);
  });

  it('fails after the repair turn, keeping the report', async () => {
    // the second answer is a third as tall as it says it is (past what mending its size takes on)
    const tall = { ...segway, parts: segway.parts.map((p) => ({ ...p, at: (p.at as number[]).map((v) => v * 0.33), size: (p.size as number[]).map((v) => v * 0.33) })) };
    const svc = new ModelService(new Db(':memory:'), new Scripted(['not json', tall]), vocab);
    const r = await svc.generate('segway', 'repair-world-0002');
    expect(r.delivery).toBeNull();
    expect(r.problems.join(' ')).toContain('height');
    expect(svc.has('segway')).toBe(false);
  });
});
