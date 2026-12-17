/**
 * Getting into position to do something (design: "As built (approach)"): a person told to use or take something
 * on the far side of a table walks round it or does it from their own side, never through the table; a spot to
 * stand in that is inside something becomes the nearest free one; a reach that falls short still does the act; one
 * who cannot get there gives up in bounded time; and all of it replays the same.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, STEP_S } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { boxOf, circleVsBox, moverBody } from '../../src/shared/engine/collide';
import { freeAt, standSpot } from '../../src/shared/engine/approach';
import { resolveBodyVsStructure } from '../../src/shared/structure/collide';
import { structureEntity } from '../../src/shared/structure/entity';
import { demoWorld } from '../../src/shared/demo-world';
import { withSetups } from '../../src/shared/engine/setups';
import { thing } from './program-helpers';
import type { Structure } from '../../src/shared/structure/types';
import type { Step2 } from '../../src/shared/program/schema';
import type { Entity, Vec3, World } from '../../src/shared/types';

/** How far a walker's legs and middle (its footprint, a little slimmer: toes go under a table's edge) stand inside
 *  a thing: a structure part by part, a code-drawn thing by its box. */
function depthIn(e: Engine, who: Entity, o: Entity): number {
  const body = moverBody(who, { turns: true });
  const r = body.r * 0.7 - 0.005;
  if (o.structure) {
    const q: Vec3 = [...who.pos] as Vec3;
    resolveBodyVsStructure(o.structure, o, o.pos, q, r, body.h, -Infinity, body.stepUp);
    return Math.hypot(q[0] - who.pos[0], q[2] - who.pos[2]);
  }
  const c = circleVsBox(who.pos[0], who.pos[2], r, o.pos[0], o.pos[2], boxOf(o)!);
  return c?.depth ?? 0;
}

/** Run one library call as a typed command would, watching how deep the actor ever stands in `solid`. */
function command(e: Engine, step: Step2, actor: string, solid: string[], limit = 40): { seconds: number; deepest: number } {
  const s = e.open(undefined, 'test');
  e.append(s, step);
  e.seal(s);
  let t = 0, deepest = 0;
  while (e.busy && t < limit) {
    e.step();
    t += STEP_S;
    const who = e.world.get(actor)!;
    if (!who.parent) for (const id of solid) deepest = Math.max(deepest, depthIn(e, who, e.world.get(id)!));
  }
  return { seconds: t, deepest };
}

const byWord = (w: World, word: string) => w.entities.find((x) => x.word === word)!;
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** The Phase 1 demo with `who` stood 0.9 m off the far side of the table `item` is on, level with it. */
function acrossTable(who: string, item: string): { world: World; actor: Entity; item: Entity; table: Entity } {
  const world = withSetups(demoWorld('approach', () => null, () => null, 0));
  const it = byWord(world, item);
  const table = world.entities.filter((x) => x.word === 'table').sort((a, b) => flat(a.pos, it.pos) - flat(b.pos, it.pos))[0];
  const a = ((table.yaw ?? 0) * Math.PI) / 180;
  const [fx, fz, rx, rz] = [Math.sin(a), Math.cos(a), Math.cos(a), -Math.sin(a)];
  const along = (it.pos[0] - table.pos[0]) * rx + (it.pos[2] - table.pos[2]) * rz;
  const out = table.structure!.bounds.d / 2 + 0.9;
  const actor = byWord(world, who);
  actor.pos = [table.pos[0] + rx * along - fx * out, 0, table.pos[2] + rz * along - fz * out];
  return { world, actor, item: it, table };
}

function engineOf(world: World): Engine {
  const e = new Engine(world);
  e.fixedStep = true;
  e.idle.enabled = false;
  return e;
}

