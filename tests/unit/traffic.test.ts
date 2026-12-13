import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine } from '../../src/shared/engine/index';
import { distToPolyline } from '../../src/shared/city/roads';
import { Traffic, seatSpots, type TrafficCar } from '../../src/client/traffic';
import { DriveController } from '../../src/client/drive';
import type { PathSpec } from '../../src/shared/terrain/field';
import type { World } from '../../src/shared/types';

// a small town: two avenues crossing and four side streets round them
const GRID: PathSpec[] = [
  { pts: [[-45, 0], [45, 0]], width: 7.8 },
  { pts: [[0, -45], [0, 45]], width: 7.8 },
  { pts: [[-30, -45], [-30, 45]], width: 5.3 },
  { pts: [[30, -45], [30, 45]], width: 5.3 },
  { pts: [[-45, 30], [45, 30]], width: 5.3 },
  { pts: [[-45, -30], [45, -30]], width: 5.3 },
];

const emptyWorld = (): World => ({ slug: 'traffic', rev: 1, player: { pos: [52, 0, 52], yaw: 0, pitch: 0 }, entities: [], createdAt: 0 });

/** Whether two cars' footprints overlap (shrunk a little: touching is fine). */
function overlap(a: TrafficCar, b: TrafficCar): boolean {
  const corners = (c: TrafficCar) => {
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([f, s]) => [c.x + hx * f * (c.hl - 0.15) - hz * s * (c.hw - 0.15), c.z + hz * f * (c.hl - 0.15) + hx * s * (c.hw - 0.15)]);
  };
  const A = corners(a), B = corners(b);
  for (const P of [A, B])
    for (let i = 0; i < 4; i++) {
      const [px, pz] = P[i], [qx, qz] = P[(i + 1) % 4];
      const nx = qz - pz, nz = px - qx;
      const pa = A.map(([x, z]) => x * nx + z * nz), pb = B.map(([x, z]) => x * nx + z * nz);
      if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
    }
  return true;
}

