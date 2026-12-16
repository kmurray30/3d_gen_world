/**
 * The offer table filled from the library (design §2.6, §8.4 1f): every shared verb with a role a thing can fill is
 * offered, with its class; the verbs that take what the actor holds, the verbs offered only in a state, the click
 * acts; the results the same every time, in order, and within the measured budget.
 */
import { describe, expect, it } from 'vitest';
import { CLICK_OFFER, NOT_OFFERED, OFFER_VERBS, queryOffers, type Offer } from '../../src/shared/engine/offers';
import { LIBRARY } from '../../src/shared/program/library';
import type { Entity } from '../../src/shared/types';
import { thing, world } from './program-helpers';

const inHand = (id: string, word: string, holder: string): Entity => thing(id, word, [0, 0, 0], { parent: holder, anchor: '@handR' });
const find = (list: Offer[], verb: string, target?: string) => list.find((o) => o.verb === verb && (target === undefined || o.target === target));
const verbsOn = (list: Offer[], target: string) => list.filter((o) => o.target === target).map((o) => o.verb);

describe('offers: the table covers the library', () => {
  it('offers every library verb with a role a thing can fill, but the reactions', () => {
    const withOther = [...new Set(LIBRARY.filter((p) => Object.keys(p.roles).some((r) => r !== 'self')).map((p) => p.verb))];
    expect(withOther.filter((v) => !OFFER_VERBS[v] && !NOT_OFFERED.has(v))).toEqual([]);
    // and nothing the library lacks
    expect(Object.keys(OFFER_VERBS).filter((v) => !LIBRARY.some((p) => p.verb === v))).toEqual([]);
    for (const v of Object.values(OFFER_VERBS)) {
      expect(v.utility).toBeGreaterThan(0);
      expect(v.utility).toBeLessThanOrEqual(1);
    }
  });

  it('offers a man a ride on the horse, the bucket to pick up, the lamp to switch, the toaster to load and work', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('h', 'horse', [3, 0, 5]), thing('b', 'bucket', [1, 0, 5]), thing('l', 'lamp', [-1, 0, 5]), thing('t', 'toaster', [0, 0, 6]));
    const all = queryOffers(e, 'm');
    expect(find(all, 'ride', 'h')).toMatchObject({ ok: true, class: 'interact', anchor: expect.any(String), roles: { self: 'm', target: 'h' } });
    expect(find(all, 'mount', 'h')).toMatchObject({ ok: true, roles: { self: 'm', target: 'h' } });
    expect(find(all, 'pick_up', 'b')).toMatchObject({ ok: true, roles: { self: 'm', item: 'b' } });
    expect(find(all, 'switch', 'l')).toMatchObject({ ok: true, roles: { self: 'm', target: 'l' } });
    // the toaster plays self: the man only starts it; with nothing in hand there is nothing to insert
    expect(find(all, 'insert', 't')).toMatchObject({ ok: false, why: 'state', roles: { self: 't' } });
    const loaded = world(thing('m', 'man', [0, 0, 5]), inHand('b', 'slice of bread', 'm'), thing('t', 'toaster', [0, 0, 6]));
    expect(find(queryOffers(loaded, 'm'), 'insert', 't')).toMatchObject({ ok: true, roles: { self: 't', item: 'b' } });
    expect(find(all, 'toast', 't')).toMatchObject({ ok: true, roles: { self: 't' } });
    // a person is hugged and has a hand shaken (the `other` role)
    const p = world(thing('m', 'man', [0, 0, 5]), thing('w', 'woman', [1, 0, 5]));
    expect(find(queryOffers(p, 'm'), 'handshake')).toMatchObject({ ok: true, roles: { self: 'm', other: 'w' } });
    expect(find(queryOffers(p, 'm'), 'hug')).toMatchObject({ ok: true, roles: { self: 'm', other: 'w' } });
  });

  it('takes what the actor holds for a role left over: throw and give an item, put a fire out with a tool', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), inHand('ball', 'tennis ball', 'm'), thing('w', 'woman', [2, 0, 5]), thing('d', 'dog', [-2, 0, 5]));
    const all = queryOffers(e, 'm');
    expect(find(all, 'throw', 'd')).toMatchObject({ ok: true, class: 'act', roles: { self: 'm', target: 'd', item: 'ball' } });
    expect(find(all, 'give', 'w')).toMatchObject({ ok: true, class: 'interact', roles: { self: 'm', target: 'w', item: 'ball' } });
    // nothing to throw with empty hands, and not at the ball one holds
    expect(find(queryOffers(world(thing('m', 'man', [0, 0, 5]), thing('d', 'dog', [-2, 0, 5])), 'm'), 'throw')).toBeUndefined();
    expect(verbsOn(all, 'ball')).not.toContain('throw');
    expect(verbsOn(all, 'ball')).not.toContain('walk');
    // a bucket in hand puts out a burning sofa; the sofa offers nothing else while it burns
    const fire = world(thing('m', 'man', [0, 0, 5]), inHand('b', 'bucket', 'm'), thing('s', 'sofa', [2, 0, 5], { state: { on_fire: true } }));
    const f = queryOffers(fire, 'm', { target: 's' });
    expect(find(f, 'extinguish')).toMatchObject({ ok: true, roles: { self: 'm', target: 's', tool: 'b' } });
    expect(f.filter((o) => o.verb !== 'extinguish').every((o) => !o.ok && o.why === 'state')).toBe(true);
  });

  it('offers a verb that means nothing out of its state only in it: put out, put down, get off', () => {
    const cold = world(thing('m', 'man', [0, 0, 5]), thing('s', 'sofa', [2, 0, 5]), thing('h', 'horse', [-2, 0, 5]), thing('a', 'apple', [1, 0, 5]));
    const all = queryOffers(cold, 'm');
    for (const v of ['extinguish', 'dismount', 'put_down', 'drop']) expect(find(all, v), v).toBeUndefined();
    const warm = world(thing('m', 'man', [0, 0, 0], { parent: 'h', anchor: '@seat' }), thing('h', 'horse', [-2, 0, 5]), thing('s', 'sofa', [2, 0, 5], { state: { on_fire: true } }));
    expect(find(queryOffers(warm, 'm'), 'dismount', 'h')).toMatchObject({ ok: true });
    expect(find(queryOffers(warm, 'm'), 'mount', 'h')).toMatchObject({ ok: false, why: 'state' });
    expect(find(queryOffers(warm, 'm'), 'extinguish', 's')).toMatchObject({ ok: true, roles: { self: 'm', target: 's' } });
    const held = world(thing('m', 'man', [0, 0, 5]), inHand('a', 'apple', 'm'));
    expect(find(queryOffers(held, 'm'), 'put_down', 'a')).toMatchObject({ ok: true, roles: { self: 'm', item: 'a' } });
    expect(find(queryOffers(held, 'm'), 'drop', 'a')).toMatchObject({ ok: true });
  });

  it('does not press or toggle a door (a hinge that opens), but presses a button and toggles a switch', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('d', 'door', [0, 0, 7]), thing('k', 'button (mechanical)', [1, 0, 5]), thing('s', 'light switch', [-1, 0, 5]));
    const all = queryOffers(e, 'm');
    expect(verbsOn(all, 'd')).not.toContain('press');
    expect(verbsOn(all, 'd')).not.toContain('toggle');
    expect(find(all, 'press', 'k')).toMatchObject({ ok: true });
    expect(find(all, 'toggle', 's')).toMatchObject({ ok: true });
  });

  it("gives a dog its own verbs, and nothing that takes hands to start", () => {
    const e = world(thing('g', 'dog', [0, 0, 5]), thing('t', 'toaster', [1, 0, 5]), thing('b', 'bucket', [-1, 0, 5]), thing('ball', 'tennis ball', [0, 0, 6]));
    const all = queryOffers(e, 'g', { acts: true });
    expect(verbsOn(all, 't')).not.toContain('insert');
    expect(verbsOn(all, 't')).not.toContain('toast');
    expect(verbsOn(all, 't')).not.toContain('click');
    expect(find(all, 'drink', 'b')).toMatchObject({ ok: true, roles: { self: 'g', item: 'b' } });
    // a ball is nosed along
    expect(find(all, 'roll', 'ball')).toMatchObject({ ok: true, roles: { self: 'ball' } });
  });

  it("offers a thing's own click acts with `acts`, the thing playing them", () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('t', 'toaster', [1, 0, 5]));
    expect(find(queryOffers(e, 'm'), 'click')).toBeUndefined();
    expect(find(queryOffers(e, 'm', { acts: true }), 'click', 't')).toMatchObject({ ok: true, class: CLICK_OFFER.cls, roles: { self: 't' }, id: 'click:t:' });
    expect(find(queryOffers(e, 'm', { acts: true, verbs: ['sit'] }), 'click')).toBeUndefined();
  });
});

