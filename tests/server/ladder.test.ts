/**
 * The program ladder end to end on the mock (design §4.1-§4.4, §4.8, §8.4 1e): a rain dance is written once
 * (rung 4: a program job, validated, stored), then cached (rung 1, in well under 0.1 s); the router answers "the
 * dog eats the toast" with no LLM in under 0.1 s; a program reaches a second engine before the call that pins it;
 * a bad program is rejected with a report and accepted after the repair turn; and costs are recorded.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { createApp } from '../../src/server/app';
import { Db, recordUsage } from '../../src/server/db';
import { MockProvider } from '../../src/server/llm/provider';
import { Vocab } from '../../src/server/vocab';
import { Ladder, dryBind } from '../../src/server/gen/ladder';
import { unit, type Embedder } from '../../src/server/gen/embed';
import { requestEngine, factsOf } from '../../src/server/gen/world';
import { staticCheck, validateProgram } from '../../src/server/gen/validate';
import { MOCK_RAIN_DANCE } from '../../src/server/llm/mock-scripts';
import { compactWorld } from '../../src/client/net/api';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { replay } from '../../src/shared/engine/log';
import { CommandLog } from '../../src/shared/engine/log';
import { LIBRARY } from '../../src/shared/program/library';
import { CONTRACT, programHash, type Program } from '../../src/shared/program/schema';
import { STEP_S, type Engine } from '../../src/shared/engine/index';
import type { StreamEvent } from '../../src/shared/schema';
import type { Entity, World } from '../../src/shared/types';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));

function server(o: { db?: Db; router?: boolean } = {}) {
  const db = o.db ?? new Db(':memory:');
  const app = createApp({ vocab, provider: new MockProvider(0), db, version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 1000, limits: { perIpPerMin: 1000, perSlugPerMin: 1000 }, router: o.router });
  return { app, db };
}

async function post(app: ReturnType<typeof createApp>, command: string, context: unknown): Promise<{ evs: StreamEvent[]; ms: number; firstStepMs: number }> {
  const t0 = performance.now();
  const res = await app.request('/api/worlds/w1/command', { method: 'POST', body: JSON.stringify({ command, context, contract: CONTRACT }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.2.3.4' } });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = '';
  let firstStepMs = -1;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
    if (firstStepMs < 0 && text.includes('"t":"step"')) firstStepMs = performance.now() - t0;
  }
  return { evs: text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as StreamEvent), ms: performance.now() - t0, firstStepMs };
}

const stepsOf = (evs: StreamEvent[]) => evs.filter((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step').map((e) => e.step);
const programsOf = (evs: StreamEvent[]) => evs.filter((e): e is Extract<StreamEvent, { t: 'program' }> => e.t === 'program');

function engineOf(entities: Entity[]): Engine {
  const e = labEngine(entities, { player: [0, 1.6, 6] });
  return e;
}

/** A client: its engine takes the stream's events as the client app does (program, then the steps). */
function play(e: Engine, evs: StreamEvent[], text: string): void {
  const s = e.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const ev of evs) {
    if (ev.t === 'program') e.learnProgram(ev.body);
    else if (ev.t === 'step') e.append(s, ev.step, ev.res);
  }
  e.seal(s);
}

function settle(e: Engine, limit = 30): void {
  for (let t = 0; e.busy && t < limit; t += STEP_S) e.step();
}

