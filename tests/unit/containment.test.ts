/**
 * Universal rule 24 (docs/universal-rules.md): containers contain ("I put the fairy in the microwave and it just
 * leaves by phasing through it"). The sweep takes every container in the catalog that shuts (an `inside` anchor and
 * a door or lid; a box, not a room or a ride: engine/contain.ts `confines`) and, for each, the smallest living
 * mover of the catalog of each kind (a person, an animal) that fits in it, and puts it in through the player's own
 * route (the `insert` verb, which leaves the door open behind something alive):
 *
 * - shut straight away: it stays inside for seconds, never leaving the inside or moving out through a wall, and it
 *   panics (it says something) and remembers who shut it in;
 * - left open: it gets out within a few seconds, THROUGH THE OPENING (the first moment it is clear of the box, it is
 *   on the side the opening faces: in front of a door, above a lid), and runs off;
 * - shut while it is creeping out: the attempt fails and it is still inside.
 *
 * Then the processes on the living (sim/appliances.ts PROCESS_TABLE): a fairy in a running microwave sparks, comes
 * out frazzled, singed and furious, and dies if cooked again (and stays dead); one in the fridge shivers. A replay
 * gives the same digest.
 */
import { describe, expect, it } from 'vitest';
import { Engine, STEP_S } from '../../src/shared/engine/index';
import { CRAWL_S, ESCAPE_DELAY_S, confines } from '../../src/shared/engine/contain';
import { isOpen, primaryOpener } from '../../src/shared/engine/hands';
import { anchorsOf } from '../../src/shared/figure/anchors';
import { figureKeys, getFigure } from '../../src/shared/figure/items';
import { figureProps } from '../../src/shared/props/figureProps';
import { footprintRadius } from '../../src/shared/engine/sizing';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { toWorldAxes } from '../../src/shared/figure/pose';
import { restGeometry } from '../../src/shared/figure/kinds';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import type { Step2 } from '../../src/shared/program/schema';
import type { Vec3, World } from '../../src/shared/types';
import { run, settle, thing, world } from './program-helpers';

function command(e: Engine, steps: Step2[]): void {
  const s = e.open(undefined, 'contain', { actor: 'player', verb: 'command' });
  for (const st of steps) e.append(s, st);
  e.seal(s);
  settle(e, 10);
}

/** The player shuts (or opens) the door, lid or drawer of the compartment the creature is in (else the box's
 *  first): a command of theirs, logged, not waited for. */
function door(e: Engine, id: string, open: boolean): void {
  const c = e.world.get('c');
  const m = primaryOpener(e, id, c?.parent === id ? c.anchor?.slice(1) : undefined)!;
  const s = e.open(undefined, open ? 'open it' : 'shut it', { actor: 'player', verb: 'command' }, 1);
  e.append(s, { op: 'operate', id, part: m.part, to: open ? 'open' : 'close' });
  e.seal(s);
}
/** Whether the creature's compartment is open. */
const opened = (e: Engine): boolean => isOpen(e, 'b', e.world.get('c')?.anchor?.slice(1));

/** A box and a creature, the player in front of the box; the creature put in. Null if it does not go in. */
function boxed(box: string, word: string): Engine | null {
  const e = world(thing('b', box, [0, 0, 0]), thing('c', word, [0.2, 0, 1.6]));
  e.world.player.pos = [0, 1.6, 2.6];
  command(e, [{ op: 'call', verb: 'insert', roles: { self: 'b', item: 'c' } }]);
  const c = e.world.get('c');
  return c?.parent === 'b' ? e : null;
}

/** World bounds of a figure-space box of the thing `id` (turned and scaled as it stands). */
function worldBox(e: Engine, id: string, box: { min: Vec3; max: Vec3 }): { lo: Vec3; hi: Vec3 } {
  const b = e.world.get(id)!;
  const fig = figureOfEntity(b)!;
  const bp = e.world.worldPos(b);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
    const q = toWorldAxes(b, fig, [x, y, z]);
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], bp[i] + q[i]);
      hi[i] = Math.max(hi[i], bp[i] + q[i]);
    }
  }
  return { lo, hi };
}
/** The box's bounds in the world, and those of the door or lid of the creature's compartment at rest (null for a
 *  drawer: that opens at the top). */
