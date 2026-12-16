/**
 * Offers (design §2.6): which role the thing fills, the checks for what changes and their why codes, the order of
 * the results, and the query's cost.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_RADIUS, OFFER_VERBS, queryOffers, warmOffers, type Offer } from '../../src/shared/engine/offers';
import { generate } from '../../src/shared/structure/index';
import { structureEntity } from '../../src/shared/structure/entity';
import type { Entity, Vec3 } from '../../src/shared/types';
import { SIT } from '../../src/shared/program/library';
import { thing, world } from './program-helpers';

const decals = (word: string) => (word === 'door' ? { file: 'door.webp', w: 261, h: 399 } : word === 'window' ? { file: 'window.webp', w: 312, h: 373 } : null);
const built = (id: string, gen: string, params: Record<string, unknown>, pos: Vec3): Entity => structureEntity(id, gen, generate(gen, params, 7, decals)!, pos, 0, 0);

/** A thing held in a person's right hand. */
const inHand = (id: string, word: string, holder: string): Entity => thing(id, word, [0, 0, 0], { parent: holder, anchor: '@handR' });

const byVerb = (list: Offer[], verb: string, target?: string) => list.find((o) => o.verb === verb && (target === undefined || o.target === target));
const verbs = (list: Offer[]) => list.map((o) => o.verb);

describe('offers: who plays which role', () => {
  it('lets a person sit on the sofa, open the door and eat the bread, as self with the thing as the other role', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('s', 'sofa', [3, 0, 5]), thing('d', 'door', [-3, 0, 5]), thing('b', 'slice of bread', [1, 0, 5]));
    const all = queryOffers(e, 'm');
    expect(byVerb(all, 'sit')).toMatchObject({ target: 's', ok: true, anchor: 'seatR', slot: 0, roles: { self: 'm', target: 's' } });
    expect(byVerb(all, 'open')).toMatchObject({ target: 'd', ok: true, anchor: 'grip', roles: { self: 'm', target: 'd' } });
    expect(byVerb(all, 'eat')).toMatchObject({ target: 'b', ok: true, roles: { self: 'm', item: 'b' } });
    // no handle: it is taken by its centre grip (§1.4)
    expect(byVerb(all, 'pick_up')).toMatchObject({ target: 'b', ok: true, anchor: 'grip', roles: { self: 'm', item: 'b' } });
    // the sofa and the door are not food and not holdable: no eat or pick_up offer (walking up to a thing and
    // pushing it are offered on anything: generic)
    const specific = (id: string) => all.filter((o) => o.target === id && !OFFER_VERBS[o.verb].generic).map((o) => o.verb);
    expect(specific('s')).toEqual(['sit']);
    expect(specific('d').sort()).toEqual(['close', 'open', 'operate', 'pull']);
  });

  it('has the toaster fill self and take the slice the person holds as its item', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), inHand('b', 'slice of bread', 'm'), thing('t', 'toaster', [0, 0, 7]));
    const ins = byVerb(queryOffers(e, 'm', { target: 't' }), 'insert')!;
    expect(ins).toMatchObject({ target: 't', ok: true, anchor: 'slot', slot: 0, roles: { self: 't', item: 'b' } });
    // with empty hands there is nothing to put in: offered, but not ok (no program binds without an item)
    const empty = world(thing('m', 'man', [0, 0, 5]), thing('t', 'toaster', [0, 0, 7]));
    const bare = byVerb(queryOffers(empty, 'm', { target: 't' }), 'insert')!;
    expect(bare).toMatchObject({ ok: false, why: 'state', roles: { self: 't' } });
    expect(bare.roles.item).toBeUndefined();
    expect(ins.score).toBeGreaterThan(bare.score);
    // toast is the toaster's alone; an empty toaster's toast is worth less than one with bread in
    expect(byVerb(queryOffers(empty, 'm', { target: 't' }), 'toast')).toMatchObject({ ok: true, anchor: 'sliderL', roles: { self: 't' } });
    const loaded = world(thing('m', 'man', [0, 0, 5]), thing('t', 'toaster', [0, 0, 7]), thing('b', 'slice of bread', [0, 0, 0], { parent: 't', anchor: '@slot' }));
    const full = byVerb(queryOffers(loaded, 'm', { target: 't' }), 'toast')!;
    expect(full.score).toBeGreaterThan(byVerb(queryOffers(empty, 'm', { target: 't' }), 'toast')!.score);
    // the slot with bread in is taken: insert offers the other one
    expect(byVerb(queryOffers(loaded, 'm', { target: 't' }), 'insert')).toMatchObject({ ok: false, why: 'state', anchor: 'slot2', slot: 0 });
  });

  it('fits one unit of a held thing (§2.7): a cheese wedge goes in as a slice', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), inHand('c', 'cheese', 'm'), thing('t', 'toaster', [0, 0, 7]));
    expect(byVerb(queryOffers(e, 'm', { target: 't' }), 'insert')).toMatchObject({ ok: true, anchor: 'slot', roles: { self: 't', item: 'c' } });
  });

  it('gives a dog its own rung of eat, and lets a person holding food feed the dog', () => {
    const e = world(thing('g', 'dog', [0, 0, 5]), thing('b', 'slice of bread', [1, 0, 5]));
    expect(byVerb(queryOffers(e, 'g'), 'eat')).toMatchObject({ target: 'b', ok: true, roles: { self: 'g', item: 'b' } });
    // a dog has no hands: it cannot pick things up, open doors or work a toaster's slider
    expect(verbs(queryOffers(e, 'g'))).not.toContain('pick_up');
    const fed = world(thing('m', 'man', [0, 0, 5]), inHand('b', 'slice of bread', 'm'), thing('g', 'dog', [1, 0, 5]));
    expect(byVerb(queryOffers(fed, 'm', { target: 'g' }), 'eat')).toMatchObject({ target: 'g', ok: true, roles: { self: 'g', item: 'b' } });
    // with nothing to feed it, there is no offer
    const bare = world(thing('m', 'man', [0, 0, 5]), thing('g', 'dog', [1, 0, 5]));
    expect(byVerb(queryOffers(bare, 'm', { target: 'g' }), 'eat')).toBeUndefined();
  });

  it('treats the player as a person holding nothing', () => {
    const e = world(thing('s', 'sofa', [0, 0, 7]), thing('t', 'toaster', [1, 0, 7]));
    const all = queryOffers(e, 'player');
    expect(byVerb(all, 'sit')).toMatchObject({ ok: true, roles: { self: 'player', target: 's' } });
    expect(byVerb(all, 'insert')).toMatchObject({ ok: false, why: 'state', roles: { self: 't' } });
    expect(queryOffers(e, 'nobody')).toEqual([]);
  });
});

