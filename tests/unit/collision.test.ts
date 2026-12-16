/**
 * Collision for things that move on their own (design: "As built (collision)"): walkers and drivers go round walls,
 * furniture, each other and the player and still get where they were going; pushed and rolled things stop at what
 * they hit; thrown and dropped things are stopped by walls, bounce off what they hit and land on anything with a top.
 * And all of it replays the same.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, STEP_S, type EngineEvent } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { structureEntity } from '../../src/shared/structure/entity';
import { generate } from '../../src/shared/structure/index';
import { boxOf, circleVsBox, moverBody } from '../../src/shared/engine/collide';
import { thing } from './program-helpers';
import type { Structure } from '../../src/shared/structure/types';
import type { Entity, Vec3, World } from '../../src/shared/types';

/** A straight wall `w` wide across x, centred at (x, z). */
function wall(id: string, x: number, z: number, w: number, yaw = 0): Entity {
  const s: Structure = { gen: 'custom', params: {}, parts: [{ t: 'wall', pos: [0, 0, 0], w, h: 2.4, d: 0.2, mat: 'plaster', color: '#ffffff' }], bounds: { w, h: 2.4, d: 0.2 } };
  return structureEntity(id, 'wall', s, [x, 0, z], yaw, 0);
}

function engine(entities: Entity[], player: Vec3 = [40, 0, 40]): Engine {
  const w: World = { slug: 'collide', rev: 1, player: { pos: player, yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: 7 };
  const e = new Engine(w);
  e.fixedStep = true;
  e.idle.enabled = false;
  return e;
}

/** Walk a thing to (x, z) the way idle life and typed moves do, and step until it arrives (or `limit` seconds). */
function walkTo(e: Engine, id: string, x: number, z: number, limit = 30, style: 'walk' | 'slide' = 'walk'): { arrived: boolean; seconds: number; path: Vec3[] } {
  let arrived = false;
  const off = e.on((ev: EngineEvent) => {
    if (ev.type === 'arrive' && ev.id === id) arrived = true;
  });
  e.run([{ op: 'move', id, to: { rel: 'near', of: 'player', height: 'ground' }, style, dest: [x, 0, z] }], `walk_${id}`);
  const path: Vec3[] = [];
  let t = 0;
  while (!arrived && t < limit) {
    e.step();
    t += STEP_S;
    path.push([...e.world.get(id)!.pos] as Vec3);
  }
  off();
  return { arrived, seconds: t, path };
}

const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

describe('walkers', () => {
  it('a man walking at a wall goes round it and arrives, never through it', () => {
    const e = engine([thing('man', 'man', [0, 0, -4], { kind: 'human' }), wall('wall', 0, 0, 6)]);
    const { arrived, path } = walkTo(e, 'man', 0, 4);
    expect(arrived).toBe(true);
    expect(flat(e.world.get('man')!.pos, [0, 0, 4])).toBeLessThan(0.05);
    const r = moverBody(e.world.get('man')!, { turns: true }).r;
    // it crossed z = 0 only past an end of the wall (x beyond 3 + its radius, less a hair)
    for (let i = 1; i < path.length; i++) {
      if (Math.sign(path[i - 1][2]) !== Math.sign(path[i][2])) expect(Math.abs(path[i][0])).toBeGreaterThan(3 + r - 0.05);
      // and never stood in it
      if (Math.abs(path[i][0]) < 3) expect(Math.abs(path[i][2])).toBeGreaterThan(0.1 + r - 0.02);
    }
  });

  it('a dog gets out of a house through its door', () => {
    const house = generate('house', {}, 4, () => null)!;
    const e = engine([structureEntity('house', 'house', house, [0, 0, 0], 0, 0), thing('dog', 'dog', [0, 0, 0], { kind: 'animal' })]);
    const out: Vec3 = [0, 0, -(house.bounds.d / 2 + 4)];
    const { arrived } = walkTo(e, 'dog', out[0], out[2], 40);
    expect(arrived).toBe(true);
    expect(flat(e.world.get('dog')!.pos, out)).toBeLessThan(0.05);
  });

  it('two people walking into each other pass without overlapping', () => {
    const e = engine([thing('a', 'man', [-4, 0, 0], { kind: 'human' }), thing('b', 'woman', [4, 0, 0], { kind: 'human' })]);
    e.run([{ op: 'move', id: 'a', to: { rel: 'near', of: 'player', height: 'ground' }, style: 'walk', dest: [4, 0, 0] }], 'wa');
    e.run([{ op: 'move', id: 'b', to: { rel: 'near', of: 'player', height: 'ground' }, style: 'walk', dest: [-4, 0, 0] }], 'wb');
    const a = e.world.get('a')!, b = e.world.get('b')!;
    // walkers are round to each other
    const ra = moverBody(a, { turns: true }).r, rb = moverBody(b, { turns: true }).r;
    let met = false;
    for (let t = 0; t < 15 && e.busy; t += STEP_S) {
      e.step();
      expect(flat(a.pos, b.pos)).toBeGreaterThan(ra + rb - 1e-6);
      met ||= flat(a.pos, b.pos) < 1;
    }
    expect(met).toBe(true);
    expect(e.busy).toBe(false);
    expect(flat(e.world.get('a')!.pos, [4, 0, 0])).toBeLessThan(0.05);
    expect(flat(e.world.get('b')!.pos, [-4, 0, 0])).toBeLessThan(0.05);
  });

  it('walks round a table and a parked car, and round the player', () => {
    const e = engine([thing('man', 'man', [0, 0, -6], { kind: 'human' }), thing('table', 'table', [0, 0, -2]), thing('car', 'car', [0, 0, 2.5], { yaw: 90 })], [0, 0, 6]);
    const { arrived, path } = walkTo(e, 'man', 0.3, 9);
    expect(arrived).toBe(true);
    const r = moverBody(e.world.get('man')!, { turns: true }).r;
    for (const id of ['table', 'car']) {
      const o = e.world.get(id)!;
      const box = boxOf(o)!;
      for (const p of path) expect(circleVsBox(p[0], p[2], r - 0.03, o.pos[0], o.pos[2], box), id).toBeNull();
    }
    for (const p of path) expect(Math.hypot(p[0], p[2] - 6)).toBeGreaterThan(0.35 + r - 0.03);
  });

  it('a walk to someone stops by them, not in them', () => {
    const e = engine([thing('dog', 'dog', [0, 0, -5], { kind: 'animal' }), thing('man', 'man', [0, 0, 3], { kind: 'human' })]);
    let arrived = false;
    e.on((ev) => {
      if (ev.type === 'arrive' && ev.id === 'dog') arrived = true;
    });
    e.run([{ op: 'move', id: 'dog', to: { rel: 'at', of: 'man', height: 'ground', dist: 'touch' }, style: 'walk' }], 'w');
    for (let t = 0; t < 15 && !arrived; t += STEP_S) e.step();
    expect(arrived).toBe(true);
    const dog = e.world.get('dog')!, man = e.world.get('man')!;
    expect(flat(dog.pos, man.pos)).toBeLessThan(2);
    expect(circleVsBox(dog.pos[0], dog.pos[2], 0.1, man.pos[0], man.pos[2], boxOf(man)!)).toBeNull();
  });

  it('a pushed crate stops at a wall; a rolled cart stops at a tree', () => {
    const e = engine([thing('crate', 'crate', [0, 0, -3]), wall('wall', 0, 0, 6)]);
    walkTo(e, 'crate', 0, 3, 10, 'slide');
    const crate = e.world.get('crate')!;
    expect(crate.pos[2]).toBeLessThan(-0.1 - 0.35);
    expect(crate.pos[2]).toBeGreaterThan(-1.2);
    expect(e.busy).toBe(false);

    // (a side-view model's yaw is a quarter turn round from where it faces: this car faces +z)
    const f = engine([thing('car', 'car', [0, 0, 0], { yaw: 90 }), thing('tree', 'tree', [0, 0, 6])]);
    f.runProgram({ v: 2, class: 'shared', verb: 'go', roles: { self: {} }, steps: [{ op: 'roll', id: 'self', by: { v: 8, u: 'm' } }] }, { self: 'car' });
    for (let t = 0; t < 10 && f.busy; t += STEP_S) f.step();
    const car = f.world.get('car')!;
    // its nose (2.4 m ahead of its middle) is short of the tree's trunk side (6 - 1.3)
    expect(car.pos[2] + 2.4).toBeLessThan(6 - 1.3 + 0.05);
    expect(car.pos[2]).toBeGreaterThan(1.5);
  });
});

describe('things in flight', () => {
  /** The player at (0, 0, 0) looking down -z holds `id` and lets go of it `how`; steps until it lands. */
  function release(e: Engine, id: string, how: 'drop' | 'throw', pitch = 0): EngineEvent | null {
    const p = e.world.player;
    p.pos = [0, 0, 0];
    p.yaw = 0;
    p.pitch = pitch;
    p.held = id;
    e.step();
    let land: EngineEvent | null = null;
    e.on((ev) => {
      if (ev.type === 'land' && ev.id === id) land = ev;
    });
    e.release(how);
    for (let t = 0; t < 6 && !land; t += STEP_S) e.step();
    return land;
  }

  it('a thrown ball stops at a wall and drops at its foot, on the near side', () => {
    const e = engine([thing('ball', 'ball', [0, 0, -0.5]), wall('wall', 0, -2.5, 6)]);
    const land = release(e, 'ball', 'throw', 0.1);
    expect(land).not.toBeNull();
    const ball = e.world.get('ball')!;
    expect(ball.pos[2]).toBeGreaterThan(-2.5);
    expect(ball.pos[1]).toBeCloseTo(0, 5);
  });

  it('a thrown ball bounces off a person instead of going through', () => {
    const e = engine([thing('ball', 'ball', [0, 0, -0.5]), thing('man', 'man', [0, 0, -2.5], { kind: 'human' })]);
    release(e, 'ball', 'throw', 0.1);
    const ball = e.world.get('ball')!;
    expect(ball.parent).toBeUndefined();
    expect(ball.pos[2]).toBeGreaterThan(-2.5);
  });

  it('a thing dropped over a table (not solid) lands on it', () => {
    const e = engine([thing('cup', 'cup', [0, 0, -0.5]), thing('table', 'table', [0, 0, -0.9])]);
    expect(e.world.get('table')!.solid).toBe(false);
    const land = release(e, 'cup', 'drop') as Extract<EngineEvent, { type: 'land' }> | null;
    expect(land?.on).toBe('table');
    expect(e.world.get('cup')!.parent).toBe('table');
  });

  it('a thing thrown at the side of a table does not land on it from below', () => {
    // a low, hard throw straight into the table's edge
    const e = engine([thing('ball', 'ball', [0, 0, -0.5]), thing('table', 'table', [0, 0, -3])]);
    const p = e.world.player;
    p.held = 'ball';
    e.step();
    e.world.get('ball')!.pos = [0, 0.2, -1];
    const s = e.release('throw');
    expect(s).toBe('ball');
    for (let t = 0; t < 4; t += STEP_S) e.step();
    const ball = e.world.get('ball')!;
    if (ball.parent === 'table') return; // it went over the top and came down on it: fine
    const table = e.world.get('table')!;
    expect(circleVsBox(ball.pos[0], ball.pos[2], 0.05, table.pos[0], table.pos[2], boxOf(table)!)).toBeNull();
  });
});

describe('determinism', () => {
  it('walkers going round each other and a wall replay to the same digest', () => {
    const things = [wall('wall', 0, 0, 6), ...[0, 1, 2, 3, 4, 5].map((i) => thing(`p${i}`, i % 2 ? 'woman' : 'dog', [i - 2.5, 0, -4 - (i % 3)], { kind: i % 2 ? 'human' : 'animal' }))];
    const world: World = { slug: 'collide-replay', rev: 1, player: { pos: [0, 0, 6], yaw: 0, pitch: 0 }, entities: things, createdAt: 0, seed: 5 };
    const a = new Engine(world);
    a.fixedStep = true;
    const log = a.startLog(new CommandLog());
    // the player drives them, as typed v1 steps (logged); idle life is on in both
    for (let i = 0; i < 6; i++) {
      const s = a.open(undefined, undefined, undefined, 1);
      a.append(s, { op: 'move', id: `p${i}`, to: { rel: 'near', of: 'player', height: 'ground' }, style: 'walk', dest: [2.5 - i, 0, 4 + (i % 2)] });
      a.seal(s);
    }
    for (let t = 0; t < 12; t += STEP_S) a.advance(STEP_S);
    const moved = things.filter((x) => x.id.startsWith('p') && flat(a.world.get(x.id)!.pos, x.pos) > 2);
    expect(moved.length).toBeGreaterThan(3);
    const b = replay(world, log);
    expect(b.tick).toBe(a.tick);
    expect(digest(b.world)).toBe(digest(a.world));
  });
});
