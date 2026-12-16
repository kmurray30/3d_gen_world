/**
 * Occupancy (design §1.8): slots taken by attached things and by running `use` steps, granted in sorted holder
 * order within a tick: the sofa's three seats, the toaster's two slots, the pool table's pockets, the bunk bed's two
 * tops.
 */
import { describe, expect, it } from 'vitest';
import { Occupancy, slotsOf } from '../../src/shared/engine/occupancy';
import { WorldModel } from '../../src/shared/engine/world';
import { STEP_S } from '../../src/shared/engine/index';
import type { Program } from '../../src/shared/program/schema';
import { settle, run, thing, warnings, world } from './program-helpers';
import { INSERT, SIT } from './programs.fixtures';

const says = (e: ReturnType<typeof world>): Array<[string, string]> => {
  const out: Array<[string, string]> = [];
  e.on((ev) => {
    if (ev.type === 'say') out.push([ev.id ?? '', ev.text]);
  });
  return out;
};

describe('the occupancy table', () => {
  it('counts reservations and attached things, and never counts a holder twice', () => {
    const w = new WorldModel({ slug: 't', rev: 1, player: { pos: [0, 1.6, 9], yaw: 0, pitch: 0 }, entities: [thing('s', 'sofa'), thing('a', 'man', [0, 0, 2], { parent: 's', anchor: '@seat' }), thing('b', 'man'), thing('c', 'man')], createdAt: 0 });
    const o = new Occupancy(w);
    expect(o.taken('s', 'seat')).toEqual(['a']);
    expect(o.free('s', 'seat', 1)).toBe(0);
    expect(o.freeFor('a', 's', 'seat', 1)).toBe(true);
    expect(o.freeFor('b', 's', 'seat', 1)).toBe(false);
    // the sitter's own reservation takes the slot it sits in
    expect(o.reserve('a', 's', 'seat', 1)).toBe(0);
    expect(o.taken('s', 'seat')).toEqual(['a']);
    expect(o.reserve('b', 's', 'seatL', 1)).toBe(0);
    expect(o.reserve('c', 's', 'seatL', 1)).toBeNull();
    expect(o.entries()).toEqual(['s#seat=a', 's#seatL=b']);
    expect(o.reservationsOf('b')).toEqual([{ entity: 's', anchor: 'seatL' }]);
    o.release('b');
    expect(o.reserve('c', 's', 'seatL', 1)).toBe(0);
    o.forget('s');
    expect(o.entries()).toEqual([]);
    expect(slotsOf({ type: 'top' })).toBe(Infinity);
    expect(slotsOf({ type: 'seat', slots: 3 })).toBe(3);
    expect(slotsOf({ type: 'slot' })).toBe(1);
  });

  it('grants a tick\'s requests in sorted holder order, whatever order they were asked in', () => {
    const o = new Occupancy(new WorldModel({ slug: 't', rev: 1, player: { pos: [0, 1.6, 9], yaw: 0, pitch: 0 }, entities: [], createdAt: 0 }));
    const got: string[] = [];
    for (const h of ['m3', 'm1', 'm2', 'm1']) o.request(h, () => got.push(h));
    expect(got).toEqual([]);
    o.flush();
    expect(got).toEqual(['m1', 'm1', 'm2', 'm3']);
  });
});

describe('the sofa: three seats', () => {
  for (const n of [0, 1, 2, 3, 4]) {
    it(`seats ${n} people told to sit in one tick in id order, and the fourth finds no room`, () => {
      const people = Array.from({ length: n }, (_, i) => thing(`m${i + 1}`, i % 2 ? 'woman' : 'man', [-2 + i * 1.2, 0, 3]));
      const e = world(thing('s', 'sofa'), ...people);
      const w = warnings(e);
      const said = says(e);
      // started in reverse id order: the grants still go m1, m2, m3
      for (const p of [...people].reverse()) expect(e.runProgram(SIT, { self: p.id, target: 's' })).not.toBeNull();
      e.step();
      // the reservations are held from the first tick
      expect(e.occupancy.entries()).toEqual(['s#seatR=m1', 's#seat=m2', 's#seatL=m3'].slice(0, Math.min(n, 3)).sort());
      settle(e);
      const seated = people.map((p) => e.world.get(p.id)!.anchor ?? null);
      expect(seated).toEqual(['@seatR', '@seat', '@seatL', null].slice(0, n));
      for (const p of people.slice(0, 3)) expect(e.world.get(p.id)!.parent).toBe('s');
      expect(w.codes()).toEqual(n > 3 ? ['NO_SLOT'] : []);
      expect(said).toEqual(n > 3 ? [['m4', 'No room.']] : []);
      // the reservations end with the use; the attached sitters hold the seats now
      expect(e.occupancy.entries()).toEqual([]);
      expect(e.occupancy.taken('s', 'seat')).toEqual(n >= 2 ? ['m2'] : []);
    });
  }

  it('keeps a seat someone already sits in (occupancy is rebuilt from attachments)', () => {
    const e = world(thing('s', 'sofa'), thing('a', 'man', [0, 0, 0], { parent: 's', anchor: '@seatR' }), thing('b', 'woman', [1, 0, 3]));
    e.runProgram(SIT, { self: 'b', target: 's' });
    settle(e);
    expect(e.world.get('b')!.anchor).toBe('@seat');
    expect(e.world.get('a')!.anchor).toBe('@seatR');
  });
});