describe('the ladder on the mock (§4.1, §8.4 1e)', () => {
  it('writes a rain dance once (rung 4), then serves it from the cache (rung 1) in well under 0.1 s', async () => {
    const { app, db } = server({ router: false });
    const client = engineOf([labThing('man_1', 'man', [0, 0, 0]), labThing('woman_1', 'woman', [3, 0, 0])]);
    const ctx = compactWorld(client, undefined, 40);
    // first time: the command LLM calls rain_dance, the ladder climbs to a program job
    const first = await post(app, 'the man does a rain dance', ctx);
    const steps1 = stepsOf(first.evs);
    // the actor thinks while the job runs, then the call pinned to the written program
    expect(steps1[0]).toMatchObject({ op: 'par', do: [{ op: 'anim', id: 'man_1', name: 'think' }, { op: 'say', id: 'man_1' }] });
    const call = steps1.find((s) => s.op === 'call') as Extract<Program['steps'][number], { op: 'call' }>;
    expect(call).toMatchObject({ op: 'call', verb: 'rain_dance', roles: { self: 'man_1' } });
    const sent = programsOf(first.evs);
    expect(sent).toHaveLength(1);
    expect(call.prog).toBe(sent[0].hash);
    expect(sent[0].body).toEqual(MOCK_RAIN_DANCE);
    // stored with its key, its validation on every subject, and the job's tokens
    const stored = db.getProgram(sent[0].hash)!;
    expect(stored).toMatchObject({ verb: 'rain_dance', source: 'llm', contract: CONTRACT, retired: false });
    const subjects = db.validationsOf(sent[0].hash);
    expect(subjects.length).toBeGreaterThanOrEqual(5);
    expect(subjects.every((v) => v.ok)).toBe(true);
    expect(subjects.map((v) => v.subject)).toEqual(expect.arrayContaining(['man', 'man~mirrored', 'man~renamed', 'man~reproportioned']));
    const jobs = db.jobs('program');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ state: 'done', attempts: 1 });
    expect(jobs[0].tokens_in).toBeGreaterThan(1000);
    expect(jobs[0].tokens_out).toBeGreaterThan(50);

    // the second time, for the woman (the same key: both bipeds), it comes from the cache
    const ladder = new Ladder({ db, provider: new MockProvider(0) });
    const engine = requestEngine(factsOf(ctx), ctx.player.pos);
    ladder.fast({ verb: 'rain_dance', roles: { self: 'woman_1' }, engine }); // warm the read-set memo
    const t0 = performance.now();
    const hit = await ladder.resolve({ verb: 'rain_dance', roles: { self: 'woman_1' }, engine });
    const ms = performance.now() - t0;
    expect(hit).toMatchObject({ ok: true, rung: 1, verb: 'rain_dance', hash: sent[0].hash });
    expect(ms).toBeLessThan(100);
    // and through the command route: no job, no thinking, the call pinned and its program sent
    const second = await post(app, 'the woman does a rain dance', ctx);
    expect(stepsOf(second.evs)).toEqual([{ op: 'call', verb: 'rain_dance', roles: { self: 'woman_1' }, prog: sent[0].hash }]);
    expect(programsOf(second.evs).map((p) => p.hash)).toEqual([sent[0].hash]);
    expect(db.jobs('program')).toHaveLength(1);
  });

  it('plays the written program on a second engine, which learns it from the stream first (§4.8)', async () => {
    const { app } = server({ router: false });
    const ents = () => [labThing('man_1', 'man', [0, 0, 0])];
    const writer = engineOf(ents());
    const { evs } = await post(app, 'the man does a rain dance', compactWorld(writer, undefined, 40));
    // a second client, which has never seen the program
    const other = engineOf(ents());
    other.startLog(new CommandLog());
    const warns: string[] = [];
    const seen: string[] = [];
    other.on((ev) => {
      if (ev.type === 'warn') warns.push(`${ev.code}: ${ev.msg}`);
      if (ev.type === 'anim' && ev.id === 'man_1') seen.push(ev.name);
      if (ev.type === 'effect' && ev.id === 'man_1') seen.push(`effect ${ev.name}`);
    });
    expect(other.programs.byHash(programsOf(evs)[0].hash)).toBeUndefined();
    play(other, evs, 'the man does a rain dance');
    settle(other);
    expect(warns).toEqual([]);
    expect(seen).toEqual(expect.arrayContaining(['think', 'dance', 'arms_up', 'effect rain']));
    // the log holds the program, so a replay learns it at the same tick and plays the same
    const log = CommandLog.from(other.log!.toJSON());
    expect(log.entries.some((x) => x.type === 'program')).toBe(true);
    const w: World = { slug: 'lab', rev: 1, player: { pos: [0, 1.6, 6], yaw: 0, pitch: 0 }, entities: ents(), createdAt: 0, seed: 7 };
    const again = replay(w, log, { idle: false });
    expect(again.programs.byHash(programsOf(evs)[0].hash)).toBeDefined();
    // without the program event, the pinned call cannot bind
    const bare = engineOf(ents());
    const bareWarns: string[] = [];
    bare.on((ev) => ev.type === 'warn' && bareWarns.push(ev.code));
    play(bare, evs.filter((e) => e.t !== 'program'), 'x');
    settle(bare);
    expect(bareWarns).toContain('BIND_FAILED');
  });

  it('routes "the dog eats the toast" without the LLM, starting in under 0.1 s', async () => {
    const { app, db } = server();
    const client = engineOf([labThing('dog_1', 'dog', [0, 0, 0]), labThing('toast_1', 'toast', [0, 0, -1.5]), labThing('man_1', 'man', [3, 0, 0])]);
    const ctx = compactWorld(client, undefined, 40);
    await post(app, 'the man waves', ctx); // warm up (figures, the server's caches)
    const r = await post(app, 'the dog eats the toast', ctx);
    expect(r.evs[0]).toMatchObject({ t: 'meta', model: 'router' });
    expect(stepsOf(r.evs)).toEqual([{ op: 'call', verb: 'eat', roles: { self: 'dog_1', item: 'toast_1' } }]);
    expect(r.firstStepMs).toBeGreaterThan(0);
    expect(r.firstStepMs).toBeLessThan(100);
    // no command LLM: no tokens on the router's row
    const row = db.commandCosts().at(-1)!;
    expect(row).toMatchObject({ text: 'the dog eats the toast', model: 'router', tokens_in: 0, tokens_out: 0, cost_usd: 0 });
    // and it plays: the dog takes the toast in its mouth
    play(client, r.evs, 'the dog eats the toast');
    settle(client);
    expect(client.world.has('toast_1')).toBe(false);
  });

  it('routes a cached verb phrase once it is written: the rain dance comes back through the router with no LLM', async () => {
    const { app } = server();
    const client = engineOf([labThing('man_1', 'man', [0, 0, 0]), labThing('girl_1', 'girl', [3, 0, 0])]);
    const ctx = compactWorld(client, undefined, 40);
    const first = await post(app, 'the man does a rain dance', ctx);
    expect(first.evs[0]).toMatchObject({ t: 'meta', model: 'mock' });
    const again = await post(app, 'the girl does a rain dance', ctx);
    expect(again.evs[0]).toMatchObject({ t: 'meta', model: 'router' });
    expect(stepsOf(again.evs)).toEqual([{ op: 'call', verb: 'rain_dance', roles: { self: 'girl_1' }, prog: programsOf(first.evs)[0].hash }]);
    expect(again.firstStepMs).toBeLessThan(100);
  });

  it('turns a call nothing resolves into the actor saying so, and records the failed job', async () => {
    const { app, db } = server({ router: false });
    const ctx = compactWorld(engineOf([labThing('man_1', 'man', [0, 0, 0])]), undefined, 40);
    const r = await post(app, 'the man does a glorp', ctx);
    const steps = stepsOf(r.evs);
    expect(steps.at(-1)).toEqual({ op: 'say', id: 'man_1', text: "I don't know how to glorp.", dur: 2 });
    expect(r.evs.some((e) => e.t === 'error' && e.msg.includes('STREAMED_ONLY'))).toBe(true);
    expect(db.jobs('program')[0]).toMatchObject({ state: 'failed', attempts: 2 });
  });
});