function boxOf(e: Engine): { lo: Vec3; hi: Vec3; door: { lo: Vec3; hi: Vec3 } | null } {
  const b = e.world.get('b')!;
  const fig = figureOfEntity(b)!;
  const g = restGeometry(fig);
  const c = e.world.get('c');
  const m = primaryOpener(e, 'b', c?.parent === 'b' ? c.anchor?.slice(1) : undefined)!;
  const part = fig.parts.find((p) => p.name === m.part);
  const db = part && part.mover?.kind !== 'slide' ? g.world.get(part.name)! : null;
  return { ...worldBox(e, 'b', g.all), door: db ? worldBox(e, 'b', db) : null };
}
/** How far a point is from a box (0 inside it). */
const fromBox = (p: Vec3, x: { lo: Vec3; hi: Vec3 }): number => Math.hypot(...[0, 1, 2].map((i) => Math.max(0, x.lo[i] - p[i], p[i] - x.hi[i])));
/** Whether a point is within the box's bounds. */
const within = (box: { lo: Vec3; hi: Vec3 }, p: Vec3): boolean => [0, 1, 2].every((i) => p[i] > box.lo[i] + 1e-3 && p[i] < box.hi[i] - 1e-3);

/** The containers that shut, and the living movers (flesh and blood, on legs or wings: people, animals, birds,
 *  snakes, bugs), from the catalog. */
const RIGS = ['biped', 'quad', 'bird', 'snake', 'bug'];
const CATALOG = (() => {
  const boxes: string[] = [];
  const creatures: Array<{ word: string; h: number; rig: string }> = [];
  for (const w of figureKeys()) {
    const p = figureProps(w);
    const f = getFigure(w);
    if (!p || !f) continue;
    if (p.flags.includes('alive') && p.flags.includes('holdable') && p.mat === 'flesh' && RIGS.includes(f.rig ?? '')) creatures.push({ word: w, h: f.heightM ?? 1, rig: f.rig! });
    else if (p.flags.includes('openable') && anchorsOf(f).list.some((a) => a.type === 'inside')) {
      const e = world(thing('b', w, [0, 0, 0]));
      if (confines(e, e.world.get('b')!) && primaryOpener(e, 'b')) boxes.push(w);
    }
  }
  creatures.sort((a, b) => a.h - b.h || (a.word < b.word ? -1 : 1));
  return { boxes: boxes.sort(), creatures };
})();

/** Of each kind of mover, a few from the smallest to the biggest (by height, evenly through the catalog's). */
const SAMPLES = RIGS.map((rig) => {
  const all = CATALOG.creatures.filter((c) => c.rig === rig);
  const n = Math.min(all.length, 5);
  return [...new Set(Array.from({ length: n }, (_, i) => all[Math.round((i * (all.length - 1)) / Math.max(1, n - 1))].word))].reverse();
});

/** For each box, the biggest sampled mover of each kind that goes in (the fairy among them, where she fits). */
const CASES = (() => {
  const out: Array<{ box: string; word: string }> = [];
  for (const box of CATALOG.boxes) {
    const tried = new Set<string>();
    for (const sample of [['fairy'], ...SAMPLES]) {
      for (const word of sample) {
        if (tried.has(word)) continue;
        tried.add(word);
        if (boxed(box, word)) {
          out.push({ box, word });
          break;
        }
      }
    }
  }
  return out;
})();

