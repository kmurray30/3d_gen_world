/**
 * Riding and driving (engine/ride.ts, design "As built (riding and driving)"): on a horse or in a car the player's
 * pad steers it (logged, so a replay steers the same), the rider stays on, a car turns only while it rolls, a wall
 * stops the ride, and Get off hands the player back their own feet.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import type { Engine } from '../../src/shared/engine/index';
import type { Entity, Vec3, World } from '../../src/shared/types';
import type { Structure } from '../../src/shared/structure/types';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { rideProfile } from '../../src/shared/engine/ride';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { structureEntity } from '../../src/shared/structure/entity';
import { run, thing, world } from './program-helpers';

/** A straight wall `w` wide across x, centred at (x, z). */
function wall(id: string, x: number, z: number, w: number): Entity {
  const s: Structure = { gen: 'custom', params: {}, parts: [{ t: 'wall', pos: [0, 0, 0], w, h: 2.4, d: 0.2, mat: 'plaster', color: '#ffffff' }], bounds: { w, h: 2.4, d: 0.2 } };
  return structureEntity(id, 'wall', s, [x, 0, z], 0, 0);
}

/** A side-on thing turned to face +z. */
const facingZ = (id: string, word: string, pos: Vec3 = [0, 0, 0]) => thing(id, word, pos, { yaw: 90 });

/** "I get on the ...": the player's body climbs on, and the call is done. */
function getOn(e: Engine, id: string): void {
  const s = e.open(undefined, `i get on the ${id}`, { actor: 'player', verb: 'command' });
  e.append(s, { op: 'call', verb: 'mount', roles: { self: 'player', target: id } });
  e.seal(s);
  for (let t = 0; t < 10 && !e.steerable; t += 0.1) run(e, 0.1);
  expect(e.steerable).toBe(true);
}

/** Hold the pad for `seconds`. */
function hold(e: Engine, throttle: number, turn: number, seconds: number): void {
  e.steer(throttle, turn);
  run(e, seconds);
}

const flat = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);

function stable(e: Engine, id: string): void {
  // the rider is still on it, and the player is where the rider is
  const b = e.body!;
  expect(b.parent).toBe(id);
  expect(flat(e.world.player.pos, e.world.worldPos(b))).toBeLessThan(1e-6);
}

function horseWorld(...more: Entity[]): Engine {
  const e = world(facingZ('horse', 'horse'), ...more);
  e.world.player.pos = [1.5, 0, 0];
  return e;
}