/** A stand-in embedder: fixed vectors per phrase (no network). */
function fakeEmbedder(table: Record<string, number[]>): Embedder & { calls: number } {
  return {
    name: 'fake',
    calls: 0,
    async embed(texts: string[]) {
      this.calls++;
      return { vecs: texts.map((t) => unit(table[t] ?? [0, 0, 1])), usage: { tokensIn: texts.length * 3, tokensOut: 0 } };
    },
  };
}

describe('rungs 2 and 3: embeddings and Jev (§4.1)', () => {
  const man = () => requestEngine([{ id: 'man_1', word: 'man', kind: 'human', pos: [0, 0, 0] }]);
  const near = Math.sqrt(1 - 0.85 * 0.85);

  it('takes the nearest cached phrase at cosine >= 0.92, then has it under the new verb at rung 1', async () => {
    const embedder = fakeEmbedder({ 'rain dance': [1, 0, 0], 'rain ritual': [1, 0.1, 0] });
    const db = new Db(':memory:');
    const ladder = new Ladder({ db, provider: new MockProvider(0), embedder });
    const wrote = await ladder.resolve({ verb: 'rain_dance', roles: { self: 'man_1' }, engine: man() });
    expect(wrote).toMatchObject({ ok: true, rung: 4 });
    const r2 = await ladder.resolve({ verb: 'rain_ritual', roles: { self: 'man_1' }, engine: man() });
    expect(r2).toMatchObject({ ok: true, rung: 2, verb: 'rain_dance', hash: wrote.hash });
    const r1 = await ladder.resolve({ verb: 'rain_ritual', roles: { self: 'man_1' }, engine: man() });
    expect(r1).toMatchObject({ ok: true, rung: 1, verb: 'rain_dance', hash: wrote.hash });
    expect(db.jobs('program')).toHaveLength(1);
  });

  it('asks Jev among near misses (cosine 0.80-0.92) when it is configured, and writes a program when it says no', async () => {
    const table = { 'rain dance': [1, 0, 0], 'sky prayer': [0.85, near, 0] };
    for (const [p, rung] of [
      [0.9, 3],
      [0.2, 4],
    ] as const) {
      const db = new Db(':memory:');
      const asked: string[] = [];
      const jev = { ask: async (_s: Record<string, unknown>, q: Record<string, string>) => (asked.push(...Object.values(q)), { c0: p }) };
      const ladder = new Ladder({ db, provider: new MockProvider(0), embedder: fakeEmbedder(table), jev });
      await ladder.resolve({ verb: 'rain_dance', roles: { self: 'man_1' }, engine: man() });
      const r = await ladder.resolve({ verb: 'sky_prayer', roles: { self: 'man_1' }, engine: man() });
      expect(asked).toEqual(['Is "rain dance" a good way to act out "sky prayer"?']);
      expect(r).toMatchObject({ ok: true, rung, verb: rung === 3 ? 'rain_dance' : 'sky_prayer' });
    }
  });

  it('skips rung 2 with no embedder, and when the embedding call fails: never a lexical match', async () => {
    const failing: Embedder = { name: 'down', embed: async () => Promise.reject(new Error('503')) };
    for (const embedder of [null, failing]) {
      const db = new Db(':memory:');
      const ladder = new Ladder({ db, provider: new MockProvider(0), embedder });
      await ladder.resolve({ verb: 'rain_dance', roles: { self: 'man_1' }, engine: man() });
      // "raindance" is a space off, but only a program job answers it
      const r = await ladder.resolve({ verb: 'raindance', roles: { self: 'man_1' }, engine: man() });
      expect(r).toMatchObject({ ok: true, rung: 4, verb: 'raindance' });
    }
  });
});

