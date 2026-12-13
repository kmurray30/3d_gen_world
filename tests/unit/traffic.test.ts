import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, resolveFromFigure } from '../../src/shared/engine/index';
import { distToPolyline, type Turn } from '../../src/shared/city/roads';
import { Traffic, seatSpots, type TrafficCar } from '../../src/client/traffic';
import { DriveController } from '../../src/client/drive';
import type { PathSpec } from '../../src/shared/terrain/field';
import type { World } from '../../src/shared/types';
import { setFiguresDrawn } from '../../src/shared/engine/transform';
import { Parts } from '../../src/shared/structure/build';
import { structureEntity } from '../../src/shared/structure/entity';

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

  it('carries on after an undo: the cars put back are the same cars, none is left frozen in the road', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 6, seed: 4 });
    tr.spawnAll([0, 0, 0]);
    const run = (s: number) => {
      for (let t = 0; t < s; t += 0.05) {
        tr.update(0.05, [0, 0, 0]);
        engine.update(0.05);
      }
    };
    run(1);
    const size = engine.world.entities.size;
    for (let i = 0; i < 4; i++) {
      const snap = engine.snapshot();
      run(2);
      engine.world.load(snap);
      run(3);
    }
    expect(engine.world.entities.size).toBe(size);
    expect(tr.cars.length).toBe(6);
    // every car in the world is one traffic drives, and it moves
    const loose = [...engine.world.entities.values()].filter((e) => e.state.traffic === true && !e.parent && !tr.get(e.id));
    expect(loose).toEqual([]);
    for (const c of tr.cars) expect(engine.world.get(c.id)).toBe(c.e);
    const at = tr.cars.map((c) => [c.x, c.z]);
    run(3);
    expect(tr.cars.filter((c, i) => Math.hypot(c.x - at[i][0], c.z - at[i][1]) > 2).length).toBeGreaterThan(3);
  });

  it('lets the people of a car a command removed walk off, their own size again', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 3, seed: 5 });
    tr.spawnAll([0, 0, 0]);
    const c = tr.cars.find((k) => k.riders.length > 0)!;
    const ids = c.riders.map((r) => r.id);
    engine.removeEntity(c.id);
    for (let t = 0; t < 3; t += 0.05) {
      tr.update(0.05, [0, 0, 0]);
      engine.update(0.05);
    }
    for (const id of ids) {
      const e = engine.world.get(id)!;
      expect(e.parent).toBeFalsy();
      expect(e.state.traffic).toBeUndefined();
      expect(e.state.wander).toBe(true);
      expect(e.scale).toBe(1);
    }
  });

  it('stops for an animal a command puts in the road', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, [{ pts: [[-60, 0], [60, 0]], width: 7.8 }], { count: 1, seed: 2 });
    tr.spawnAll([0, 0, 0]);
    const c = tr.cars[0];
    const step = () => {
      tr.update(0.05, [0, 0, 0]);
      engine.update(0.05);
    };
    const clear = () => 'turns' in c.route[0] && Math.abs(Math.sin(c.heading)) > 0.999 && Math.abs(c.x + Math.sin(c.heading) * 36) < 50;
    for (let t = 0; t < 40 && !clear(); t += 0.05) step();
    expect(clear()).toBe(true);
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    const res = resolveFromFigure('cow')!;
    const cow = engine.spawn({ id: 'cow', word: 'cow', res, at: { rel: 'abs', pos: [c.x + hx * 25, 0, c.z + hz * 25] }, scale: 1 } as never);
    expect(cow).toBeTruthy();
    if (!cow) return;
    // right in the car's lane
    const cx = c.x + hx * 25, cz = c.z + hz * 25;
    cow.pos = [cx, engine.world.ground(cx, cz), cz];
    // it may wander a little: keep it where it was put
    engine.idle.enabled = false;
    let near = Infinity;
    for (let t = 0; t < 8; t += 0.05) {
      step();
      near = Math.min(near, Math.hypot(cow.pos[0] - c.x, cow.pos[2] - c.z));
    }
    expect(near).toBeGreaterThan(c.hl);
  });

  it('gets you out of a car that went away under you (an undo), and keeps riders in their seats when you get back in', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 4, seed: 9 });
    tr.spawnAll([0, 0, 0]);
    const drive = new DriveController(engine, tr, { avatarWord: 'you' });
    const c = tr.cars.find((k) => k.riders.length >= 2) ?? tr.cars[0];
    const passengers = c.riders.slice(1).map((r) => r.id);
    expect(drive.enter(c.id)).toBe(true);
    const snap = engine.snapshot();
    drive.update(0.05, { throttle: 1, steer: 0, handbrake: false });
    engine.world.load(snap);
    drive.update(0.05, { throttle: 1, steer: 0, handbrake: false });
    expect(drive.active).toBe(false);
    // the camera does not need a car to ask for a pose
    expect(drive.camera(0.05, [0, 0], 0.002)).toBeTruthy();
    expect(tr.parked.has(c.id)).toBe(true);
    // in again (the stand-in of you the undo brought back goes), out, in: the passengers keep their seats
    expect(drive.enter(c.id)).toBe(true);
    expect(engine.world.children(c.id).filter((k) => k.state.you === true).length).toBe(1);
    drive.exit();
    expect(drive.enter(c.id)).toBe(true);
    expect(drive.car!.riders.map((r) => r.id).sort()).toEqual(passengers.filter((id) => engine.world.get(id)?.parent === c.id).sort());
  });
  it('puts a car back in traffic, its people in their seats, when an undo takes back the command that took it', () => {
    const engine = new Engine(emptyWorld(), 1);
    engine.idle.enabled = false;
    const tr = new Traffic(engine, GRID, { count: 4, seed: 6 });
    tr.spawnAll([0, 0, 0]);
    const run = (s: number) => {
      for (let t = 0; t < s; t += 0.05) {
        tr.update(0.05, [0, 0, 0]);
        engine.update(0.05);
      }
    };
    run(1);
    const c = tr.cars.find((k) => k.riders.length >= 2) ?? tr.cars[0];
    const kids = engine.world.children(c.id).map((k) => k.id).sort();
    const snap = engine.snapshot();
    // a command takes it off the road, into the middle of a block: it is parked there, out of traffic
    const dest: [number, number, number] = [15, engine.world.ground(15, 15), 15];
    engine.run([{ op: 'move', id: c.id, to: { rel: 'abs', pos: dest }, speed: 'walk', dest } as never], 'cmd_move');
    run(25);
    expect(tr.get(c.id)).toBeUndefined();
    expect(tr.parked.has(c.id)).toBe(true);
    // undo: it drives on from where it was, with the same people in it
    engine.cancelAll();
    engine.world.load(snap);
    run(0.1);
    const back = tr.get(c.id)!;
    expect(back).toBeTruthy();
    expect(engine.world.get(c.id)).toBe(back.e);
    expect(tr.parked.has(c.id)).toBe(false);
    expect(engine.world.children(c.id).map((k) => k.id).sort()).toEqual(kids);
    expect(back.riders.map((r) => r.id).sort()).toEqual(kids);
    // (it may wait at the junction ahead first)
    let odo = 0;
    for (let t = 0; t < 10; t += 0.05) {
      const [x, z] = [back.x, back.z];
      run(0.05);
      odo += Math.hypot(back.x - x, back.z - z);
    }
    expect(odo).toBeGreaterThan(3);
    // a car a command removed comes back too
    const d = tr.cars.find((k) => k !== back)!;
    const snap2 = engine.snapshot();
    engine.removeEntity(d.id);
    run(1);
    expect(tr.get(d.id)).toBeUndefined();
    engine.world.load(snap2);
    run(2.5);
    expect(tr.get(d.id)?.e).toBe(engine.world.get(d.id));
  });

  it('gives a car you took back to traffic when an undo goes back to before you got in', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 4, seed: 9 });
    tr.spawnAll([0, 0, 0]);
    const drive = new DriveController(engine, tr, { avatarWord: 'you' });
    const c = tr.cars.find((k) => k.riders.length >= 2) ?? tr.cars[0];
    const kids = engine.world.children(c.id).map((k) => k.id).sort();
    const snap = engine.snapshot();
    expect(drive.enter(c.id)).toBe(true);
    expect(tr.driving).toBe(c.id);
    drive.update(0.05, { throttle: 1, steer: 0, handbrake: false });
    engine.world.load(snap);
    drive.update(0.05, { throttle: 1, steer: 0, handbrake: false });
    tr.update(0.05, [0, 0, 0]);
    expect(drive.active).toBe(false);
    expect(tr.driving).toBe(null);
    const back = tr.get(c.id)!;
    expect(back?.e).toBe(engine.world.get(c.id));
    expect(tr.parked.has(c.id)).toBe(false);
    // its driver at the wheel again, and nobody standing in for you
    expect(engine.world.children(c.id).map((k) => k.id).sort()).toEqual(kids);
    expect(back.riders.length).toBe(kids.length);
  });

  it('parks a car you drove, then a command removed, when an undo brings it back: without you in it', () => {
    const engine = new Engine(emptyWorld(), 1);
    const tr = new Traffic(engine, GRID, { count: 4, seed: 9 });
    tr.spawnAll([0, 0, 0]);
    const drive = new DriveController(engine, tr, { avatarWord: 'you' });
    const c = tr.cars.find((k) => k.riders.length >= 2) ?? tr.cars[0];
    expect(drive.enter(c.id)).toBe(true);
    const snap = engine.snapshot();
    engine.removeEntity(c.id);
    drive.update(0.05, { throttle: 1, steer: 0, handbrake: false });
    expect(drive.active).toBe(false);
    tr.update(0.05, [0, 0, 0]);
    engine.world.load(snap);
    tr.update(0.05, [0, 0, 0]);
    const e = engine.world.get(c.id)!;
    expect(e.state.parked).toBe(true);
    expect(e.state.driven).toBeUndefined();
    expect(tr.parked.has(c.id)).toBe(true);
    expect(engine.world.children(c.id).some((k) => k.state.you === true)).toBe(false);
    // its passengers keep their seats for next time
    const passengers = engine.world.children(c.id).map((k) => k.id).sort();
    expect(passengers.length).toBeGreaterThan(0);
    expect(drive.enter(c.id)).toBe(true);
    expect(drive.car!.riders.map((r) => r.id).sort()).toEqual(passengers);
  });

  it('keeps a car in traffic that a command nudges along in a junction, or along its lane in any look', () => {
    for (const solid of [true, false]) {
      setFiguresDrawn(true, solid);
      try {
        const engine = new Engine(emptyWorld(), 1);
        engine.idle.enabled = false;
        const tr = new Traffic(engine, GRID, { count: 8, seed: 5 });
        tr.spawnAll([0, 0, 0]);
        const step = () => {
          tr.update(0.05, [0, 0, 0]);
          engine.update(0.05);
        };
        const nudged = new Set<TrafficCar>();
        let inTurn = 0;
        for (let t = 0; t < 60 && nudged.size < 6; t += 0.05) {
          step();
          for (const c of tr.cars) {
            if (nudged.has(c) || engine.scheduler.isClaimed(c.id, 'xz') || c.s < 1 || c.route[0].len - c.s < (('node' in c.route[0]) ? 3 : 12)) continue;
            if ('node' in c.route[0]) inTurn++;
            else if (nudged.size - inTurn >= 3) continue;
            const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
            const dest: [number, number, number] = [c.x + hx * 2, 0, c.z + hz * 2];
            engine.run([{ op: 'move', id: c.id, to: { rel: 'abs', pos: dest }, speed: 'slow', dest } as never], `cmd_${c.id}`);
            nudged.add(c);
          }
        }
        expect(inTurn).toBeGreaterThan(0);
        for (let t = 0; t < 8; t += 0.05) step();
        for (const c of nudged) {
          expect(tr.parked.has(c.id)).toBe(false);
          expect(tr.get(c.id)).toBe(c);
        }
      } finally {
        setFiguresDrawn(true, true);
      }
    }
  });
  it('puts a car back in its lane, its people in their own seats, from an undo saved while a command was turning it', () => {
    const engine = new Engine(emptyWorld(), 1);
    engine.idle.enabled = false;
    const tr = new Traffic(engine, GRID, { count: 6, seed: 12 });
    tr.spawnAll([0, 0, 0]);
    const run = (s: number) => {
      for (let t = 0; t < s; t += 0.05) {
        tr.update(0.05, [0, 0, 0]);
        engine.update(0.05);
      }
    };
    run(1);
    const c = tr.cars.find((k) => k.riders.length >= 3 && 'turns' in k.route[0]) ?? tr.cars.find((k) => k.riders.length >= 2)!;
    const kids = engine.world.children(c.id).map((k) => k.id).sort();
    // pushed 9 m to the side, off the road: the snapshot of the next command catches it turned partway
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    const dest: [number, number, number] = [c.x - hz * 9, 0, c.z + hx * 9];
    dest[1] = engine.world.ground(dest[0], dest[2]);
    const yaw0 = c.e.yaw ?? 0;
    engine.run([{ op: 'move', id: c.id, to: { rel: 'abs', pos: dest }, speed: 'walk', dest } as never], 'cmd_push');
    for (let t = 0; t < 3 && Math.abs((c.e.yaw ?? 0) - yaw0) < 30; t += 0.05) run(0.05);
    expect(engine.scheduler.isClaimed(c.id, 'xz')).toBe(true);
    expect(Math.abs((c.e.yaw ?? 0) - yaw0)).toBeGreaterThanOrEqual(30);
    const snap = engine.snapshot();
    run(20);
    expect(tr.parked.has(c.id)).toBe(true);
    engine.cancelAll();
    engine.world.load(snap);
    run(0.1);
    const back = tr.get(c.id)!;
    expect(back?.e).toBe(engine.world.get(c.id));
    expect(engine.world.children(c.id).map((k) => k.id).sort()).toEqual(kids);
    // each in a seat of the car, no two in one
    const seats = seatSpots(back.fig);
    const taken = back.riders.map((r) => seats.findIndex((st) => st.socket === r.socket && Math.hypot(st.delta[0] - r.delta[0], st.delta[1] - r.delta[1], st.delta[2] - r.delta[2]) < 1e-6));
    expect(taken.every((i) => i >= 0)).toBe(true);
    expect(new Set(taken).size).toBe(taken.length);
    // standing along its lane, not across it
    run(1);
    const lane = back.route.find((p) => 'turns' in p)!;
    expect(Math.min(...GRID.map((st) => distToPolyline(back.x, back.z, st.pts) - st.width / 2))).toBeLessThan(0.2);
    expect(lane).toBeTruthy();
  });

  it('keeps a car pushed straight across a junction it meant to turn at where it was put, and in traffic', () => {
    const engine = new Engine(emptyWorld(), 1);
    engine.idle.enabled = false;
    const tr = new Traffic(engine, GRID, { count: 8, seed: 7 });
    tr.spawnAll([0, 0, 0]);
    // each pushed car: whether the command still holds it, where it let go, and whether that was looked at
    const pushed = new Map<TrafficCar, { held: boolean; at: [number, number] | null; seen: boolean }>();
    for (let t = 0; t < 120; t += 0.05) {
      tr.update(0.05, [0, 0, 0]);
      for (const [c, p] of pushed)
        if (p.at && !p.seen) {
          // the frame after the command let go: traffic put it about where it was left
          expect(Math.hypot(c.x - p.at[0], c.z - p.at[1])).toBeLessThan(2.5);
          p.seen = true;
        }
      engine.update(0.05);
      for (const [c, p] of pushed) {
        const held = engine.scheduler.isClaimed(c.id, 'xz');
        if (p.held && !held) p.at = [c.e.pos[0], c.e.pos[2]];
        p.held = held;
      }
      if (pushed.size >= 4) {
        if ([...pushed.values()].every((p) => p.seen)) break;
        continue;
      }
      for (const c of tr.cars) {
        const r0 = c.route[0], t1 = c.route[1] as Turn | undefined;
        if (pushed.has(c) || engine.scheduler.isClaimed(c.id, 'xz') || !('turns' in r0) || !t1 || !('node' in t1)) continue;
        if (Math.abs(t1.angle) < 60 || Math.abs(t1.angle) > 120 || r0.len - c.s > 8 || r0.len - c.s < 4) continue;
        const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
        const dest: [number, number, number] = [c.x + hx * 12, 0, c.z + hz * 12];
        engine.run([{ op: 'move', id: c.id, to: { rel: 'abs', pos: dest }, speed: 'run', dest } as never], `cmd_${c.id}`);
        pushed.set(c, { held: true, at: null, seen: false });
      }
    }
    expect(pushed.size).toBeGreaterThan(1);
    for (const [c, p] of pushed) {
      expect(p.seen).toBe(true);
      expect(tr.parked.has(c.id)).toBe(false);
      expect(tr.get(c.id)).toBe(c);
    }
  });

  it('lets the people of a removed car that land on the next car get down and walk off', () => {
    const engine = new Engine(emptyWorld(), 1);
    engine.idle.enabled = false;
    const tr = new Traffic(engine, GRID, { count: 2, seed: 3 });
    tr.spawnAll([0, 0, 0]);
    const [a, b] = tr.cars;
    const kid = engine.world.get(a.riders[0].id)!;
    // car b waits (you stand in front of it), and a person of car a falls just over it
    const hold = () => {
      const hx = Math.sin(b.heading), hz = Math.cos(b.heading);
      tr.player = { x: b.x + hx * (b.hl + 1.2), z: b.z + hz * (b.hl + 1.2), hw: 0.4, hl: 0.4, heading: 0 };
    };
    for (let t = 0; t < 2; t += 0.05) {
      hold();
      tr.update(0.05, [0, 0, 0]);
      engine.update(0.05);
    }
    engine.removeEntity(a.id);
    kid.pos = [b.e.pos[0], b.e.pos[1] + 3, b.e.pos[2]];
    let landedOn: string | undefined;
    const off = engine.on((ev) => {
      if (ev.type === 'land' && ev.id === kid.id) landedOn ??= ev.on;
    });
    for (let t = 0; t < 3; t += 0.05) {
      hold();
      tr.update(0.05, [0, 0, 0]);
      engine.update(0.05);
    }
    off();
    expect(landedOn).toBe(b.id);
    expect(kid.parent).toBeFalsy();
    expect(kid.state.traffic).toBeUndefined();
    expect(kid.state.wander).toBe(true);
    expect(kid.pos[1]).toBeCloseTo(engine.world.ground(kid.pos[0], kid.pos[2]), 3);
  });
  it('leaves the people of a removed car that land on a deck standing on it', () => {
    const engine = new Engine(emptyWorld(), 1);
    engine.idle.enabled = false;
    const tr = new Traffic(engine, GRID, { count: 1, seed: 3 });
    tr.spawnAll([0, 0, 0]);
    // a wide deck off the streets
    const deck = new Parts();
    deck.box(0, 0, 0, 12, 0.6, 12, 'plank', '#a0784e');
    const d = structureEntity('deck', 'deck', deck.finish('deck', {}), [70, 0, 70], 0, 0);
    expect(engine.world.add(d)).toBeTruthy();
    const c = tr.cars[0];
    const kid = engine.world.get(c.riders[0].id)!;
    // (hidden in its seat, as in the pictures look, and made smaller to fit)
    kid.hidden = true;
    kid.scale = 0.8;
    engine.removeEntity(c.id);
    kid.pos = [71, 2, 69];
    for (let t = 0; t < 3; t += 0.05) {
      tr.update(0.05, [0, 0, 0]);
      engine.update(0.05);
    }
    const at = engine.world.worldPos(kid);
    expect(Math.hypot(at[0] - 71, at[2] - 69)).toBeLessThan(1);
    expect(at[1]).toBeGreaterThan(0.4);
    // one of the townsfolk now: their own size, showing, out of traffic
    expect(kid.state.traffic).toBeUndefined();
    expect(kid.hidden).toBeFalsy();
    expect(kid.scale).toBe(1);
  });
});
