/**
 * The worked examples of design §10 whose machinery 1b has, bound and run headless on their figures, and on the
 * same figures at a quarter and three times the size (by entity scale, and drawn three times bigger) and mirrored.
 * Lengths come out in proportion; nothing warns. Then the three set words whose clicks are written in v2.
 */
import { describe, expect, it } from 'vitest';
import { withFigures } from '../../src/shared/figure/items';
import { withProgram } from '../../src/shared/figure/act';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import type { Vec3 } from '../../src/shared/types';
import { VARIANTS, fig, inVariant, mirrored, run, settle, thing, warnings, world, type Variant } from './program-helpers';
import { CLAP, EAT, EAT_QUAD, FACEPALM, FLOAT_UP, HANDSHAKE, INSERT, OPEN, PICK_UP, POT, RAIN_DANCE, ROLL, SALUTE, SIT, THROW, TIP_HAT, TOAST, DOOR_V2, LIGHT_SWITCH_V2, TOASTER_V2 } from './programs.fixtures';

/** How much longer every length is in a variant. */
const RATIO: Record<Variant, number> = { base: 1, 'scale 0.25': 0.25, 'scale 3': 3, 'figure x3': 3, mirror: 1 };

const sc = (p: Vec3, r: number): Vec3 => [p[0] * r, p[1] * r, p[2] * r];

/** Every event, for asserting on. */
function events(e: Engine): EngineEvent[] {
  const out: EngineEvent[] = [];
  e.on((ev) => out.push(ev));
  return out;
}
const saidBy = (evs: EngineEvent[]) => evs.flatMap((ev) => (ev.type === 'say' ? [ev.text] : []));

/** The part a figure's mover is on (the door's leaf, the toaster's lever). */
const moverOf = (word: string, kind: 'swing' | 'slide') => fig(word).parts.find((p) => p.mover?.kind === kind)!.name;

/** Base-size results each example compares its variants with, filled by the base run (VARIANTS starts there). */
const base: Record<string, number> = {};