describe('validation (§4.4)', () => {
  const callables = (verb: string) => LIBRARY.filter((p) => p.verb === verb);

  it('passes the rain dance on the requester, its peers and the three fuzz variants', () => {
    const { program, report } = validateProgram(MOCK_RAIN_DANCE, { cast: { self: { word: 'man' } }, peers: [{ word: 'woman' }, { word: 'boy' }], callables });
    expect(report.issues).toEqual([]);
    expect(program).not.toBeNull();
    expect(report.subjects.map((s) => s.subject)).toEqual(['man', 'woman', 'boy', 'man~reproportioned', 'man~mirrored', 'man~renamed']);
  });

  it('rejects a bad program with a report, and the job accepts it after the repair turn', async () => {
    const bad = {
      v: 2,
      class: 'shared',
      verb: 'moonwalk',
      roles: { self: { rig: ['biped'] } },
      steps: [
        { op: 'pose', id: 'self', part: 'self.armR', rot: [0, 0, 40] },
        { op: 'move', id: 'self', to: { anchor: 'self@seat' } },
      ],
    };
    const { program, report } = validateProgram(bad, { cast: { self: { word: 'man' } }, callables });
    expect(program).toBeNull();
    expect(report.stage).toBe('static');
    expect(report.issues.map((i) => i.code)).toEqual(['NAME_IN_SHARED', 'BIND_FAILED']);
    expect(report.anchors.self).toEqual(expect.arrayContaining(['handR(hand)', 'brow(face)']));
    // the mock writes that program first, then a good one when given the report
    const db = new Db(':memory:');
    const ladder = new Ladder({ db, provider: new MockProvider(0) });
    const engine = requestEngine([{ id: 'man_1', word: 'man', kind: 'human', pos: [0, 0, 0] }]);
    const res = await ladder.resolve({ verb: 'moonwalk', roles: { self: 'man_1' }, engine });
    expect(res).toMatchObject({ ok: true, rung: 4, verb: 'moonwalk' });
    expect(db.jobs('program')[0]).toMatchObject({ state: 'done', attempts: 2 });
    expect(dryBind(engine, res.program!, { self: 'man_1' })).toBeNull();
  });

  it('fails a program whose simulation warns, on the subject it fails on', () => {
    // a quadruped's clip on a person: NO_CLIP when it plays
    const prog = { v: 2, class: 'shared', verb: 'graze_about', roles: { self: { rig: ['biped'] } }, steps: [{ op: 'anim', id: 'self', name: 'graze' }] };
    const { report } = validateProgram(prog, { cast: { self: { word: 'man' } }, callables, fuzz: false });
    expect(report.ok).toBe(false);
    expect(report.stage).toBe('simulate');
    expect(report.issues[0]).toMatchObject({ subject: 'man', code: 'NO_CLIP' });
  });

  it('checks a postcondition from the verb: a rain that never falls fails', () => {
    const prog = { v: 2, class: 'shared', verb: 'rain_song', roles: { self: { rig: ['biped'] } }, steps: [{ op: 'say', id: 'self', text: 'la la la' }] };
    const { report } = validateProgram(prog, { cast: { self: { word: 'man' } }, callables, fuzz: false });
    expect(report.issues).toEqual([{ subject: 'man', code: 'POSTCONDITION', msg: 'rain: no rain effect played' }]);
  });

  it('passes the static checks on the verb library, but for push (which reads a chest it does not need)', () => {
    const failing = LIBRARY.filter((p) => staticCheck(p, callables).length).map((p) => p.verb);
    expect(failing).toEqual(['push']);
  });
});

