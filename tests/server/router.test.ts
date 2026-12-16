/**
 * The command router (design §4.1, decision 14): "subject verb [object]" commands whose things each name one
 * thing in the world line, with a library or cached verb, become one `call` with no LLM, in under 0.1 s; anything
 * else falls through to the LLM.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Db } from '../../src/server/db';
import { MockProvider } from '../../src/server/llm/provider';
import { Ladder } from '../../src/server/gen/ladder';
import { Router, parses, stem, verbNames } from '../../src/server/gen/router';
import { compactWorld } from '../../src/client/net/api';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { factsOf, requestEngine } from '../../src/server/gen/world';

const client = labEngine(
  [
    labThing('dog_1', 'dog', [0, 0, 0]),
    labThing('toast_1', 'toast', [0, 0, -1.5]),
    labThing('man_1', 'man', [3, 0, 0]),
    labThing('chair_1', 'chair', [3, 0, -2]),
    labThing('ball_1', 'tennis ball', [2, 0, -1]),
    labThing('woman_1', 'woman', [-3, 0, 0]),
    labThing('woman_2', 'woman', [-5, 0, 0]),
    labThing('cheese_1', 'cheese', [1, 0.8, 3]),
  ],
  { player: [0, 1.6, 6] },
);
const ctx = compactWorld(client, undefined, 40);

describe('the router grammar', () => {
  it('stems verbs and names verb phrases', () => {
    expect(['eats', 'carries', 'catches', 'sits', 'dances', 'goes', 'kiss', 'wave'].map(stem)).toEqual(['eat', 'carry', 'catch', 'sit', 'dance', 'go', 'kiss', 'wave']);
    expect(verbNames(['picks', 'up'])).toEqual(['pick_up', 'pick']);
    expect(verbNames(['does', 'a', 'rain', 'dance'])).toEqual(['rain_dance']);
    expect(verbNames(['does', 'a', 'rain-dance'])).toEqual(['rain_dance']);
    expect(verbNames(['sits', 'on'])).toEqual(['sit_on', 'sit']);
  });

  it('reads subject, verb and object, with determiners and prepositions', () => {
    expect(parses('The dog eats the toast.')).toContainEqual({ subject: 'dog', verbs: ['eat'], object: 'toast' });
    expect(parses('the man sits on the chair')).toContainEqual({ subject: 'man', verbs: ['sit_on', 'sit'], object: 'chair' });
    expect(parses('the man waves!')).toContainEqual({ subject: 'man', verbs: ['wave'] });
    expect(parses('the dog eats the toast and then sleeps')).toEqual([]);
    expect(parses('dance')).toEqual([]);
  });
});

describe('routing (§4.1)', () => {
  const db = new Db(':memory:');
  const ladder = new Ladder({ db, provider: new MockProvider(0) });
  const router = new Router(ladder);
  // warm up: figures and anchors are built once per process
  router.route('the dog eats the toast', ctx);

  const hits: Array<[string, object]> = [
    ['the dog eats the toast', { op: 'call', verb: 'eat', roles: { self: 'dog_1', item: 'toast_1' } }],
    ['The dog eats the toast.', { op: 'call', verb: 'eat', roles: { self: 'dog_1', item: 'toast_1' } }],
    ['dog_1 eats toast_1', { op: 'call', verb: 'eat', roles: { self: 'dog_1', item: 'toast_1' } }],
    ['the man sits on the chair', { op: 'call', verb: 'sit', roles: { self: 'man_1', target: 'chair_1' } }],
    ['the man picks up the tennis ball', { op: 'call', verb: 'pick_up', roles: { self: 'man_1', item: 'ball_1' } }],
    ['the man waves', { op: 'call', verb: 'wave', roles: { self: 'man_1' } }],
    ['the man dances', { op: 'call', verb: 'dance', roles: { self: 'man_1' } }],
    // "I" is the player, whose body the client's engine moves (engine/body.ts); a person stands in for it here
    ['I pick up the cheese', { op: 'call', verb: 'pick_up', roles: { self: 'player', item: 'cheese_1' } }],
    ['i sit on the chair', { op: 'call', verb: 'sit', roles: { self: 'player', target: 'chair_1' } }],
    ['I eat the toast.', { op: 'call', verb: 'eat', roles: { self: 'player', item: 'toast_1' } }],
    ['me waves', { op: 'call', verb: 'wave', roles: { self: 'player' } }],
  ];
  for (const [text, step] of hits) {
    it(`routes "${text}" in under 0.1 s`, () => {
      const t0 = performance.now();
      const r = router.route(text, ctx);
      const ms = performance.now() - t0;
      expect(r?.step).toEqual(step);
      expect(r?.resolution.rung).toBe(0);
      expect(ms).toBeLessThan(100);
    });
  }

  const misses: Array<[string, string]> = [
    ['the dog eats the toast and then sleeps', 'more than one clause'],
    ['a dog walks up to me', '"me" is no thing in the world'],
    ['the cat eats the toast', 'no cat in the world'],
    ['the woman waves', 'two women'],
    ['the man juggles', 'no such verb in the library or the cache'],
    ['you pick up the cheese', '"you" is not the player'],
    ['I eat the chair', 'a chair is not edible, for the player either'],
    ['the toast eats the dog', 'toast has no mouth: no eat program binds'],
    ['the man eats the chair', 'a chair is not edible'],
    ['make it rain', 'no subject'],
    ['the man does a rain dance', 'not written yet'],
  ];
  for (const [text, why] of misses) {
    it(`falls through to the LLM: "${text}" (${why})`, () => {
      const t0 = performance.now();
      expect(router.route(text, ctx)).toBeNull();
      expect(performance.now() - t0).toBeLessThan(100);
    });
  }

  it('routes a cached verb phrase once the ladder has written it (rung 1), with its program to send', async () => {
    const engine = requestEngine(factsOf(ctx), ctx.player.pos);
    const written = await ladder.resolve({ verb: 'rain_dance', roles: { self: 'man_1' }, engine });
    expect(written).toMatchObject({ ok: true, rung: 4 });
    const t0 = performance.now();
    const r = router.route('the man does a rain dance', ctx);
    expect(performance.now() - t0).toBeLessThan(100);
    expect(r?.step).toEqual({ op: 'call', verb: 'rain_dance', roles: { self: 'man_1' }, prog: written.hash });
    expect(r?.resolution.rung).toBe(1);
    expect(r?.programs.map((p) => p.hash)).toEqual([written.hash]);
    // a dog is another key (another body plan): not cached for it, so the LLM gets it
    expect(router.route('the dog does a rain dance', ctx)).toBeNull();
  });
});