describe('the toaster: two slots', () => {
  it('puts a slice in the free slot when the other is taken, then says it is full', () => {
    const e = world(thing('t', 'toaster'), thing('a', 'slice of bread', [0, 0, 0], { parent: 't', anchor: '@slot2' }), thing('b', 'slice of bread', [0.5, 0, 0.3]), thing('c', 'slice of bread', [-0.5, 0, 0.3]));
    const w = warnings(e);
    const said = says(e);
    e.runProgram(INSERT, { self: 't', item: 'b' });
    settle(e);
    expect(e.world.get('b')).toMatchObject({ parent: 't', anchor: '@slot' });
    e.runProgram(INSERT, { self: 't', item: 'c' });
    settle(e);
    expect(e.world.get('c')!.parent).toBeUndefined();
    expect(said).toEqual([['t', 'Full!']]);
    expect(w.all).toEqual([]);
  });

  it('will not take a watermelon: it hops onto the toaster, bounces off and lands in front', () => {
    const e = world(thing('t', 'toaster'), thing('w', 'watermelon', [0.8, 0, 0]));
    const said = says(e);
    e.runProgram(INSERT, { self: 't', item: 'w' });
    settle(e);
    const m = e.world.get('w')!;
    expect(m.parent).toBeUndefined();
    expect(said).toEqual([['t', "Won't fit!"]]);
    // off the toaster, touching its front, on the ground (and not back where it started)
    const d = Math.hypot(m.pos[0], m.pos[2]);
    expect(d).toBeGreaterThan(0.25);
    expect(d).toBeLessThan(0.7);
    expect(Math.abs(m.pos[1])).toBeLessThan(0.01);
  });

  it('fills both slots when two slices are put in at once', () => {
    const e = world(thing('t', 'toaster'), thing('b', 'slice of bread', [0.5, 0, 0.3]), thing('c', 'slice of bread', [-0.5, 0, 0.3]));
    e.runProgram(INSERT, { self: 't', item: 'c' });
    e.runProgram(INSERT, { self: 't', item: 'b' });
    settle(e);
    expect([e.world.get('b')!.anchor, e.world.get('c')!.anchor].sort()).toEqual(['@slot', '@slot2']);
  });
});

describe('the pool table: six pockets', () => {
  const COUNT: Program = JSON.parse(`{"v":2,"class":"thing","verb":"count","roles":{"self":{"anchors":["pocket"]}},"steps":[
    {"op":"each","in":"self@pocket","as":"p","do":[{"op":"if","cond":{"free":"p"},"then":[{"op":"say","id":"self","text":"free"}],"else":[{"op":"say","id":"self","text":"taken"}]}]}]}`);

  it('has six pockets, each free until a ball sits in it', () => {
    const e = world(thing('p', 'pool table'), thing('b', 'tennis ball', [0, 0, 0], { parent: 'p', anchor: '@pocket' }));
    const said = says(e);
    e.runProgram(COUNT, { self: 'p' });
    settle(e);
    expect(said.map(([, t]) => t).sort()).toEqual(['free', 'free', 'free', 'free', 'free', 'taken']);
  });

  it('picks the nearest pocket to the cue ball, two equally near by their rest position', () => {
    const PICK: Program = JSON.parse(`{"v":2,"class":"thing","verb":"mark","roles":{"self":{"anchors":["pocket"]}},"steps":[
      {"op":"pick","as":"p","from":"self@pocket","by":"nearest","to":"self.cueball"},
      {"op":"spawn","ref":"m","word":"tennis ball","at":{"anchor":"p"}}]}`);
    const ends = [0, 1].map(() => {
      const e = world(thing('p', 'pool table'));
      e.runProgram(PICK, { self: 'p' });
      settle(e);
      const ball = e.world.list().find((x) => x.word === 'tennis ball')!;
      return ball.pos.map((v) => Math.round(v * 100) / 100);
    });
    expect(ends[0]).toEqual(ends[1]);
    // the cue ball sits on the long axis: the side pockets tie, and the one at lower z wins
    expect(Math.abs(ends[0][0])).toBeLessThan(0.05);
    expect(ends[0][2]).toBeLessThan(0);
  });
});