describe('cost counting (§4.3)', () => {
  it('writes tokens and cost on every command and job', async () => {
    const { app, db } = server({ router: false });
    const ctx = compactWorld(engineOf([labThing('man_1', 'man', [0, 0, 0])]), undefined, 40);
    await post(app, 'the man does a rain dance', ctx);
    const cmd = db.commandCosts().at(-1)!;
    expect(cmd.model).toBe('mock');
    expect(cmd.tokens_in).toBeGreaterThan(1000);
    expect(cmd.tokens_out).toBeGreaterThan(5);
    // the mock has no price
    expect(cmd.cost_usd).toBe(0);
    // the helper for other jobs (generated models): priced at the model's rates
    const a = recordUsage(db, { kind: 'model', key: 'segway', tokensIn: 1_000_000, tokensOut: 1_000_000, model: 'grok-4-1-fast-non-reasoning' });
    expect(a.costUsd).toBeCloseTo(0.7, 6);
    recordUsage(db, { kind: 'model', key: 'segway', tokensIn: 10, tokensOut: 20, model: 'grok-4-1-fast-non-reasoning', jobId: a.jobId });
    expect(db.job(a.jobId)).toMatchObject({ kind: 'model', key: 'segway', tokens_in: 1_000_010, tokens_out: 1_000_020 });
  });

  it('tells a client on another contract to reload (§4.8)', async () => {
    const { app } = server();
    const res = await app.request('/api/worlds/w1/command', { method: 'POST', body: JSON.stringify({ command: 'hello', context: { player: { pos: [0, 0, 0], yaw: 0 }, entities: [] }, contract: CONTRACT + 1 }), headers: { 'content-type': 'application/json' } });
    const evs = (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as StreamEvent);
    expect(evs).toEqual([{ t: 'meta', commandId: expect.any(String), model: 'mock', contract: CONTRACT }, { t: 'error', msg: 'reload' }, { t: 'done', steps: 0, reason: 'contract' }]);
  });

  it('drops programs stored under another contract at start, and stores the builtins from source', () => {
    const db = new Db(':memory:');
    db.putProgram({ hash: 'abcdabcdabcdabcd', verb: 'old_dance', cls: 'shared', contract: CONTRACT - 1, body: {}, source: 'llm' });
    db.putProgramKey('old_dance|self=rig:biped', 'abcdabcdabcdabcd');
    const dropped = db.syncPrograms(CONTRACT, LIBRARY.map((p) => ({ hash: programHash(p), verb: p.verb, cls: p.class, body: p })));
    expect(dropped).toBe(1);
    expect(db.getProgram('abcdabcdabcdabcd')).toBeNull();
    expect(db.programsForKey('old_dance|self=rig:biped', CONTRACT)).toEqual([]);
    expect(db.getProgram(programHash(LIBRARY[0]))).toMatchObject({ source: 'builtin', verb: LIBRARY[0].verb });
  });
});