describe.each(VARIANTS)('the worked examples (%s)', (v) => {
  const R = RATIO[v];
  /** A world of the variant's figures for `words`, things placed at positions scaled with them. */
  const at = (words: string[], make: (k: number, p: (x: number, y: number, z: number) => Vec3) => ReturnType<typeof thing>[], fn: (e: Engine, k: number) => void) =>
    inVariant(v, words, (k) => {
      const e = world(...make(k, (x, y, z) => sc([x, y, z], R)));
      fn(e, k);
    });

  it('1: puts a slice in the toaster and toasts it', () => {
    at(['toaster', 'slice of bread'], (k, p) => [thing('t', 'toaster', p(0, 0, 0), { scale: k }), thing('b', 'slice of bread', p(0.6, 0, 0.3), { scale: k })], (e) => {
      const w = warnings(e);
      const evs = events(e);
      e.runProgram(INSERT, { self: 't', item: 'b' });
      settle(e);
      expect(e.world.get('b')).toMatchObject({ parent: 't', anchor: '@slot' });
      const lever = moverOf('toaster', 'slide');
      e.runProgram(TOAST, { self: 't' });
      run(e, 1);
      const down = e.world.get('t')!.pose?.[lever]?.t ?? [0, 0, 0];
      // the lever slides down its travel (the toaster's lever slides along its own y)
      expect(Math.hypot(...down)).toBeGreaterThan(0.01);
      settle(e);
      expect(Math.hypot(...(e.world.get('t')!.pose?.[lever]?.t ?? [0, 0, 0]))).toBeLessThan(1e-6);
      expect(saidBy(evs)).toEqual(['Tick tick tick...', 'Ding!']);
      expect(evs.some((ev) => ev.type === 'anim' && ev.id === 'b' && ev.name === 'hop')).toBe(true);
      expect(w.all).toEqual([]);
    });
  });

  it('2: sits on a sofa, a chair, a horse and a rock', () => {
    at(['man', 'sofa', 'chair', 'horse', 'rock', 'fairy'], (k, p) => [
      thing('s', 'sofa', p(0, 0, 0), { scale: k }),
      thing('c', 'chair', p(4, 0, 0), { scale: k }),
      thing('h', 'horse', p(-4, 0, 0), { scale: k }),
      thing('r', 'rock', p(0, 0, -4), { scale: k }),
      thing('m1', 'man', p(0, 0, 3), { scale: k }),
      thing('m2', 'man', p(-4, 0, 3), { scale: k }),
      thing('m3', 'man', p(2, 0, -3), { scale: k }),
      thing('f', 'fairy', p(4, 0, 3), { scale: k }),
    ], (e) => {
      const w = warnings(e);
      for (const [who, what] of [['m1', 's'], ['m2', 'h'], ['m3', 'r'], ['f', 'c']]) expect(e.runProgram(SIT, { self: who, target: what })).not.toBeNull();
      settle(e);
      expect(e.world.get('m1')).toMatchObject({ parent: 's', anchor: '@seatR' });
      expect(e.world.get('m2')).toMatchObject({ parent: 'h', anchor: '@seat' });
      expect(e.world.get('m3')).toMatchObject({ parent: 'r', anchor: '@seat' });
      expect(e.world.get('f')).toMatchObject({ parent: 'c', anchor: '@seat' });
      expect(w.all).toEqual([]);
    });
  });

  it('3: a dog eats bread off the ground; a boy and a man pick up a watermelon to bite it; one too heavy they get down to', () => {
    at(['dog', 'man', 'boy', 'slice of bread', 'watermelon'], (k, p) => [
      thing('d', 'dog', p(0, 0, 0), { scale: k }),
      thing('b', 'slice of bread', p(1.5, 0, 0.5), { scale: k }),
      thing('m', 'man', p(-3, 0, 0), { scale: k }),
      thing('w', 'watermelon', p(-3, 0, 2), { scale: k }),
      thing('y', 'boy', p(3, 0, -3), { scale: k }),
      thing('w2', 'watermelon', p(3, 0, -1), { scale: k }),
      // a prize watermelon at 1.6 times the size: about 42 kg, more than a man lifts (LIFT_SHARE of 78 kg)
      thing('g', 'man', p(-6, 0, -4), { scale: k }),
      thing('gw', 'watermelon', p(-6, 0, -2), { scale: 1.6 * k }),
    ], (e) => {
      const w = warnings(e);
      const evs = events(e);
      e.runProgram(EAT_QUAD, { self: 'd', item: 'b' });
      e.runProgram(EAT, { self: 'y', item: 'w2' });
      e.runProgram(EAT, { self: 'm', item: 'w' });
      e.runProgram(EAT, { self: 'g', item: 'gw' });
      let low = Infinity;
      let heldUp = false;
      while (e.busy) {
        e.step();
        const ik = e.world.transient.get('g')?.ik;
        if (ik && ik.w > 0.99) low = Math.min(low, ik.pose.root?.[1] ?? 0);
        if (e.world.get('w')?.anchor === '@mouth') heldUp = true;
      }
      expect(e.world.has('b')).toBe(false);
      for (const id of ['w', 'w2', 'gw']) expect(e.world.get(id)!.state.bitten, id).toBe(true);
      expect(saidBy(evs)).toEqual(['Nom!', 'Nom!', 'Nom!']);
      // the dog walked up to the bread: it ate where the bread was
      const d = e.world.get('d')!.pos;
      expect(Math.hypot(d[0] - 1.5 * R, d[2] - 0.5 * R)).toBeLessThan(1.5 * R);
      // the boy and the man picked theirs up in both arms (wider than a chest), raised it to the face, and hold it
      expect(heldUp).toBe(true);
      expect(e.world.get('w')).toMatchObject({ parent: 'm', anchor: '@chest' });
      expect(e.world.get('w2')).toMatchObject({ parent: 'y', anchor: '@chest' });
      // the prize one stays on the ground and he got down to it (a crouch and stoop at this height, §7.4)
      expect(e.world.get('gw')!.parent).toBeUndefined();
      expect(low).toBeLessThan(0);
      expect(w.all.map((x) => `${x.code}: ${x.msg}`)).toEqual([]);
    });
  });

  it('4: a man walks up to a door and opens it by its handle', () => {
    at(['door', 'man'], (k, p) => [thing('d', 'door', p(0, 0, 0), { scale: k }), thing('m', 'man', p(1, 0, 4), { scale: k })], (e) => {
      const w = warnings(e);
      e.runProgram(OPEN, { self: 'm', target: 'd' });
      settle(e);
      const r = e.world.get('d')!.pose?.[moverOf('door', 'swing')]?.r ?? [0, 0, 0];
      // the door swings its full 100 degrees, the other way when mirrored
      expect(Math.abs(r[1])).toBeCloseTo(100, 3);
      expect(Math.sign(r[1])).toBe(v === 'mirror' ? 1 : -1);
      expect(e.world.get('d')!.state.op_door).toBe(true);
      // the man is within reach of the handle
      const m = e.world.get('m')!.pos;
      expect(Math.hypot(m[0], m[2] - 0.3 * R)).toBeLessThan(2 * R);
      expect(w.all).toEqual([]);
    });
  });

  it('5: a kick scooter rolls one and a half of its lengths and back', () => {
    at(['kick scooter'], (k, p) => [thing('k', 'kick scooter', p(0, 0, 0), { scale: k })], (e) => {
      const w = warnings(e);
      const evs = events(e);
      let mid: Vec3 | null = null;
      let spun = 0;
      e.on((ev) => {
        if (ev.type !== 'say' || ev.text !== 'Whirr!') return;
        mid = [...e.world.get('k')!.pos];
        spun = Math.max(0, ...Object.values(e.world.trans('k').wheels ?? {}).map(Math.abs));
      });
      e.runProgram(ROLL, { self: 'k' });
      settle(e);
      const d = Math.hypot(mid![0], mid![2]);
      // the wheels turned by the distance rolled, the same angle at any scale (distance and radius scale together)
      if (v === 'base') base.spun = spun;
      expect(spun).toBeGreaterThan(1);
      expect(spun).toBeCloseTo(base.spun, 1);
      if (v === 'base') base.roll = d;
      expect(d).toBeCloseTo(base.roll * R, 3);
      expect(Math.hypot(...e.world.get('k')!.pos)).toBeLessThan(1e-6);
      expect(saidBy(evs)).toEqual(['Whirr!']);
      expect(w.all).toEqual([]);
    });
  });

  it('6: a person floats up by 0.4 of their height, flapping if they have wings', () => {
    at(['man', 'fairy'], (k, p) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('f', 'fairy', p(3, 0, 0), { scale: k })], (e) => {
      const w = warnings(e);
      const evs = events(e);
      const peak = { m: 0, f: 0 };
      e.runProgram(FLOAT_UP, { self: 'm' });
      e.runProgram(FLOAT_UP, { self: 'f' });
      while (e.busy) {
        e.step();
        peak.m = Math.max(peak.m, e.world.get('m')!.pos[1]);
        peak.f = Math.max(peak.f, e.world.get('f')!.pos[1]);
      }
      if (v === 'base') Object.assign(base, { floatM: peak.m, floatF: peak.f });
      expect(peak.m).toBeCloseTo(base.floatM * R, 3);
      expect(peak.f).toBeCloseTo(base.floatF * R, 3);
      // 0.4 of the man's height (from the ground to his crown)
      expect(peak.m / R).toBeGreaterThan(0.6);
      expect(peak.m / R).toBeLessThan(0.8);
      expect(e.world.get('m')!.pos[1]).toBeCloseTo(0, 6);
      const anims = evs.flatMap((ev) => (ev.type === 'anim' ? [`${ev.id}:${ev.name}`] : []));
      expect(anims).toContain('m:arms_up');
      expect(anims).toContain('f:flap');
      expect(evs.filter((ev) => ev.type === 'effect' && ev.name === 'sparkle')).toHaveLength(2);
      expect(w.all).toEqual([]);
    });
  });

  it('7: the pool table pots its cue ball and sets it back', () => {
    at(['pool table'], (k, p) => [thing('p', 'pool table', p(0, 0, 0), { scale: k })], (e) => {
      const w = warnings(e);
      e.runProgram(POT, { self: 'p' });
      run(e, 0.9);
      const t = e.world.get('p')!.pose?.cueball?.t ?? [0, 0, 0];
      if (v === 'base') base.pot = Math.hypot(t[0], t[2]);
      // it rolled to a pocket: the same distance, in figure units, however big the table is drawn
      expect(Math.hypot(t[0], t[2])).toBeCloseTo(base.pot * (v === 'figure x3' ? 3 : 1), 3);
      expect(Math.abs(e.world.get('p')!.pose?.cueball?.r?.[0] ?? 0) + Math.abs(e.world.get('p')!.pose?.cueball?.r?.[2] ?? 0)).toBeGreaterThan(90);
      settle(e);
      const end = e.world.get('p')!.pose?.cueball;
      expect(Math.hypot(...(end?.t ?? [0, 0, 0]))).toBeLessThan(1e-6);
      expect(w.all).toEqual([]);
    });
  });

  it('8: contact gestures bind and play', () => {
    at(['man', 'woman', 'farmer'], (k, p) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('w', 'woman', p(0, 0, 0.9), { scale: k, yaw: 180 }), thing('f', 'farmer', p(3, 0, 0), { scale: k })], (e) => {
      const w = warnings(e);
      const evs = events(e);
      const held: boolean[] = [];
      for (const g of [CLAP, SALUTE, FACEPALM]) {
        e.runProgram(g, { self: 'm' });
        settle(e);
        held.push((e.world.transient.get('m')?.ik?.w ?? 0) > 0.99);
      }
      e.runProgram(HANDSHAKE, { self: 'm', other: 'w' });
      e.runProgram(TIP_HAT, { self: 'f' });
      // the farmer's hat is lifted and tipped while he holds it
      let tip = 0;
      let lift = 0;
      while (e.busy) {
        e.step();
        const hat = e.world.get('f')!.pose?.hat;
        tip = Math.min(tip, hat?.r?.[0] ?? 0);
        lift = Math.max(lift, hat?.t?.[1] ?? 0);
      }
      expect(tip).toBeCloseTo(-18, 3);
      if (v === 'base') base.lift = lift;
      // lifted by 0.3 of its size in figure units: three times as far on a figure drawn three times bigger
      expect(lift).toBeCloseTo(base.lift * (v === 'figure x3' ? 3 : 1), 4);
      const clips = evs.flatMap((ev) => (ev.type === 'anim' ? [`${ev.id}:${ev.name}`] : []));
      // the salute and the facepalm are reached by the IK (held poses, no clip); the clap (three times), the
      // handshake (meet) and the tip's follow still play clips
      expect(clips.filter((c) => c.startsWith('m:'))).toEqual(['m:clap', 'm:wave']);
      expect(held).toEqual([false, true, true]);
      expect(clips).toContain('f:point');
      expect(w.all).toEqual([]);
    });
  });

  it('9: a man throws a hat to a woman, who catches it; and at a rock, where it lands on top', () => {
    at(['man', 'woman', 'hat', 'rock'], (k, p) => [
      thing('m', 'man', p(0, 0, 0), { scale: k }),
      thing('w', 'woman', p(0, 0, 4), { scale: k, yaw: 180 }),
      thing('h', 'hat', p(0.4, 0, 0.4), { scale: k }),
      thing('h2', 'hat', p(-0.4, 0, 0.4), { scale: k }),
      thing('r', 'rock', p(-4, 0, 0), { scale: k }),
    ], (e) => {
      const w = warnings(e);
      const evs = events(e);
      e.runProgram(THROW, { self: 'm', item: 'h', target: 'w' });
      settle(e);
      expect(e.world.get('h')).toMatchObject({ parent: 'w', anchor: '@handR' });
      expect(saidBy(evs)).toEqual(['Got it!']);
      e.runProgram(THROW, { self: 'm', item: 'h2', target: 'r' });
      settle(e);
      const h2 = e.world.get('h2')!;
      expect(h2.parent).toBeUndefined();
      expect(Math.hypot(h2.pos[0] + 4 * R, h2.pos[2])).toBeLessThan(0.5 * R);
      expect(h2.pos[1]).toBeGreaterThan(0.05 * R);
      expect(e.occupancy.entries()).toEqual([]);
      expect(w.all).toEqual([]);
    });
  });

  it('12: a man picks up a sword by its grip', () => {
    at(['man', 'sword'], (k, p) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('s', 'sword', p(1.5, 0, 1.5), { scale: k })], (e) => {
      const w = warnings(e);
      e.runProgram(PICK_UP, { self: 'm', item: 's' });
      settle(e);
      expect(e.world.get('s')).toMatchObject({ parent: 'm', anchor: '@handR' });
      expect(w.all).toEqual([]);
    });
  });

  it('12: by weight, a boy carries a chair in both arms and strains at a microwave that a man carries', () => {
    at(['man', 'boy', 'chair', 'microwave'], (k, p) => [
      thing('y', 'boy', p(0, 0, 0), { scale: k }),
      thing('c', 'chair', p(1.5, 0, 1.5), { scale: k }),
      thing('o', 'microwave', p(-1.5, 0, 1.5), { scale: k }),
      thing('m', 'man', p(-6, 0, 0), { scale: k }),
      thing('q', 'microwave', p(-7.5, 0, 1.5), { scale: k }),
    ], (e) => {
      const w = warnings(e);
      const evs = events(e);
      e.runProgram(PICK_UP, { self: 'y', item: 'c' });
      e.runProgram(PICK_UP, { self: 'm', item: 'q' });
      settle(e);
      expect(e.world.get('c')).toMatchObject({ parent: 'y', anchor: '@chest' });
      expect(e.world.get('q')).toMatchObject({ parent: 'm', anchor: '@chest' });
      e.runProgram(PICK_UP, { self: 'y', item: 'o' });
      settle(e);
      expect(e.world.get('o')!.parent).toBeUndefined();
      expect(saidBy(evs)).toEqual(['Oof! Too heavy.']);
      expect(w.all).toEqual([]);
    });
  });

  it('14: a rain dance hops half a leg one way and a leg back, and it rains', () => {
    at(['man'], (k, p) => [thing('m', 'man', p(0, 0, 0), { scale: k })], (e) => {
      const w = warnings(e);
      const evs = events(e);
      e.runProgram(RAIN_DANCE, { self: 'm' });
      settle(e);
      const end = e.world.get('m')!.pos;
      if (v === 'base') base.dance = Math.hypot(end[0], end[2]);
      expect(Math.hypot(end[0], end[2])).toBeCloseTo(base.dance * R, 3);
      expect(base.dance).toBeGreaterThan(0.2);
      expect(base.dance).toBeLessThan(0.7);
      expect(evs.some((ev) => ev.type === 'effect' && ev.name === 'rain')).toBe(true);
      expect(saidBy(evs)).toEqual(['Oh clouds, hear me!', 'It worked!']);
      expect(w.all).toEqual([]);
    });
  });
});