describe('riding', () => {
  it('the pad steers a horse: forward goes, past the ring gallops, a turn turns it, and the rider stays on', () => {
    const e = horseWorld();
    getOn(e, 'horse');
    const horse = e.world.get('horse')!;
    const start = [...horse.pos];
    // the rider faces the way the horse does, and keeps doing so as it turns
    const facing = () => (((e.body!.yaw! - horse.yaw! + 540) % 360) - 180);
    const sat = facing();
    hold(e, 1, 0, 2);
    // ahead (+z), not sideways
    expect(horse.pos[2] - start[2]).toBeGreaterThan(1.5);
    expect(Math.abs(horse.pos[0] - start[0])).toBeLessThan(0.05);
    stable(e, 'horse');
    // its legs go: a gait clip plays, moved on by the distance
    expect(e.world.transient.get('horse')?.clip?.name).toMatch(/walk|run/);
    const trot = e.rideSpeed;
    hold(e, 2, 0, 3);
    const p = rideProfile(horse, figureOfEntity(horse));
    expect(e.rideSpeed).toBeGreaterThan(trot * 2);
    expect(e.rideSpeed).toBeCloseTo(p.top, 1);
    expect(e.world.transient.get('horse')?.clip?.name).toBe('run');
    // right: from facing +z it swings toward -x (the player, looking -z from behind, turns right too)
    const yaw0 = e.world.player.yaw;
    const before = [...horse.pos];
    hold(e, 1, 1, 1);
    expect(horse.yaw!).toBeLessThan(90 - 30);
    expect(horse.pos[0]).toBeLessThan(before[0] - 0.3);
    expect(e.world.player.yaw).toBeLessThan(yaw0 - 0.5);
    stable(e, 'horse');
    // standing, it turns on the spot, slowly
    hold(e, 0, 0, 4);
    expect(e.rideSpeed).toBe(0);
    const here = [...horse.pos];
    const y = horse.yaw!;
    hold(e, 0, -1, 1);
    expect(facing()).toBeCloseTo(sat, 3);
    expect(flat(horse.pos, here)).toBeLessThan(1e-6);
    expect(horse.yaw! - y).toBeGreaterThan(30);
    expect(horse.yaw! - y).toBeLessThan(70);
    stable(e, 'horse');
    // and backs up a little
    hold(e, -1, 0, 1);
    expect(e.rideSpeed).toBeLessThan(0);
  });

  it('a car turns only while it rolls', () => {
    const e = world(facingZ('car', 'car'));
    e.world.player.pos = [2, 0, 0];
    getOn(e, 'car');
    const car = e.world.get('car')!;
    hold(e, 0, 1, 1.5);
    expect(car.yaw).toBeCloseTo(90, 6);
    expect(flat(car.pos, [0, 0, 0])).toBeLessThan(1e-6);
    // (the wheels straighten, then it drives off straight)
    hold(e, 0, 0, 0.5);
    hold(e, 1, 0, 2);
    expect(car.yaw).toBeCloseTo(90, 6);
    expect(car.pos[2]).toBeGreaterThan(5);
    hold(e, 1, 1, 1);
    expect(car.yaw!).toBeLessThan(80);
    stable(e, 'car');
    // flat out past the ring: much faster than a horse
    hold(e, 2, 0, 4);
    expect(e.rideSpeed).toBeGreaterThan(15);
    // its wheels turned with the distance
    const wheels = Object.values(e.world.transient.get('car')?.wheels ?? {});
    expect(wheels.length).toBeGreaterThan(0);
    expect(Math.max(...wheels.map(Math.abs))).toBeGreaterThan(20);
  });

  it('a wall stops the ride', () => {
    const e = horseWorld(wall('wall', 0, 6, 8));
    getOn(e, 'horse');
    const horse = e.world.get('horse')!;
    hold(e, 2, 0, 6);
    // up against it, on this side of it, stopped
    expect(horse.pos[2]).toBeLessThan(6);
    expect(horse.pos[2]).toBeGreaterThan(3);
    expect(Math.abs(e.rideSpeed)).toBeLessThan(0.5);
    stable(e, 'horse');
  });

  it('Get off hands back control: the pad walks again, and a chair still stands up when moved', () => {
    const e = horseWorld(thing('chair', 'chair', [-3, 0, 0]));
    getOn(e, 'horse');
    hold(e, 1, 0, 1);
    const off = planActions(e, 'horse').interact;
    expect(off.label).toBe('Get off horse');
    runAction(e, off.run!);
    expect(e.steerable).toBe(false);
    for (let t = 0; t < 10 && e.body; t += 0.1) run(e, 0.1);
    expect(e.body).toBeUndefined();
    expect(e.mount).toBeUndefined();
    // the pad steers nothing now: the horse stays put
    const horse = e.world.get('horse')!;
    const at = [...horse.pos];
    hold(e, 2, 1, 1);
    expect(flat(horse.pos, at)).toBe(0);
    expect(flat(e.world.player.pos, at)).toBeGreaterThan(0.3);
    // sat on a chair: nothing to steer (moving stands them up, as before)
    e.steer(0, 0);
    const s = e.open(undefined, 'i sit on the chair', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'call', verb: 'sit', roles: { self: 'player', target: 'chair' } });
    e.seal(s);
    for (let t = 0; t < 10 && (e.hijacked || !e.body?.parent); t += 0.1) run(e, 0.1);
    expect(e.body?.parent).toBe('chair');
    expect(e.mount).toBeUndefined();
    expect(e.steerable).toBe(false);
    expect(Object.values(planActions(e, 'chair')).map((a) => a?.label ?? '').join(' ')).not.toMatch(/Get off/);
  });

  it('a ride replays from the log to the same digest', () => {
    const w0: World = { slug: 'ride', rev: 1, player: { pos: [1.5, 0, 0], yaw: 0, pitch: 0 }, entities: [facingZ('horse', 'horse'), wall('wall', 3, 9, 4)], createdAt: 0, seed: 5 };
    const live = world(...w0.entities.map((x) => structuredClone(x)));
    live.world.player.pos = [1.5, 0, 0];
    live.startLog(new CommandLog());
    getOn(live, 'horse');
    hold(live, 1, 0, 1);
    hold(live, 2, 0.5, 2);
    // the pad as a thumb moves it: a little different each frame
    for (let i = 0; i < 40; i++) {
      live.steer(1 + Math.sin(i / 5), Math.cos(i / 7));
      run(live, 1 / 30);
    }
    hold(live, 0, 0, 2);
    const want = digest(live.world);
    const log = live.log!;
    expect(log.entries.some((x) => x.type === 'steer')).toBe(true);
    expect(live.world.get('horse')!.pos[2]).toBeGreaterThan(3);
    const again = replay(w0, CommandLog.from(JSON.parse(JSON.stringify(log))), { idle: false });
    expect(digest(again.world)).toBe(want);
    expect(again.world.get(PLAYER_BODY)?.parent).toBe('horse');
    expect(again.world.player.yaw).toBeCloseTo(live.world.player.yaw, 9);
  });
});