describe('getting into position', () => {
  it('a man closing the laptop from across its table never stands in the table, and the lid shuts', () => {
    const { world, actor, item, table } = acrossTable('man', 'laptop');
    const e = engineOf(world);
    const r = command(e, { op: 'call', verb: 'close', roles: { self: actor.id, target: item.id } }, actor.id, [table.id]);
    expect(r.deepest).toBeLessThan(0.01);
    expect(e.busy).toBe(false);
    expect(e.world.get(item.id)!.state?.op_lid).toBe(false);
    // close enough: within a reach and a bit of it, facing it
    const me = e.world.get(actor.id)!;
    expect(flat(me.pos, item.pos)).toBeLessThan(1.1);
  });

  it('things on a kitchen table are taken from where the walker can stand, not from inside the table', () => {
    for (const [who, what] of [['man', 'cup'], ['woman', 'cheese'], ['man', 'smart phone'], ['blacksmith', 'hat']] as const) {
      const { world, actor, item, table } = acrossTable(who, what);
      const e = engineOf(world);
      const r = command(e, { op: 'call', verb: 'pick_up', roles: { self: actor.id, item: item.id } }, actor.id, [table.id]);
      expect(r.deepest, `${who} ${what}`).toBeLessThan(0.01);
      expect(e.world.get(item.id)!.parent, `${who} ${what}`).toBe(actor.id);
      expect(r.seconds, `${who} ${what}`).toBeLessThan(20);
    }
  });

  it('a cup in the middle of a pool table: he takes it from beside the table, never over it', () => {
    const pool = thing('pool', 'pool table', [0, 0, 0]);
    const cup: Entity = { ...thing('cup', 'cup', [0, 0, 0]), parent: 'pool', anchor: '@top' as Entity['anchor'] };
    const man = thing('man', 'man', [0.3, 0, -3], { kind: 'human' });
    const e = engineOf({ slug: 'pool', rev: 1, player: { pos: [20, 0, 20], yaw: 0, pitch: 0 }, entities: [pool, cup, man], createdAt: 0, seed: 1 });
    const r = command(e, { op: 'call', verb: 'pick_up', roles: { self: 'man', item: 'cup' } }, 'man', ['pool']);
    expect(r.deepest).toBeLessThan(0.01);
    expect(e.world.get('cup')!.parent).toBe('man');
    expect(r.seconds).toBeLessThan(15);
  });

  it('a spot to stand in inside a table becomes the nearest free one on the walker\'s side', () => {
    const table = thing('t', 'table', [0, 0, 0]);
    const man = thing('man', 'man', [0, 0, -3], { kind: 'human' });
    const e = engineOf({ slug: 'spot', rev: 1, player: { pos: [20, 0, 20], yaw: 0, pitch: 0 }, entities: [table, man], createdAt: 0, seed: 1 });
    const me = e.world.get('man')!;
    const body = moverBody(me, { turns: true });
    expect(freeAt(e.world, me, body, 0, 0.1)).toBe(false);
    const spot = standSpot(e.world, me, body, [0, 0, 0.1], [0, 0.76, 0.1])!;
    expect(freeAt(e.world, me, body, spot[0], spot[2])).toBe(true);
    // on the man's side (z < 0), just clear of the table's near edge
    expect(spot[2]).toBeLessThan(0);
    expect(flat(spot, [0, 0, 0])).toBeLessThan(0.45 + body.r + 0.3);
    // a side already tried (and not got to) is passed over for another
    const other = standSpot(e.world, me, body, [0, 0, 0.1], [0, 0.76, 0.1], [[spot[0], spot[2]]])!;
    expect(flat(other, spot)).toBeGreaterThan(0.5);
    expect(freeAt(e.world, me, body, other[0], other[2])).toBe(true);
  });

  it("a man walled in gives up on the cup outside in bounded time (the walk's detour cap, then the reach's few steps), never through the walls", () => {
    const wall = (id: string, x: number, z: number, yaw: number): Entity => {
      const s: Structure = { gen: 'custom', params: {}, parts: [{ t: 'wall', pos: [0, 0, 0], w: 3, h: 2.4, d: 0.2, mat: 'plaster', color: '#ffffff' }], bounds: { w: 3, h: 2.4, d: 0.2 } };
      return structureEntity(id, 'wall', s, [x, 0, z], yaw, 0);
    };
    const walls = [wall('w1', 0, -1.4, 0), wall('w2', 0, 1.4, 0), wall('w3', -1.4, 0, 90), wall('w4', 1.4, 0, 90)];
    const table = thing('t', 'table', [0, 0, 4]);
    const cup: Entity = { ...thing('cup', 'cup', [0, 0, 0]), parent: 't', anchor: '@top' as Entity['anchor'] };
    const man = thing('man', 'man', [0, 0, 0], { kind: 'human' });
    const e = engineOf({ slug: 'boxed', rev: 1, player: { pos: [20, 0, 20], yaw: 0, pitch: 0 }, entities: [...walls, table, cup, man], createdAt: 0, seed: 1 });
    const r = command(e, { op: 'call', verb: 'pick_up', roles: { self: 'man', item: 'cup' } }, 'man', ['w1', 'w2', 'w3', 'w4', 't'], 60);
    expect(e.busy).toBe(false);
    expect(r.seconds).toBeLessThan(40);
    expect(r.deepest).toBeLessThan(0.01);
    const me = e.world.get('man')!;
    expect(Math.abs(me.pos[0])).toBeLessThan(1.3);
    expect(Math.abs(me.pos[2])).toBeLessThan(1.3);
  });

  it('replays to the same digest', () => {
    const { world, actor, item } = acrossTable('man', 'laptop');
    const cup = byWord(world, 'cup');
    const woman = byWord(world, 'woman');
    const a = new Engine(structuredClone(world));
    a.fixedStep = true;
    const log = a.startLog(new CommandLog());
    for (const step of [
      { op: 'call', verb: 'close', roles: { self: actor.id, target: item.id } },
      { op: 'call', verb: 'pick_up', roles: { self: woman.id, item: cup.id } },
    ] as Step2[]) {
      const s = a.open(undefined, 'test');
      a.append(s, step);
      a.seal(s);
    }
    for (let t = 0; t < 20; t += STEP_S) a.advance(STEP_S);
    expect(a.world.get(cup.id)!.parent).toBe(woman.id);
    const b = replay(structuredClone(world), log);
    expect(b.tick).toBe(a.tick);
    expect(digest(b.world)).toBe(digest(a.world));
  });
});