describe('traffic', () => {
  it('fills the streets with cars full of people, the driver at the wheel', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 8, seed: 3 });
    tr.spawnAll([0, 0, 0]);
    expect(tr.cars.length).toBe(8);
    for (const c of tr.cars) {
      expect(c.id).toMatch(/^traffic_/);
      expect(engine.world.get(c.id)).toBe(c.e);
      expect(c.riders.length).toBeGreaterThanOrEqual(1);
      expect(c.riders.length).toBeLessThanOrEqual(4);
      const kids = engine.world.children(c.id);
      expect(kids.length).toBe(c.riders.length);
      for (const k of kids) expect(k.anchor).toMatch(/^@/);
      // the first one sits in the driver's seat itself
      const driver = engine.world.get(c.riders[0].id)!;
      expect(driver.anchor).toBe(`@${seatSpots(c.fig)[0].socket}`);
      expect(Math.hypot(...driver.pos)).toBeLessThan(1e-6);
    }
  });

  it('drives along the lanes and round the junctions, on the road and clear of each other', () => {
    const engine = new Engine(emptyWorld(), 1);
    engine.idle.enabled = false;
    const tr = new Traffic(engine, GRID, { count: 8, seed: 5 });
    tr.spawnAll([0, 0, 0]);
    const odo = new Map<string, number>();
    const last = new Map(tr.cars.map((c) => [c.id, [c.x, c.z, c.heading]]));
    for (let t = 0; t < 40; t += 0.05) {
      tr.update(0.05, [0, 0, 0]);
      engine.update(0.05);
      for (const c of tr.cars) {
        const [x, z, h] = last.get(c.id)!;
        const step = Math.hypot(c.x - x, c.z - z);
        // smoothly: no jumps, no sudden turns
        expect(step).toBeLessThan(1);
        expect(Math.abs(Math.atan2(Math.sin(c.heading - h), Math.cos(c.heading - h)))).toBeLessThan(0.3);
        odo.set(c.id, (odo.get(c.id) ?? 0) + step);
        last.set(c.id, [c.x, c.z, c.heading]);
        // on a street, standing on the ground
        expect(Math.min(...GRID.map((s) => distToPolyline(c.x, c.z, s.pts) - s.width / 2))).toBeLessThan(0.2);
        expect(c.e.pos[1]).toBeCloseTo(engine.world.ground(c.x, c.z), 5);
      }
      for (let i = 0; i < tr.cars.length; i++) for (let j = i + 1; j < tr.cars.length; j++) expect(overlap(tr.cars[i], tr.cars[j])).toBe(false);
    }
    const moved = [...odo.values()];
    expect(moved.filter((d) => d > 60).length).toBeGreaterThanOrEqual(6);
    // and through junctions: they did not just go up and down one street
    const turned = tr.cars.filter((c) => Math.abs(c.x) > 2 && Math.abs(c.z) > 2);
    expect(turned.length).toBeGreaterThan(0);
  });

  it('stops for something in its way and goes on when it is gone', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, [{ pts: [[-50, 0], [50, 0]], width: 7.8 }], { count: 1, seed: 2 });
    tr.spawnAll([0, 0, 0]);
    const c = tr.cars[0];
    for (let t = 0; t < 2; t += 0.05) tr.update(0.05, [0, 0, 0]);
    // put the player in the road 30 m ahead (once the car has that much street before it turns round at the end)
    const clear = () => 'turns' in c.route[0] && Math.abs(Math.sin(c.heading)) > 0.999 && Math.abs(c.x + Math.sin(c.heading) * 36) < 42;
    for (let t = 0; t < 30 && !clear(); t += 0.05) tr.update(0.05, [0, 0, 0]);
    expect(clear()).toBe(true);
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    const body = { x: c.x + hx * 30, z: c.z + hz * 30, hw: 0.35, hl: 0.35, heading: 0 };
    tr.player = body;
    for (let t = 0; t < 10; t += 0.05) tr.update(0.05, [0, 0, 0]);
    expect(c.v).toBeLessThan(0.05);
    const gap = (body.x - c.x) * hx + (body.z - c.z) * hz - c.hl - 0.35;
    expect(gap).toBeGreaterThan(0.2);
    expect(gap).toBeLessThan(4);
    tr.player = null;
    const at = [c.x, c.z];
    for (let t = 0; t < 3; t += 0.05) tr.update(0.05, [0, 0, 0]);
    expect(Math.hypot(c.x - at[0], c.z - at[1])).toBeGreaterThan(3);
  });

  it('lets you take a car: its driver gets out, you drive it, and get out again', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 4, seed: 9 });
    tr.spawnAll([0, 0, 0]);
    const drive = new DriveController(engine, tr, { avatarWord: 'you' });
    const c = tr.cars[0];
    const driverId = c.riders[0].id;
    // walk up beside it
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    engine.world.player.pos = [c.x - hz * (c.hw + 1), 0, c.z + hx * (c.hw + 1)];
    expect(drive.nearest()?.id).toBe(c.id);
    expect(drive.toggle()).toBe(true);
    expect(drive.active).toBe(true);
    expect(tr.get(c.id)).toBeUndefined();
    // the driver stands in the road beside it (or popped away), and you sit at the wheel
    const driver = engine.world.get(driverId);
    if (driver) expect(driver.parent).toBeFalsy();
    const you = engine.world.children(c.id).find((k) => k.state.you === true);
    expect(you?.anchor).toBe(`@${seatSpots(c.fig)[0].socket}`);
    // drive forward, then steer right
    const start: [number, number] = [c.e.pos[0], c.e.pos[2]];
    const heading = drive.car!.heading;
    for (let t = 0; t < 1.5; t += 1 / 60) {
      drive.update(1 / 60, { throttle: 1, steer: 0, handbrake: false });
      engine.update(1 / 60);
    }
    const dx = c.e.pos[0] - start[0], dz = c.e.pos[2] - start[1];
    expect(dx * Math.sin(heading) + dz * Math.cos(heading)).toBeGreaterThan(3);
    expect(drive.car!.v).toBeGreaterThan(3);
    expect(engine.world.player.pos[0]).toBeCloseTo(c.e.pos[0], 5);
    for (let t = 0; t < 0.5; t += 1 / 60) drive.update(1 / 60, { throttle: 0.3, steer: 1, handbrake: false });
    expect(drive.car!.heading).toBeLessThan(heading - 0.05);
    // brake to a stop, get out beside it
    for (let t = 0; t < 3; t += 1 / 60) drive.update(1 / 60, { throttle: -1, steer: 0, handbrake: false });
    expect(Math.abs(drive.car!.v)).toBeLessThan(8.1);
    expect(drive.toggle()).toBe(true);
    expect(drive.active).toBe(false);
    expect(engine.world.children(c.id).some((k) => k.state.you === true)).toBe(false);
    const p = engine.world.player.pos;
    expect(Math.hypot(p[0] - c.e.pos[0], p[2] - c.e.pos[2])).toBeLessThan(c.hl + 3);
    expect(tr.parked.has(c.id)).toBe(true);
  });
});