describe('the bunk bed: two tops', () => {
  it('reads "@top" in a place field as its derived top only, and sees both tops in a set field', () => {
    const TOPS: Program = JSON.parse(`{"v":2,"class":"shared","verb":"tops","roles":{"self":{},"bed":{}},"steps":[
      {"op":"each","in":"bed@top","as":"t","do":[{"op":"say","id":"self","text":"top"}]}]}`);
    const SIT_TOP: Program = JSON.parse(`{"v":2,"class":"shared","verb":"perch","roles":{"self":{},"bed":{}},"steps":[
      {"op":"use","id":"self","at":"bed@top","as":"t","do":[{"op":"move","id":"self","to":{"anchor":"t"},"style":"hop"},{"op":"attach","id":"self","to":"bed","where":"t"}]}]}`);
    const e = world(thing('b', 'bunk bed'), thing('c', 'cat', [1.5, 0, 0]), thing('d', 'cat', [-1.5, 0, 0]));
    const said = says(e);
    e.runProgram(TOPS, { self: 'c', bed: 'b' });
    settle(e);
    expect(said).toEqual([['c', 'top'], ['c', 'top']]);
    // a top holds any number: both cats perch on the bed's derived top
    e.runProgram(SIT_TOP, { self: 'c', bed: 'b' });
    e.runProgram(SIT_TOP, { self: 'd', bed: 'b' });
    settle(e);
    expect(e.world.get('c')).toMatchObject({ parent: 'b', anchor: '@top' });
    expect(e.world.get('d')).toMatchObject({ parent: 'b', anchor: '@top' });
  });
});

describe('reservations end with their use', () => {
  it('releases a seat when the sitter is moved away mid-approach by another command', () => {
    const e = world(thing('s', 'sofa'), thing('m1', 'man', [-4, 0, 4]), thing('m2', 'woman', [4, 0, 4]), thing('r', 'rock', [-8, 0, 8]));
    e.runProgram(SIT, { self: 'm1', target: 's' });
    run(e, 0.2);
    expect(e.occupancy.entries()).toEqual(['s#seatR=m1']);
    // a typed command moves m1 elsewhere: its script takes m1's channels, and the sit loses
    const script = e.open(undefined, 'walk away');
    e.append(script, { op: 'move', id: 'm1', to: { rel: 'near', of: 'r', height: 'ground' }, style: 'walk' });
    e.seal(script);
    e.step();
    expect(e.occupancy.entries()).toEqual([]);
    e.runProgram(SIT, { self: 'm2', target: 's' });
    settle(e);
    expect(e.world.get('m2')!.anchor).toBe('@seatR');
    expect(e.world.get('m1')!.parent).toBeUndefined();
  });

  it('releases a seat in the same tick when a walk takes the sitter mid-hop, two ifs deep (§9)', () => {
    // a horse's saddle is higher than 1.2 legs: sit's hop runs inside `if higher` and `if winged … else`
    const e = world(thing('h', 'horse'), thing('m', 'man', [2, 0, 3]), thing('r', 'rock', [-8, 0, 8]));
    e.runProgram(SIT, { self: 'm', target: 'h' });
    let t = 0;
    while (e.world.get('m')!.pos[1] < 0.05 && t < 10) {
      e.step();
      t += STEP_S;
    }
    expect(e.world.get('m')!.pos[1]).toBeGreaterThan(0.05);
    expect(e.occupancy.entries()).toEqual(['h#seat=m']);
    const script = e.open(undefined, 'walk away');
    e.append(script, { op: 'move', id: 'm', to: { rel: 'near', of: 'r', height: 'ground' }, style: 'walk' });
    e.seal(script);
    e.step();
    expect(e.occupancy.entries()).toEqual([]);
    settle(e);
    expect(e.world.get('m')!.parent).toBeUndefined();
    expect(e.occupancy.entries()).toEqual([]);
  });

  it('releases a seat in the same tick its use\'s target is removed', () => {
    const e = world(thing('s', 'sofa'), thing('m', 'man', [-5, 0, 5]));
    e.runProgram(SIT, { self: 'm', target: 's' });
    run(e, 0.3);
    expect(e.occupancy.entries()).toEqual(['s#seatR=m']);
    e.removeEntity('s');
    e.step();
    expect(e.occupancy.entries()).toEqual([]);
  });
});