describe('set words with v2 clicks', () => {
  const v2 = (word: string, act: Parameters<typeof withProgram>[1]) => ({ ...withProgram(fig(word), act), key: word });

  it('the toaster toasts the bread its setup put in, burns it, then has fresh bread', () => {
    withFigures([v2('toaster', TOASTER_V2)], () => {
      const e = world(thing('t', 'toaster'));
      const w = warnings(e);
      e.setupAct('t');
      settle(e);
      const inSlots = () => e.world.children('t').map((c) => `${c.anchor}:${c.word}`).sort();
      expect(inSlots()).toEqual(['@slot2:slice of bread', '@slot:slice of bread']);
      const words: string[][] = [];
      for (let i = 0; i < 3; i++) {
        expect(e.act('t')).toBe(true);
        settle(e);
        words.push(inSlots());
      }
      expect(words).toEqual([
        ['@slot2:toast', '@slot:toast'],
        ['@slot2:burnt toast', '@slot:burnt toast'],
        ['@slot2:slice of bread', '@slot:slice of bread'],
      ]);
      expect(w.all).toEqual([]);
    });
  });

  it('the light switch flips its rocker and its pilot light by anchor', () => {
    withFigures([v2('light switch', LIGHT_SWITCH_V2)], () => {
      const e = world(thing('l', 'light switch'));
      const w = warnings(e);
      e.act('l');
      settle(e);
      const on = { ...e.world.get('l')!.state };
      e.act('l');
      settle(e);
      const off = e.world.get('l')!.state;
      const ops = Object.keys(on).filter((key) => key.startsWith('op_'));
      expect(ops.length).toBe(2);
      for (const key of ops) {
        expect(on[key]).toBe(true);
        expect(off[key]).toBe(false);
      }
      expect(w.all).toEqual([]);
    });
  });

  it('the door swings open by its grip and shut again, mirrored the other way', () => {
    for (const mirror of [false, true]) {
      const f = v2('door', DOOR_V2);
      withFigures([mirror ? { ...mirrored(f), key: 'door' } : f], () => {
        const e = world(thing('d', 'door'));
        const w = warnings(e);
        e.act('d');
        run(e, 1);
        const r = e.world.get('d')!.pose?.[moverOf('door', 'swing')]?.r ?? [0, 0, 0];
        expect(r[1]).toBeCloseTo(mirror ? 100 : -100, 3);
        settle(e);
        expect(Math.abs(e.world.get('d')!.pose?.[moverOf('door', 'swing')]?.r?.[1] ?? 0)).toBeLessThan(1e-6);
        expect(w.all).toEqual([]);
      });
    }
  });

  it('a thing with only a v1 act still runs it', () => {
    const e = world(thing('t', 'toaster'));
    const w = warnings(e);
    expect(e.setupAct('t')).toBe(true);
    settle(e);
    expect(e.act('t')).toBe(true);
    settle(e);
    expect(e.world.children('t').map((c) => c.word)).toEqual(['toast', 'toast']);
    expect(w.all).toEqual([]);
  });
});
