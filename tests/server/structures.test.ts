import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { MockProvider } from '../../src/server/llm/provider';
import { CachedClassifier, HeuristicClassifier, JevClassifier, readProbability, type StructureClassifier } from '../../src/server/llm/classify';
import { CommandValidator } from '../../src/server/llm/validate';
import { StructureResolver } from '../../src/server/structures';
import { Vocab } from '../../src/server/vocab';
import { Db } from '../../src/server/db';
import type { StreamEvent } from '../../src/shared/schema';
import type { Validated } from '../../src/server/llm/validate';
import type { Structure } from '../../src/shared/structure/types';
import type { World } from '../../src/shared/types';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const context = { player: { pos: [0, 0, 0] as [number, number, number], yaw: 0 }, entities: [] };

/** The structure the server built for a streamed build (or a set with params), by the id it builds. */
const built = (r: Validated): Structure => {
  const id = r.step?.op === 'build' ? r.step.ref : r.step?.op === 'set' ? r.step.id : '';
  return r.res!.structures![id].structure;
};

describe('heuristic classifier', () => {
  const h = new HeuristicClassifier();
  it('knows buildings from toys', async () => {
    expect(await h.isStructure('fire station')).toBe(true);
    expect(await h.isStructure('doll house')).toBe(false);
    expect(await h.isStructure('dollhouse')).toBe(false);
    expect(await h.isStructure('birdhouse')).toBe(false);
    expect(await h.isStructure('post office')).toBe(true);
    expect(await h.isStructure('bakery')).toBe(true);
    expect(await h.isStructure('banana')).toBeNull();
  });
});

describe('jev classifier', () => {
  it('reads probabilities from the likely response shapes', () => {
    expect(readProbability({ answers: { structure: 0.91 } }, 'structure')).toBe(0.91);
    expect(readProbability({ answers: { structure: { probability: 0.2 } } }, 'structure')).toBe(0.2);
    expect(readProbability({ structure: { answer: false, confidence: 0.8 } }, 'structure')).toBeCloseTo(0.2);
    expect(readProbability({ results: { structure: { value: true, confidence: 0.7 } } }, 'structure')).toBeCloseTo(0.7);
    expect(readProbability({ nope: 1 }, 'structure')).toBeNull();
  });

  it('posts a noul question with a bearer token and falls back to the heuristic on failure', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as Record<string, unknown>;
      calls.push({ url: String(url), body, auth: (init?.headers as Record<string, string>).authorization });
      if ((body.state as { word: string }).word.includes('boom')) return new Response('nope', { status: 500 });
      return new Response(JSON.stringify({ answers: { structure: (body.state as { word: string }).word === 'fire station' ? 0.93 : 0.04 } }), { status: 200 });
    }) as typeof fetch;
    const jev = new JevClassifier({ apiKey: 'k', fetchFn });
    const c = new CachedClassifier(jev, new HeuristicClassifier());
    expect(await c.isStructure('fire station')).toBe(true);
    expect(await c.isStructure('doll house')).toBe(false);
    expect(await c.isStructure('boom bakery')).toBe(true); // jev said 500 -> heuristic
    expect(await c.isStructure('fire station')).toBe(true); // cached
    expect(calls.length).toBe(3);
    expect(calls[0].url).toContain('api.typesafe.ai');
    expect(calls[0].auth).toBe('Bearer k');
    expect(calls[0].body.model).toBe('jev-latest');
    expect((calls[0].body.questions as Record<string, { type: string }>).structure.type).toBe('noul');
  });
});

describe('typed commands', () => {
  it('a number out of range drops the step with its path: v2 never clamps (§3)', async () => {
    const v = new CommandValidator(vocab, { ...context, entities: [{ id: 'd', word: 'dog', kind: 'animal', pos: [0, 0, 0], h: 0.6, state: {} }] });
    const r = await v.handle({ op: 'pose', id: 'd', part: 'd%tail', rot: [0, 5000, 0] });
    expect(r.step).toBeUndefined();
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/^invalid step \(pose\): rot\.1: /);
    const ok = await v.handle({ op: 'pose', id: 'd', part: 'd%tail', rot: [0, 50, 0] });
    expect(ok.errors).toEqual([]);
    expect(ok.step?.op).toBe('pose');
  });
});