describe('offers: the checks for what changes', () => {
  it('flips open and close with the door: a figure part and a structure door', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('d', 'door', [0, 0, 7]));
    const q = () => queryOffers(e, 'm', { target: 'd' });
    expect(byVerb(q(), 'open')).toMatchObject({ ok: true, anchor: 'grip' });
    expect(byVerb(q(), 'close')).toMatchObject({ ok: false, why: 'state' });
    e.world.get('d')!.state.op_door = true;
    expect(byVerb(q(), 'open')).toMatchObject({ ok: false, why: 'state' });
    expect(byVerb(q(), 'close')).toMatchObject({ ok: true, anchor: 'grip' });

    const h = world(thing('m', 'man', [-10, 0, 6]), built('h', 'house', { w: 6, d: 5, stories: 1 }, [-10, 0, 0]));
    const hq = () => queryOffers(h, 'm', { target: 'h' });
    // the front door ranks before the windows (pick … primary)
    const open = byVerb(hq(), 'open')!;
    expect(open.ok).toBe(true);
    expect(open.anchor).toMatch(/^grip/);
    expect(byVerb(hq(), 'close')).toMatchObject({ ok: false, why: 'state' });
    h.world.get('h')!.state.door_open = true;
    expect(byVerb(hq(), 'open')).toMatchObject({ ok: false, why: 'state' });
    expect(byVerb(hq(), 'close')).toMatchObject({ ok: true, anchor: open.anchor });
  });

  it('counts the sofa\'s seats: some taken, the next free one; all three taken, no_slot', () => {
    const sitter = (id: string, seat: string) => thing(id, 'man', [0, 0, 0], { parent: 's', anchor: `@${seat}` });
    const two = world(thing('m', 'woman', [0, 0, 5]), thing('s', 'sofa', [0, 0, 7]), sitter('a', 'seatR'), sitter('b', 'seat'));
    expect(byVerb(queryOffers(two, 'm', { target: 's' }), 'sit')).toMatchObject({ ok: true, anchor: 'seatL', slot: 0 });
    const three = world(thing('m', 'woman', [0, 0, 5]), thing('s', 'sofa', [0, 0, 7]), sitter('a', 'seatR'), sitter('b', 'seat'), sitter('c', 'seatL'));
    expect(byVerb(queryOffers(three, 'm', { target: 's' }), 'sit')).toMatchObject({ ok: false, why: 'no_slot' });
    // a reservation (a sitter on the way, §1.8) takes the seat as well
    expect(three.occupancy.reserve('x', 's', 'seatL', 1)).toBeNull();
    two.occupancy.reserve('x', 's', 'seatL', 1);
    expect(byVerb(queryOffers(two, 'm', { target: 's' }), 'sit')).toMatchObject({ ok: false, why: 'no_slot' });
    // one already sitting is not offered a seat on the sofa it sits on
    expect(byVerb(queryOffers(three, 'a', { target: 's' }), 'sit')).toMatchObject({ ok: false, why: 'state' });
  });

  it('says no_slot for a toaster with both slots full, too_big for a thing that fits neither whole nor as a unit', () => {
    const full = world(thing('m', 'man', [0, 0, 5]), thing('t', 'toaster', [0, 0, 7]), thing('b1', 'slice of bread', [0, 0, 0], { parent: 't', anchor: '@slot' }), thing('b2', 'slice of bread', [0, 0, 0], { parent: 't', anchor: '@slot2' }));
    expect(byVerb(queryOffers(full, 'm', { target: 't' }), 'insert')).toMatchObject({ ok: false, why: 'no_slot' });
    const big = world(thing('m', 'man', [0, 0, 5]), inHand('c', 'cup', 'm'), thing('t', 'toaster', [0, 0, 7]));
    expect(byVerb(queryOffers(big, 'm', { target: 't' }), 'insert')).toMatchObject({ ok: false, why: 'too_big', roles: { self: 't', item: 'c' } });
  });

  it('says busy for a slider already down, a thing someone else holds, full hands, and an actor carried off or knocked out', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('t', 'toaster', [0, 0, 7]));
    e.world.get('t')!.state.op_lever = true;
    expect(byVerb(queryOffers(e, 'm', { target: 't' }), 'toast')).toMatchObject({ ok: false, why: 'busy', anchor: 'sliderL' });

    const held = world(thing('m', 'man', [0, 0, 5]), thing('w', 'woman', [1, 0, 5]), inHand('b', 'slice of bread', 'w'), thing('a', 'apple', [0, 0, 6]));
    const mine = queryOffers(held, 'm');
    expect(byVerb(mine, 'pick_up', 'b')).toMatchObject({ ok: false, why: 'busy' });
    expect(byVerb(mine, 'eat', 'b')).toMatchObject({ ok: false, why: 'busy' });
    // the woman's own hand is full: she can eat what she holds (worth more) but picks nothing else up
    const hers = queryOffers(held, 'w');
    expect(byVerb(hers, 'pick_up', 'b')).toMatchObject({ ok: false, why: 'state' });
    expect(byVerb(hers, 'pick_up', 'a')).toMatchObject({ ok: false, why: 'busy' });
    expect(byVerb(hers, 'eat', 'b')!.score).toBeGreaterThan(byVerb(hers, 'eat', 'a')!.score);

    const out = world(thing('m', 'man', [0, 0, 5], { state: { knocked_out: true } }), thing('s', 'sofa', [0, 0, 7]));
    expect(queryOffers(out, 'm').every((o) => !o.ok && o.why === 'busy')).toBe(true);
    const carried = world(thing('g', 'giant', [0, 0, 5]), thing('m', 'man', [0, 0, 0], { parent: 'g', anchor: '@handR' }), thing('s', 'sofa', [0, 0, 7]));
    expect(byVerb(queryOffers(carried, 'm', { target: 's' }), 'sit')).toMatchObject({ ok: false, why: 'busy' });
  });

  it('says state for a thing on fire, unreachable for one up high, too_big for one too big to lift', () => {
    const e = world(thing('m', 'man', [0, 0, 5]), thing('s', 'sofa', [0, 0, 7], { state: { on_fire: true } }), thing('a', 'apple', [1, 3, 5]), thing('t', 'toaster', [-2, 0, 5], { scale: 5 }));
    const all = queryOffers(e, 'm');
    expect(byVerb(all, 'sit', 's')).toMatchObject({ ok: false, why: 'state' });
    expect(byVerb(all, 'pick_up', 'a')).toMatchObject({ ok: false, why: 'unreachable' });
    expect(byVerb(all, 'eat', 'a')).toMatchObject({ ok: false, why: 'unreachable' });
    expect(byVerb(all, 'pick_up', 't')).toMatchObject({ ok: false, why: 'too_big' });
    // by weight (§2.1): a chair and a watermelon a boy lifts, a microwave only a man; a baby none (too big for its
    // arms or too heavy)
    const kit = (who: string) =>
      world(thing('p', who, [0, 0, 5]), thing('c', 'chair', [1, 0, 5]), thing('w', 'microwave', [-1, 0, 5]), thing('x', 'watermelon', [0, 0, 6]));
    const lift = (who: string) => Object.fromEntries(['c', 'w', 'x'].map((id) => [id, byVerb(queryOffers(kit(who), 'p'), 'pick_up', id)?.why ?? 'ok']));
    expect(lift('man')).toEqual({ c: 'ok', w: 'ok', x: 'ok' });
    expect(lift('boy')).toEqual({ c: 'ok', w: 'too_heavy', x: 'ok' });
    expect(Object.values(lift('baby')).every((why) => why === 'too_big' || why === 'too_heavy')).toBe(true);
    // a dog's mouth reaches lower than a person's hands
    const low = world(thing('g', 'dog', [0, 0, 5]), thing('m', 'man', [3, 0, 5]), thing('a', 'apple', [1, 1.5, 5]));
    expect(byVerb(queryOffers(low, 'g'), 'eat', 'a')).toMatchObject({ ok: false, why: 'unreachable' });
    expect(byVerb(queryOffers(low, 'm'), 'eat', 'a')).toMatchObject({ ok: true });
  });
});