describe('containers contain (universal rule 24)', () => {
  it('the catalog has boxes that shut, and living things go in them', () => {
    expect(CATALOG.boxes.length).toBeGreaterThan(15);
    for (const w of ['microwave', 'refrigerator', 'safe', 'toy chest']) expect(CATALOG.boxes).toContain(w);
    // rooms and rides are not boxes one is shut in
    for (const w of ['house', 'elevator', 'tent', 'van']) expect(CATALOG.boxes).not.toContain(w);
    expect(CASES.length).toBeGreaterThan(CATALOG.boxes.length);
    expect(CASES.some((c) => c.box === 'microwave' && c.word === 'fairy')).toBe(true);
  });

  it('sweep: shut in, it stays in (never through a wall), panics, and remembers who shut it in', () => {
    const failed: string[] = [];
    for (const { box, word } of CASES) {
      const e = boxed(box, word)!;
      const said: string[] = [];
      e.on((ev) => {
        if (ev.type === 'say' && ev.id === 'c') said.push(ev.text);
      });
      door(e, 'b', false);
      run(e, 1.2);
      if (opened(e)) {
        failed.push(`${box}/${word}: would not shut`);
        continue;
      }
      const bounds = boxOf(e);
      // and something tries to make it go: a command to walk off
      e.run([{ op: 'move', id: 'c', to: { rel: 'far', of: 'player', height: 'ground' } } as never]);
      for (let t = 0; t < 6; t += STEP_S) {
        e.step();
        const c = e.world.get('c')!;
        if (c.parent !== 'b') {
          failed.push(`${box}/${word}: got out of the shut ${box}`);
          break;
        }
        if (!within(bounds, e.world.worldPos(c))) {
          failed.push(`${box}/${word}: passed through the wall`);
          break;
        }
      }
      if (!said.length) failed.push(`${box}/${word}: no panic`);
      if (!e.memory.memoryOf('c').some((m) => m.kind === 'shut_in' && m.who === 'player')) failed.push(`${box}/${word}: does not remember being shut in`);
    }
    expect(failed).toEqual([]);
  });

  it('sweep: left open, it gets out through the opening (the front of a door, the top of a lid) and runs off', () => {
    const failed: string[] = [];
    for (const { box, word } of CASES) {
      const e = boxed(box, word)!;
      door(e, 'b', true);
      const bounds = boxOf(e);
      const start = e.world.worldPos(e.world.get('c')!);
      let last: Vec3 = start;
      let creep: Vec3 | null = null;
      let freed = -1;
      for (let t = 0; t < 0.83 + ESCAPE_DELAY_S + CRAWL_S + 5; t += STEP_S) {
        e.step();
        const c = e.world.get('c')!;
        if (c.parent === 'b') {
          last = e.world.worldPos(c);
          // creeping out: its offset from where it sits in the box
          if (Math.hypot(...c.pos) > 1e-6) creep = [...c.pos];
        } else if (freed < 0) freed = t;
      }
      if (freed < 0) {
        failed.push(`${box}/${word}: never got out`);
        continue;
      }
      if (freed < ESCAPE_DELAY_S) failed.push(`${box}/${word}: out at once (${freed.toFixed(2)} s), no time to shut it in`);
      if (!creep) failed.push(`${box}/${word}: did not creep out, it jumped`);
      else if (bounds.door) {
        // it leaves the box at its door: the last moment it is in, it is at the door (through where the door was)
        const off = fromBox(last, bounds.door);
        if (off > 0.05) failed.push(`${box}/${word}: left ${off.toFixed(2)} m off the door`);
      } else if (creep[1] < 0.5 * Math.hypot(...creep)) failed.push(`${box}/${word}: did not climb up out of the drawer`);
      const c = e.world.get('c')!;
      const end = e.world.worldPos(c);
      const r = footprintRadius(c);
      if (end[0] + r > bounds.lo[0] && end[0] - r < bounds.hi[0] && end[2] + r > bounds.lo[2] && end[2] - r < bounds.hi[2]) failed.push(`${box}/${word}: did not get clear of it`);
    }
    expect(failed).toEqual([]);
  });

  it('sweep: shut while it is creeping out, the attempt fails and it is still inside', () => {
    const failed: string[] = [];
    for (const { box, word } of CASES) {
      const e = boxed(box, word)!;
      door(e, 'b', true);
      // the player hits Close the moment it starts creeping out
      let t = 0;
      while (Math.hypot(...e.world.get('c')!.pos) < 1e-6 && t < ESCAPE_DELAY_S + 3) {
        e.step();
        t += STEP_S;
      }
      const c = e.world.get('c')!;
      if (c.parent !== 'b' || Math.hypot(...c.pos) < 1e-6 || t < ESCAPE_DELAY_S - 0.5) {
        failed.push(`${box}/${word}: not creeping out when it should be (${t.toFixed(2)} s)`);
        continue;
      }
      door(e, 'b', false);
      run(e, 4);
      const after = e.world.get('c')!;
      if (after.parent !== 'b') failed.push(`${box}/${word}: escaped through the shut door`);
      else if (Math.hypot(...after.pos) > 1e-6 || !within(boxOf(e), e.world.worldPos(after))) failed.push(`${box}/${word}: left halfway through the door`);
    }
    expect(failed).toEqual([]);
  });
});

