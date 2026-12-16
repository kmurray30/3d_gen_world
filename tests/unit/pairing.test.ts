/**
 * The pairing harness's pieces (design §8.4, 1f): the Wilson bound and the pass line (372 of 400 passes, 371 does
 * not), the population (only ok offers, people and animals as actors) and seeded sampling, and one triple played
 * in the lab with its trace.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { libraryResolver, neededFor, playTriple, population, sampleTriples, setCast, wilson, PASS_LOWER_BOUND, type Population } from '../../src/server/gen/pairing';
import { labEngine, labThing, strictly } from '../../src/shared/engine/lab';
import { queryOffers } from '../../src/shared/engine/offers';
import { getFigure } from '../../src/shared/figure/items';

describe('pairing: the Wilson bound', () => {
  it('puts 372 of 400 at a lower bound of 0.90 and 371 just under it', () => {
    // exactly: 372/400 -> 0.90069..., 371/400 -> 0.89782... (z = 1.96)
    expect(wilson(372, 400).lo).toBeGreaterThanOrEqual(PASS_LOWER_BOUND);
    expect(wilson(372, 400).lo).toBeCloseTo(0.9007, 4);
    expect(wilson(371, 400).lo).toBeLessThan(PASS_LOWER_BOUND);
    expect(wilson(371, 400).lo).toBeCloseTo(0.8978, 4);
    expect(neededFor(400)).toBe(372);
    // §4.5's numbers come out of the same formula: three downs of three have an upper bound of 0.56
    expect(wilson(0, 3).hi).toBeCloseTo(0.5615, 3);
    expect(wilson(3, 3).lo).toBeCloseTo(0.4385, 3);
    expect(wilson(0, 0)).toEqual({ lo: 0, hi: 1 });
  });
});

describe('pairing: the population and sampling', () => {
  let pop: Population;
  beforeAll(() => {
    pop = population();
  });

  it('takes the set people and animals as actors and every code-drawn set word as a target', () => {
    const { actors, targets } = setCast();
    expect(actors).toContain('man');
    expect(actors).toContain('dog');
    expect(actors).not.toContain('toaster');
    expect(targets).toContain('toaster');
    for (const a of actors) expect(getFigure(a)!.rig).not.toBe('prop');
    expect(pop.pairs).toBe(actors.length * targets.length);
    expect(pop.okPairs).toBeGreaterThan(100);
    expect(pop.okOffers).toBeGreaterThanOrEqual(pop.okPairs);
  });

  it('samples the same triples for a seed, others for another seed', () => {
    const a = sampleTriples(pop, 60, 5);
    const b = sampleTriples(pop, 60, 5);
    const c = sampleTriples(pop, 60, 6);
    expect(a).toEqual(b);
    expect(a.map((t) => `${t.actor}|${t.verb}|${t.target}`)).not.toEqual(c.map((t) => `${t.actor}|${t.verb}|${t.target}`));
    expect(a.map((t) => t.i)).toEqual(a.map((_, i) => i));
    // distinct while there are enough
    expect(new Set(a.map((t) => `${t.actor}|${t.verb}|${t.target}|${JSON.stringify(t.roles)}`)).size).toBe(60);
  });

  it('samples only offers that queryOffers says are ok for that actor and target', () => {
    for (const t of sampleTriples(pop, 40, 11)) {
      const engine = labEngine([labThing('A', t.actor, [0, 0, 0]), labThing('T', t.target, [0, 0, 6])]);
      const ok = strictly(() => queryOffers(engine, 'A', { target: 'T' }).filter((o) => o.ok));
      const match = ok.find((o) => o.verb === t.verb);
      expect(match, `${t.actor} ${t.verb} ${t.target}`).toBeDefined();
      // the offer's roles, as actor and target
      expect(Object.fromEntries(Object.entries(match!.roles).map(([r, id]) => [r, id === 'A' ? 'actor' : 'target']))).toEqual(t.roles);
    }
  });

  it('never samples a pair with no ok offer', () => {
    const pairs = new Set(pop.table.map((p) => `${p.actor}|${p.target}`));
    for (const t of sampleTriples(pop, 200, 2)) expect(pairs.has(`${t.actor}|${t.target}`)).toBe(true);
  });
});

describe('pairing: playing a triple', () => {
  it('seats a man on a chair at rung 0 with a trace of what moved', () => {
    const p = playTriple({ actor: 'man', verb: 'sit', target: 'chair', roles: { self: 'actor', target: 'target' } }, libraryResolver);
    expect(p.rung).toBe(0);
    expect(p.ran).toBe(true);
    expect(p.completed).toBe(true);
    expect(p.strict).toEqual([]);
    expect(p.trace.some((l) => /the man moved .* and is now on the chair/.test(l))).toBe(true);
  });

  it('records a resolver with no program as a strict failure, and a stubbed program as rung 1', () => {
    const none = playTriple({ actor: 'man', verb: 'sit', target: 'chair', roles: { self: 'actor', target: 'target' } }, () => ({ error: 'nothing here' }));
    expect(none.strict).toEqual(['NO_PROGRAM']);
    expect(none.error).toBe('nothing here');
    const hop = playTriple({ actor: 'dog', verb: 'wiggle', target: 'chair', roles: { self: 'actor' } }, () => ({
      rung: 1,
      program: { v: 2, class: 'shared', verb: 'wiggle', roles: { self: {} }, steps: [{ op: 'say', id: 'self', text: 'Wiggle!', dur: 1 }] },
    }));
    expect(hop.rung).toBe(1);
    expect(hop.strict).toEqual([]);
    expect(hop.trace).toContain('the dog says "Wiggle!"');
  });
});