describe('structure routing', () => {
  const resolver = new StructureResolver(vocab, new HeuristicClassifier());

  it('spawns of building words become builds; drawings stay cutouts; novel buildings get a sign', async () => {
    const v = new CommandValidator(vocab, context, resolver);
    const house = await v.handle({ op: 'spawn', ref: 'h', word: 'house', at: { rel: 'front' } });
    expect(house.step).toMatchObject({ op: 'build', ref: 'h_1', word: 'house' });
    expect(built(house).gen).toBe('house');
    const dog = await v.handle({ op: 'spawn', ref: 'd', word: 'dog', at: { rel: 'front' } });
    expect(dog.step?.op).toBe('spawn');
    const station = await v.handle({ op: 'spawn', ref: 's', word: 'fire station', at: { rel: 'front' } });
    expect(station.step?.op).toBe('build');
    const st = built(station);
    expect(st.gen).toBe('house');
    expect(st.parts.some((p) => p.t === 'decal' && p.text === 'FIRE STATION')).toBe(true);
    const doll = await v.handle({ op: 'spawn', ref: 'x', word: 'doll house', at: { rel: 'front' } });
    expect(doll.step?.op).toBe('spawn');
    // later steps can refer to the built thing
    const fire = await v.handle({ op: 'effect', name: 'fire', id: 'h', loop: true });
    expect(fire.step).toMatchObject({ op: 'effect', id: 'h_1' });
  });

  it('street props are built from shapes, in the colour asked for; detailed things stay drawn', async () => {
    const v = new CommandValidator(vocab, context, resolver);
    const fountain = await v.handle({ op: 'spawn', ref: 'f', word: 'fountain', at: { rel: 'front' } });
    expect(built(fountain).gen).toBe('fountain');
    const lamp = await v.handle({ op: 'spawn', ref: 'l', word: 'lamp posts', at: { rel: 'front' } });
    expect(built(lamp).gen).toBe('lamppost');
    const mail = await v.handle({ op: 'spawn', ref: 'm', word: 'red mailbox', at: { rel: 'front' } });
    expect(built(mail)).toMatchObject({ gen: 'mailbox', params: { color: '#e8493b' } });
    const well = await v.handle({ op: 'spawn', ref: 'w', word: 'old stone well', at: { rel: 'front' } });
    expect(built(well).gen).toBe('well');
    for (const word of ['chocolate fountain', 'scarecrow', 'statue', 'flower']) {
      const r = await v.handle({ op: 'spawn', ref: word.replace(' ', '_'), word, at: { rel: 'front' } });
      expect(r.step?.op, word).toBe('spawn');
    }
    const pink = await v.handle({ op: 'build', ref: 'p', word: 'fountain', at: { rel: 'front' }, gen: 'fountain', params: { color: 'pink', tiers: 2 } });
    expect(built(pink).params).toMatchObject({ color: '#f7a4c0', tiers: 2 });
    // the client gets the structure beside the step, which keeps only what it places
    expect(pink.step).toEqual({ op: 'build', ref: 'p_1', word: 'fountain', at: { rel: 'front' } });
  });

  it('build runs generators with coerced params and lays out custom parts', async () => {
    const v = new CommandValidator(vocab, context, resolver);
    const r = await v.handle({ op: 'build', ref: 'c', word: 'cottage', at: { rel: 'front' }, params: { color: 'blue', stories: '2', roof: 'HIP' } });
    const s = built(r);
    expect(s.gen).toBe('house');
    expect(s.params.wallColor).toBe('#4e8fd6');
    expect(s.params.stories).toBe(2);
    expect(s.params.roof).toBe('hip');
    const custom = await v.handle({ op: 'build', ref: 't', word: 'teapot house', at: { rel: 'front' }, parts: [{ shape: 'dome', r: 3, h: 3, name: 'pot' }, { shape: 'cylinder', on: 'pot', at: 'right', r: 0.4, h: 2 }] });
    expect(built(custom).gen).toBe('custom');
    expect(built(custom).parts.length).toBe(3);
    const bad = await v.handle({ op: 'build', ref: 'b', word: 'thing', at: { rel: 'front' }, gen: 'spaceship' });
    expect(built(bad).gen).toBe('house'); // unknown gen: a building anyway
  });

  it('the classifier only sees novel words', async () => {
    const asked: string[] = [];
    const spy: StructureClassifier = { name: 'spy', isStructure: async (w) => (asked.push(w), false) };
    const v = new CommandValidator(vocab, context, new StructureResolver(vocab, spy));
    await v.handle({ op: 'spawn', ref: 'a', word: 'dog', at: { rel: 'front' } });
    await v.handle({ op: 'spawn', ref: 'b', word: 'house', at: { rel: 'front' } });
    await v.handle({ op: 'spawn', ref: 'c', word: 'quantum bakery', at: { rel: 'front' } });
    expect(asked).toEqual(['quantum bakery']);
  });
});