describe('what the box does to the living in it (PROCESS_TABLE alive rows)', () => {
  const setup = (box: string) => {
    const e = world(thing('b', box, [0, 0, 0]), thing('c', 'fairy', [0.2, 0, 1.6]));
    e.world.player.pos = [0, 1.6, 2.6];
    command(e, [{ op: 'call', verb: 'insert', roles: { self: 'b', item: 'c' } }]);
    door(e, 'b', false);
    run(e, 1.2);
    return e;
  };

  it('a fairy microwaved: sparks, frazzled, singed and furious, remembered; cooked again, dead, and stays dead', () => {
    const e = setup('microwave');
    const fx = new Set<string>();
    e.on((ev) => {
      if (ev.type === 'effect' && ev.id === 'c') fx.add(ev.name);
    });
    command(e, [{ op: 'call', verb: 'cook', roles: { self: 'b' } }]);
    const c = e.world.get('c')!;
    expect(c.parent).toBe('b');
    expect(fx.has('sparks')).toBe(true);
    expect(c.state).toMatchObject({ frazzled: true, charred: true });
    expect(c.state.dead).not.toBe(true);
    expect(e.memory.memoryOf('c').some((m) => m.kind === 'microwaved' && m.who === 'player')).toBe(true);
    // let out, it flees in a rage; put back and cooked again, it is done for
    door(e, 'b', true);
    run(e, 0.83 + ESCAPE_DELAY_S + CRAWL_S + 1.5);
    expect(e.world.get('c')!.parent).toBeUndefined();
    expect(e.world.get('c')!.state.expression).toBe('angry');
    command(e, [{ op: 'call', verb: 'insert', roles: { self: 'b', item: 'c' } }]);
    door(e, 'b', false);
    run(e, 0.3);
    command(e, [{ op: 'call', verb: 'cook', roles: { self: 'b' } }]);
    run(e, 2);
    expect(e.world.get('c')!.state.dead).toBe(true);
    // dead, it does not try to get out, and stays dead
    door(e, 'b', true);
    run(e, 6);
    expect(e.world.get('c')!.parent).toBe('b');
    expect(e.world.get('c')!.state.dead).toBe(true);
  });

  it('a fairy in the fridge shivers under frost, and warms up once out', () => {
    const e = setup('refrigerator');
    const fx = new Set<string>();
    e.on((ev) => {
      if (ev.type === 'effect' && ev.id === 'c') fx.add(ev.name);
    });
    run(e, 5);
    const c = e.world.get('c')!;
    expect(c.parent).toBe('b');
    expect(c.state).toMatchObject({ shivering: true, cold: true });
    expect(c.state.frozen).not.toBe(true);
    expect(fx.has('snow')).toBe(true);
    door(e, 'b', true);
    run(e, 0.83 + ESCAPE_DELAY_S + CRAWL_S + 1.5);
    expect(e.world.get('c')!.parent).toBeUndefined();
    run(e, 15);
    expect(e.world.get('c')!.parent).toBeUndefined();
    expect(e.world.get('c')!.state.shivering).toBe(false);
  });

  it('a replay of shutting in, escaping and cooking gives the same digest', () => {
    const base = (): World => ({ slug: 'r', rev: 1, player: { pos: [0, 1.6, 2.6], yaw: 0, pitch: 0 }, entities: [thing('b', 'microwave', [0, 0, 0]), thing('c', 'fairy', [0.2, 0, 1.6])], createdAt: 0, seed: 3 });
    const a = new Engine(base());
    a.fixedStep = true;
    a.idle.enabled = false;
    a.startLog(new CommandLog());
    command(a, [{ op: 'call', verb: 'insert', roles: { self: 'b', item: 'c' } }]);
    while (Math.hypot(...a.world.get('c')!.pos) < 1e-6) a.step();
    door(a, 'b', false);
    run(a, 2);
    expect(a.world.get('c')!.parent).toBe('b');
    command(a, [{ op: 'call', verb: 'cook', roles: { self: 'b' } }]);
    door(a, 'b', true);
    run(a, 0.83 + ESCAPE_DELAY_S + CRAWL_S + 2);
    expect(a.world.get('c')!.parent).toBeUndefined();
    expect(a.world.get('c')!.state.frazzled).toBe(true);
    const b = replay(base(), a.log!, { idle: false });
    expect(digest(b.world)).toBe(digest(a.world));
  });
});