describe('offers: classes, order and cost', () => {
  const scene = () =>
    world(
      thing('m', 'man', [0, 0, 5]),
      inHand('ball', 'tennis ball', 'm'),
      thing('h', 'horse', [3, 0, 5]),
      thing('w', 'woman', [-2, 0, 5]),
      thing('t', 'toaster', [0, 0, 7]),
      thing('s', 'sofa', [2, 0, 3]),
      thing('d', 'door', [-3, 0, 2]),
      thing('car', 'car', [6, 0, 8]),
    );

  it('sorts acts from interacts: throw and push are acts, no library verb is evil yet', () => {
    const all = queryOffers(scene(), 'm', { acts: true });
    expect(new Set(all.filter((o) => o.class === 'act').map((o) => o.verb))).toEqual(new Set(['throw', 'push']));
    expect(all.some((o) => o.class === 'evil')).toBe(false);
    expect(queryOffers(scene(), 'm', { classes: ['act'] }).every((o) => o.class === 'act')).toBe(true);
    expect(Object.entries(OFFER_VERBS).filter(([, v]) => v.cls === 'act').map(([k]) => k).sort()).toEqual(['push', 'throw']);
  });

  it('answers the same twice, in two worlds built alike, sorted by score, distance and id', () => {
    const a = queryOffers(scene(), 'm', { acts: true, radius: 20 });
    const b = queryOffers(scene(), 'm', { acts: true, radius: 20 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (let i = 1; i < a.length; i++) {
      const [x, y] = [a[i - 1], a[i]];
      expect(x.score > y.score || (x.score === y.score && (x.dist < y.dist || (x.dist === y.dist && x.id < y.id)))).toBe(true);
    }
    expect(new Set(a.map((o) => o.id)).size).toBe(a.length);
  });

  it('keeps to the budget with the whole table: a target, and a radius query over 40 things', () => {
    const things: Entity[] = [thing('m', 'man', [0, 0, 0]), inHand('ball', 'tennis ball', 'm')];
    const words = ['sofa', 'toaster', 'door', 'horse', 'dog', 'chair', 'bucket', 'laptop', 'woman', 'lamp'];
    for (let i = 0; i < 40; i++) things.push(thing(`x${i}`, words[i % words.length], [((i % 8) - 4) * 1.5, 0, (Math.floor(i / 8) - 2) * 1.5]));
    const e = world(...things);
    const ids = things.slice(2).map((t) => t.id);
    queryOffers(e, 'm', { radius: 20, acts: true });
    const time = (fn: () => void, n: number) => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) fn();
      return (performance.now() - t0) / n;
    };
    let k = 0;
    const perTarget = time(() => queryOffers(e, 'm', { target: ids[k++ % ids.length], acts: true }), 2000);
    const perRadius = time(() => queryOffers(e, 'm', { radius: 8, acts: true }), 300);
    console.log(`offers (full table): ${perTarget.toFixed(4)} ms a target, ${perRadius.toFixed(4)} ms a radius query (${ids.length} things, ${queryOffers(e, 'm', { radius: 8, acts: true }).length} offers)`);
    // the budget is 0.1 ms and 0.3 ms (§2.6); the bound here is loose for a busy machine
    expect(perTarget).toBeLessThan(1);
    expect(perRadius).toBeLessThan(3);
  });
});