describe('offers: the query', () => {
  const scene = () =>
    world(
      thing('m', 'man', [0, 0, 5]),
      thing('s1', 'sofa', [3, 0, 5]),
      thing('s2', 'sofa', [-3, 0, 5]),
      thing('s3', 'sofa', [0, 0, 11]),
      thing('t', 'toaster', [0, 0, 7]),
      thing('d', 'door', [0, 0, 2]),
      thing('b', 'slice of bread', [1, 0, 6]),
      thing('far', 'sofa', [0, 0, 40]),
    );

  it('sorts by score, then distance, then id', () => {
    const all = queryOffers(scene(), 'm');
    for (let i = 1; i < all.length; i++) {
      const [x, y] = [all[i - 1], all[i]];
      expect(x.score > y.score || (x.score === y.score && (x.dist < y.dist || (x.dist === y.dist && x.id < y.id)))).toBe(true);
    }
    // two sofas the same distance away score the same: the id decides
    const sits = all.filter((o) => o.verb === 'sit').map((o) => o.target);
    expect(sits).toEqual(['s1', 's2', 's3']);
    // failed offers sink below the ones that are ok
    const firstBad = all.findIndex((o) => !o.ok);
    expect(all.slice(firstBad).every((o) => !o.ok)).toBe(true);
    // ids are stable: verb, target, anchor
    expect(byVerb(all, 'sit', 's1')!.id).toBe('sit:s1:seatR');
    expect(byVerb(all, 'eat', 'b')!.id).toBe('eat:b:');
  });

  it('looks within the radius (8 m by default), at one target, at some verbs and classes', () => {
    const e = scene();
    expect(DEFAULT_RADIUS).toBe(8);
    const all = queryOffers(e, 'm');
    expect(all.some((o) => o.target === 'far')).toBe(false);
    expect(all.some((o) => o.target === 's3')).toBe(true);
    expect(queryOffers(e, 'm', { radius: 4 }).some((o) => o.target === 's3')).toBe(false);
    expect(queryOffers(e, 'm', { radius: 50 }).some((o) => o.target === 'far')).toBe(true);
    expect(new Set(queryOffers(e, 'm', { target: 'far' }).map((o) => o.target))).toEqual(new Set(['far']));
    expect(new Set(verbs(queryOffers(e, 'm', { verbs: ['sit', 'toast'] })))).toEqual(new Set(['sit', 'toast']));
    expect(queryOffers(e, 'm', { classes: ['evil'] })).toEqual([]);
    expect(queryOffers(e, 'm', { limit: 2 })).toEqual(all.slice(0, 2));
    // never itself, nor the hidden
    expect(queryOffers(e, 'm', { target: 'm' })).toEqual([]);
    e.world.get('s1')!.hidden = true;
    expect(queryOffers(e, 'm').some((o) => o.target === 's1')).toBe(false);
  });

  it('gives a reflex only what is ok, eight at most', () => {
    const e = scene();
    const r = queryOffers(e, 'm', { reflex: true, radius: 50 });
    expect(r.length).toBeLessThanOrEqual(8);
    expect(r.every((o) => o.ok)).toBe(true);
    expect(r).toEqual(queryOffers(e, 'm', { radius: 50 }).filter((o) => o.ok).slice(0, 8));
  });

  it('scores a thing a command just touched a little lower', () => {
    const e = scene();
    const before = byVerb(queryOffers(e, 'm', { target: 's1' }), 'sit')!.score;
    e.idle.lastScripted.set('s1', e.time);
    expect(byVerb(queryOffers(e, 'm', { target: 's1' }), 'sit')!.score).toBeCloseTo(before * 0.8, 5);
  });

  it('follows the engine\'s verb library as it changes', () => {
    const e = scene();
    expect(verbs(queryOffers(e, 'm'))).toContain('sit');
    e.programs.clear();
    expect(queryOffers(e, 'm')).toEqual([]);
    e.programs.add(SIT);
    expect(new Set(verbs(queryOffers(e, 'm')))).toEqual(new Set(['sit']));
  });

  it('is cheap: well under a millisecond a target and a few a radius query', () => {
    const things: Entity[] = [thing('m', 'man', [0, 0, 0])];
    const words = ['sofa', 'toaster', 'door', 'slice of bread', 'dog', 'chair', 'apple', 'laptop', 'woman', 'cup'];
    for (let i = 0; i < 40; i++) things.push(thing(`x${i}`, words[i % words.length], [((i % 8) - 4) * 1.5, 0, (Math.floor(i / 8) - 2) * 1.5]));
    const e = world(...things);
    const ids = things.slice(1).map((t) => t.id);
    // warm: the static table and each figure's entry are built once
    queryOffers(e, 'm', { radius: 20 });
    const time = (fn: () => void, n: number) => {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) fn();
      return (performance.now() - t0) / n;
    };
    let k = 0;
    const perTarget = time(() => queryOffers(e, 'm', { target: ids[k++ % ids.length] }), 2000);
    const perRadius = time(() => queryOffers(e, 'm', { radius: 8 }), 300);
    console.log(`offers: ${perTarget.toFixed(4)} ms a target, ${perRadius.toFixed(4)} ms a radius query (${ids.length} things)`);
    // the budget is 0.1 ms and 0.3 ms; the bound here is loose for a busy machine
    expect(perTarget).toBeLessThan(1);
    expect(perRadius).toBeLessThan(3);
  });
});

describe('offers: warming the table', () => {
  it('compiles every thing a little at a time and leaves the answers unchanged', () => {
    const make = () => world(thing('m', 'man', [0, 0, 0], { kind: 'human' }), thing('s', 'sofa', [1, 0, 1]), thing('d', 'door', [-1, 0, 1]), thing('t', 'toaster', [0, 0, 2]), thing('b', 'slice of bread', [0.5, 0, 0.5]));
    const cold = make();
    const warm = make();
    let total = 0;
    for (let i = 0; i < 20; i++) total += warmOffers(warm, 0);
    // a zero budget still does one thing a call, and nothing is compiled twice
    expect(total).toBe(5);
    expect(warmOffers(warm, 5)).toBe(0);
    expect(queryOffers(warm, 'm')).toEqual(queryOffers(cold, 'm'));
  });
});