describe('server routes', () => {
  const app = createApp({ vocab, provider: new MockProvider(0), db: new Db(':memory:'), version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });

  it('creates village worlds and resets them to the village', async () => {
    const r = await app.request('/api/worlds?preset=village', { method: 'POST' });
    expect(r.status).toBe(201);
    const { slug, world } = (await r.json()) as { slug: string; world: World };
    expect(world.preset).toBe('village');
    const gens = world.entities.filter((e) => e.structure).map((e) => e.structure!.gen);
    expect(gens).toContain('lighthouse');
    expect(gens).toContain('bunker');
    // decals resolved against the vocabulary: doors and windows are real sprites
    const house = world.entities.find((e) => e.structure?.gen === 'house')!;
    expect(house.structure!.parts.some((p) => p.t === 'decal' && p.sprite.file === 'door.webp')).toBe(true);
    const reset = await app.request(`/api/worlds/${slug}/reset`, { method: 'POST' });
    expect(((await reset.json()) as { world: World }).world.preset).toBe('village');
    const bad = await app.request('/api/worlds?preset=moon', { method: 'POST' });
    expect(bad.status).toBe(400);
    const plain = await app.request('/api/worlds', { method: 'POST' });
    expect(((await plain.json()) as { world: World }).world.preset).toBeUndefined();
  });

  it('config carries the avatar and the mock command path builds structures', async () => {
    const cfg = (await (await app.request('/api/config')).json()) as { avatar?: { word: string; sprite: { file: string | null } } };
    expect(cfg.avatar?.word).toBe('boy');
    expect(cfg.avatar?.sprite.file).toBe('boy.webp');
    const res = await app.request('/api/worlds/w1/command', { method: 'POST', body: JSON.stringify({ command: 'build a wizard tower with a crooked hat', context }), headers: { 'content-type': 'application/json' } });
    const evs = (await res.text()).split('\n').filter(Boolean).map((l) => JSON.parse(l) as StreamEvent);
    const build = evs.find((e): e is Extract<StreamEvent, { t: 'step' }> => e.t === 'step' && e.step.op === 'build');
    expect(build?.step).toMatchObject({ op: 'build', ref: 'tower_1' });
    const s = build?.res?.structures?.tower_1?.structure;
    expect(s?.gen).toBe('custom');
    expect(s?.parts.length).toBe(4);
  });
});

describe('changing buildings', () => {
  it('set with params regenerates a building from its recorded parameters (add a story)', async () => {
    const resolver = new StructureResolver(vocab, new HeuristicClassifier());
    const ctx = {
      player: { pos: [0, 0, 0] as [number, number, number], yaw: 0 },
      entities: [
        { id: 'house_1', word: 'house', kind: 'object' as const, pos: [0, 0, 6] as [number, number, number], h: 4, structure: { gen: 'house', params: { stories: 1, w: 5, d: 4, wallMat: 'brick', wallColor: '#c96a4b', roof: 'gable' } } },
        { id: 'dog_1', word: 'dog', kind: 'animal' as const, pos: [1, 0, 2] as [number, number, number], h: 0.6 },
      ],
    };
    const v = new CommandValidator(vocab, ctx, resolver);
    const r = await v.handle({ op: 'set', id: 'house_1', params: { stories: 2 } });
    expect(r.step).toEqual({ op: 'set', id: 'house_1', params: { stories: 2 } });
    const s = built(r);
    expect(s.gen).toBe('house');
    expect(s.params.stories).toBe(2);
    expect(s.params.wallMat).toBe('brick'); // the rest of the house is kept
    expect(s.params.wallColor).toBe('#c96a4b');
    expect(r.errors).toEqual([]);
    const again = await v.handle({ op: 'set', id: 'house_1', params: { stories: 3 } });
    expect(built(again).params.stories).toBe(3);
    // not a building: the params are left out with a warning, the rest of the step stands
    const dog = await v.handle({ op: 'set', id: 'dog_1', params: { stories: 2 }, scale: 1.5 });
    expect(dog.step).toEqual({ op: 'set', id: 'dog_1', scale: 1.5 });
    expect(dog.res).toBeUndefined();
    expect(dog.warns.length).toBe(1);
  });
});
