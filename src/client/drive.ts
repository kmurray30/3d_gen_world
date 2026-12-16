/**
 * Driving, like GTA: walk up to a car (one in traffic, or any parked vehicle with a seat) and press E, or tap
 * Drive, to take it over. Its driver hops out and stands beside it (or vanishes with a pop when there is no room),
 * you sit in the driver's seat, and a chase camera follows from behind and above. W/S (or the arrows, or the
 * joystick) is throttle, brake and reverse, A/D steers (less the faster you go), Space is the handbrake. The car
 * bumps off buildings, big things and other cars; people step out of its way. E again gets you out beside it, and
 * the car stays where you left it.
 */
import type { Engine } from '../shared/engine/index';
import type { Entity, Kind, SpriteRef, Vec3 } from '../shared/types';
import type { ResolvedStep } from '../shared/schema';
import { PLAYER_RADIUS } from '../shared/types';
import type { Figure } from '../shared/figure/types';
import type { CameraPose } from './app/camera';
import { figureFor } from '../shared/figure/items';
import { figureOfEntity } from '../shared/engine/transform';
import { restFacing } from '../shared/figure/pose';
import { anchorByName, anchorRest } from '../shared/figure/anchors';
import { resolvePlayerCollisions, resolvePlayerVsStructures, type Bump } from '../shared/engine/collide';
import { structureRadius } from '../shared/structure/collide';
import { makeEntity } from '../shared/engine/make-entity';
import { defaultSprite } from '../shared/engine/sizing';
import { placeRiders, ridersOf, seatSpots, standUp, type Body, type Rider, type Traffic } from './traffic';

const TOP_SPEED = 25;
const REVERSE = 8;
const ENGINE = 8;
const BRAKES = 14;
const HANDBRAKE = 15;
const GRAVITY = 20;
/** Things with seats that are furniture, beds and rides, not vehicles. */
const NOT_VEHICLES = /chair|bed|stretcher|lounge|machine|bull|blimp|swing|bench|sofa|stroller|wheelchair|sled|rocking/;

/** The figure of a vehicle the player can drive (seen side on, with a seat, car to bus sized, on land), or null. */
export function drivable(e: Entity): Figure | null {
  if (e.structure || e.parent || e.hidden || e.state.afloat) return null;
  const fig = figureOfEntity(e);
  if (!fig || fig.view !== 'side' || fig.rig !== 'prop' || NOT_VEHICLES.test(e.word)) return null;
  const hd = fig.halfD * e.scale;
  if (hd < 0.8 || hd > 8 || !fig.sockets?.some((s) => s.kind === 'seat')) return null;
  return fig;
}

export interface DriveInput {
  /** -1 (brake, then reverse) .. 1 (accelerate). */
  throttle: number;
  /** -1 (left) .. 1 (right). */
  steer: number;
  handbrake: boolean;
}

interface Driven {
  e: Entity;
  fig: Figure;
  hw: number;
  hl: number;
  h: number;
  /** Radians: the way the nose points, (sin, cos). */
  heading: number;
  /** Forward speed, m/s (negative backing up). */
  v: number;
  steer: number;
  vy: number;
  seat: string;
  riders: Rider[];
  /** Your stand-in in the driver's seat. */
  you: string | null;
}

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Behind and above the car, swinging round after it as it turns; the mouse or a thumb looks round for a moment. */
export class ChaseCamera {
  readonly pose: CameraPose = { pos: [0, 3, 0], yaw: 0, pitch: -0.25 };
  ground: (x: number, z: number) => number = () => 0;
  private yaw = 0;
  private orbit = 0;
  private tilt = 0;
  private idle = 0;
  private ready = false;

  reset(): void {
    this.ready = false;
  }

  update(dt: number, car: { x: number; y: number; z: number; heading: number; hl: number; h: number; v: number }, look: [number, number], sens: number): CameraPose {
    // a camera at yaw looks toward (-sin yaw, -cos yaw): behind the car is its heading turned half round
    const behind = car.heading + Math.PI;
    if (!this.ready) {
      this.yaw = behind;
      this.orbit = 0;
      this.tilt = 0;
      this.ready = true;
    }
    this.yaw += angDiff(behind, this.yaw) * Math.min(1, dt * (2.2 + Math.abs(car.v) * 0.12));
    if (look[0] || look[1]) {
      this.orbit = angDiff(this.orbit - look[0] * sens, 0);
      this.tilt = clamp(this.tilt - look[1] * sens, -0.2, 0.9);
      this.idle = 0;
    } else {
      this.idle += dt;
      if (this.idle > 1.5) {
        const k = Math.max(0, 1 - dt * 2.5);
        this.orbit *= k;
        this.tilt *= k;
      }
    }
    const yaw = this.yaw + this.orbit;
    const lift = car.h * 0.75 + 0.3;
    const dist = 4.5 + car.hl * 1.5;
    const el = 0.26 + this.tilt;
    const tx = car.x, ty = car.y + lift, tz = car.z;
    const flat = dist * Math.cos(el);
    const x = tx + Math.sin(yaw) * flat;
    const z = tz + Math.cos(yaw) * flat;
    const y = Math.max(this.ground(x, z) + 0.6, ty + dist * Math.sin(el));
    this.pose.pos = [x, y, z];
    this.pose.yaw = yaw;
    this.pose.pitch = -Math.atan2(y - ty, flat);
    return this.pose;
  }
}

export interface DriveOptions {
  /** The word drawn as you: you sit at the wheel as it. */
  avatarWord?: string;
  /** A word's picture (for the sprites look). */
  sprite?: (word: string, kind: Kind) => SpriteRef | null;
  onChange?: (driving: boolean) => void;
  /** A crash: how hard (0..1), for a camera shake. */
  onCrash?: (strength: number) => void;
  onMessage?: (text: string) => void;
}

export class DriveController {
  car: Driven | null = null;
  readonly cam = new ChaseCamera();
  private near: Entity | null = null;
  private nearIn = 0;
  private bumpCool = 0;

  constructor(
    readonly engine: Engine,
    readonly traffic: Traffic | null,
    readonly opts: DriveOptions = {},
  ) {
    this.cam.ground = (x, z) => engine.world.ground(x, z);
  }

  get active(): boolean {
    return this.car !== null;
  }

  /** The vehicle you could get into from where you stand (within a couple of metres of its side), or null. */
  nearest(reach = 2.2): Entity | null {
    const p = this.engine.world.player.pos;
    let best: Entity | null = null;
    let bd = reach;
    for (const e of this.engine.world.entities.values()) {
      if (Math.abs(e.pos[0] - p[0]) > 14 || Math.abs(e.pos[2] - p[2]) > 14 || e.structure) continue;
      const fig = drivable(e);
      if (!fig) continue;
      const a = (restFacing(e, fig) * Math.PI) / 180;
      const wx = p[0] - e.pos[0], wz = p[2] - e.pos[2];
      const lx = wx * Math.cos(a) - wz * Math.sin(a), lz = wx * Math.sin(a) + wz * Math.cos(a);
      const d = Math.hypot(Math.max(0, Math.abs(lx) - fig.halfW * e.scale), Math.max(0, Math.abs(lz) - fig.halfD * e.scale));
      if (d <= bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  /** E or the button: get in the nearest vehicle, or out of this one. False when there is nothing to get in. */
  toggle(): boolean {
    if (this.car) {
      this.exit();
      return true;
    }
    const e = this.nearest();
    if (e && this.enter(e.id)) return true;
    this.opts.onMessage?.('Walk up to a car (or a bus, a truck...) to drive it.');
    return false;
  }

  /** Take over a vehicle: out of traffic, its driver out, you at the wheel. */
  enter(id: string): boolean {
    const w = this.engine.world;
    const e = w.get(id);
    const fig = e ? drivable(e) : null;
    if (!e || !fig) return false;
    // a stand-in of you left in the seat (brought back by an undo) goes
    for (const k of w.children(id)) if (k.state.you === true) this.engine.removeEntity(k.id);
    const from: Vec3 = [...e.pos];
    const tc = this.traffic?.release(id);
    const riders = tc?.riders ?? this.traffic?.seated.get(id) ?? [];
    this.traffic?.seated.delete(id);
    // driven, it is kept clear of as you: the lanes stop swinging round where it stood
    e.state.driven = true;
    delete e.state.parked;
    if (this.traffic) {
      this.traffic.parked.delete(id);
      if (!tc) this.traffic.refreshProfiles(from[0], from[2], 20);
    }
    const seat = seatSpots(fig)[0].socket;
    // whoever sits at the wheel gets out
    const driver = w.children(id).find((k) => k.anchor === `@${seat}` && Math.hypot(k.pos[0], k.pos[1], k.pos[2]) < 1e-3);
    if (driver) this.hopOut(driver, e, fig);
    const car: Driven = {
      e,
      fig,
      hw: fig.halfW * e.scale,
      hl: fig.halfD * e.scale,
      h: fig.heightM * e.scale,
      heading: (restFacing(e, fig) * Math.PI) / 180,
      v: tc ? tc.v : 0,
      steer: 0,
      vy: 0,
      seat,
      riders: riders.filter((r) => r.id !== driver?.id),
      you: null,
    };
    // you, at the wheel
    const word = this.opts.avatarWord;
    const yf = word ? figureFor(word) : null;
    if (word && yf) {
      const you = makeEntity({ id: this.engine.uniqueId('driving_you'), word, kind: 'human', heightM: yf.heightM, pos: [0, 0, 0] }, (wd, k) => this.opts.sprite?.(wd, k) ?? defaultSprite(k), this.engine.time);
      you.label = 'you';
      you.state = { stay: true, you: true };
      // you at the wheel are this client's own (the shared player is where the log says)
      you.local = true;
      if (w.add(you) && w.attach(you.id, id, `@${seat}`)) car.you = you.id;
      else w.remove(you.id);
    }
    this.car = car;
    if (this.traffic) this.traffic.driving = id;
    this.cam.reset();
    this.near = null;
    this.opts.onChange?.(true);
    return true;
  }

  /** Get out: you stand beside the car on the driver's side (or wherever there is room); the car stays put. */
  exit(): void {
    const c = this.car;
    if (!c) return;
    this.car = null;
    if (this.traffic) this.traffic.driving = null;
    const w = this.engine.world;
    if (c.you) this.engine.removeEntity(c.you);
    const p = w.player;
    if (w.get(c.e.id) === c.e) {
      c.v = 0;
      // down on its wheels (getting out in the middle of a hop off a kerb): nothing holds a parked car up
      c.vy = 0;
      c.e.pos = [c.e.pos[0], this.support(c, c.e.pos[0], c.e.pos[2]), c.e.pos[2]];
      const spot = this.besideSpot(c.e, c.fig, c.seat)!;
      p.pos = [spot[0], w.ground(spot[0], spot[2]), spot[2]];
      // looking the way the car points
      p.yaw = c.heading + Math.PI;
      p.pitch = -0.12;
      if (c.riders.length) this.traffic?.seated.set(c.e.id, c.riders);
      this.traffic?.park(c.e.id);
    }
    this.opts.onChange?.(false);
  }

  /** What the car would stand on at (x, z): the ground, or a patio or deck under its middle. */
  private support(c: Driven, x: number, z: number): number {
    const w = this.engine.world;
    const g = w.ground(x, z);
    const pos: Vec3 = [x, c.e.pos[1], z];
    const near = this.nearby(pos, c.hl + 4, new Set([c.e.id]));
    return Math.max(g, resolvePlayerVsStructures(w, pos, g, Math.max(0.3, c.hw * 0.95), clamp(c.h, 1, 4), near).support);
  }

  /**
   * Where someone getting out of the driver's door stands: that side if there is room, else another side. With
   * `strict`, null when there is no room anywhere; else the best try.
   */
  private besideSpot(e: Entity, fig: Figure, seat: string, who?: Entity, strict = false): Vec3 | null {
    const w = this.engine.world;
    const a = (restFacing(e, fig) * Math.PI) / 180;
    const seatAnchor = anchorByName(fig, seat);
    const s = seatAnchor ? anchorRest(fig, seatAnchor) : undefined;
    const side = s && s[0] < 0 ? -1 : 1;
    const hw = fig.halfW * e.scale, hl = fig.halfD * e.scale;
    const sz = clamp((s?.[2] ?? 0) * e.scale, -hl + 0.5, hl - 0.5);
    // figure space (x across, z along the nose), turned the way it faces
    const local: Array<[number, number]> = [
      [side * (hw + 0.75), sz],
      [-side * (hw + 0.75), sz],
      [side * (hw + 0.75), sz - 1.5],
      [0, -hl - 0.8],
      [0, hl + 0.8],
      [side * (hw + 1.6), sz],
    ];
    const near = this.nearby(e.pos, hl + 6, new Set(who ? [who.id] : []));
    let fallback: Vec3 | null = null;
    for (const [lx, lz] of local) {
      const x = e.pos[0] + lx * Math.cos(a) + lz * Math.sin(a);
      const z = e.pos[2] - lx * Math.sin(a) + lz * Math.cos(a);
      const pos: Vec3 = [x, w.ground(x, z), z];
      const before: Vec3 = [...pos];
      resolvePlayerCollisions(w, pos, PLAYER_RADIUS, near);
      resolvePlayerVsStructures(w, pos, pos[1], PLAYER_RADIUS, 1.5, near);
      const moved = Math.hypot(pos[0] - before[0], pos[2] - before[2]);
      if (moved < 0.05 && !w.wet(pos[0], pos[2], PLAYER_RADIUS)) return before;
      fallback ??= w.wet(pos[0], pos[2]) ? null : pos;
    }
    return strict ? null : (fallback ?? [e.pos[0], e.pos[1], e.pos[2]]);
  }

  /** The driver gets out and stands beside the car (or pops away when there is no room). */
  private hopOut(p: Entity, car: Entity, fig: Figure): void {
    const w = this.engine.world;
    const seat = p.anchor?.slice(1) ?? '';
    w.detach(p.id);
    p.hidden = false;
    // made smaller to fit under the roof: their own size again
    if (p.state.traffic === true) standUp(p);
    const spot = this.besideSpot(car, fig, seat, p, true);
    // (the world's own driver getting out is the player's doing, so it is logged; traffic's own is this client's)
    const run = (steps: ResolvedStep[], id: string) => (p.local ? this.engine.run(steps, id) : this.engine.runInput(steps));
    if (!spot) {
      run([{ op: 'par', do: [{ op: 'effect', name: 'sparkle', id: p.id, dur: 0.8 }, { op: 'remove', id: p.id, how: 'pop' }] }], `drive_pop_${this.engine.nextKey()}`);
      return;
    }
    p.pos = [spot[0], w.ground(spot[0], spot[2]), spot[2]];
    // facing away from the car, a bit put out; then off for a walk
    p.yaw = Math.round((Math.atan2(spot[0] - car.pos[0], spot[2] - car.pos[2]) * 180) / Math.PI);
    p.state = { ...p.state, wander: true, stay: true };
    delete p.state.traffic;
    run([{ op: 'par', do: [{ op: 'anim', id: p.id, name: 'hop', times: 1 }, { op: 'say', id: p.id, text: 'Hey! My car!', dur: 1.6 }] }], `drive_out_${this.engine.nextKey()}`);
  }

  /** Someone the car runs into leaps aside, off its path, to whichever side they are on. */
  private dodge(o: Entity, x: number, z: number, hx: number, hz: number, hw: number): void {
    if (this.engine.scheduler.isClaimed(o.id, 'xz')) return;
    const lat = (o.pos[0] - x) * -hz + (o.pos[2] - z) * hx;
    const side = lat >= 0 ? 1 : -1;
    const k = side * (hw + 1.6) - lat;
    const tx = o.pos[0] - hz * k + hx * 1.5, tz = o.pos[2] + hx * k + hz * 1.5;
    const w = this.engine.world;
    const human = o.kind !== 'animal';
    const steps: ResolvedStep[] = [{ op: 'par', do: [{ op: 'move', id: o.id, to: { rel: 'near', of: 'player', height: 'ground' }, speed: 'run', style: 'hop', dest: [tx, w.ground(tx, tz), tz] }, { op: 'say', id: o.id, text: human ? 'Whoa!' : '!!', dur: 1 }] }];
    // the player's driving made the world's own people leap: logged, like any of the player's doing
    if (o.local) this.engine.run(steps, `drive_dodge_${this.engine.nextKey()}`);
    else this.engine.runInput(steps);
  }

  /** Things within r of a point (for collisions), leaving some out. */
  private nearby(at: Vec3, r: number, skip: Set<string>): Entity[] {
    const out: Entity[] = [];
    for (const e of this.engine.world.entities.values()) {
      if (skip.has(e.id) || e.parent) continue;
      const reach = r + (e.structure ? structureRadius(e.structure, e.scale) : 6);
      if (Math.abs(e.pos[0] - at[0]) > reach || Math.abs(e.pos[2] - at[2]) > reach) continue;
      out.push(e);
    }
    return out;
  }

  /** The car you drive as something traffic keeps clear of (or you on foot when not driving). */
  body(): Body {
    const c = this.car;
    if (c) return { x: c.e.pos[0], z: c.e.pos[2], hw: c.hw, hl: c.hl, heading: c.heading };
    const p = this.engine.world.player.pos;
    return { x: p[0], z: p[2], hw: PLAYER_RADIUS, hl: PLAYER_RADIUS, heading: 0 };
  }

  /** Each frame: tell traffic where you are, and (now and then) which car you could get into. */
  tick(dt: number): Entity | null {
    if (this.traffic) this.traffic.player = this.body();
    this.nearIn -= dt;
    if (!this.car && this.nearIn <= 0) {
      this.nearIn = 0.15;
      this.near = this.nearest();
    }
    return this.car ? null : this.near;
  }

  /** One step of driving: arcade physics, then bump out of whatever it hit. */
  update(dt: number, input: DriveInput): void {
    const c = this.car;
    if (!c) return;
    const w = this.engine.world;
    if (w.get(c.e.id) !== c.e || c.e.parent) {
      // the car went away (a command removed it, or an undo put back a copy of it as it was): you are on foot again
      this.car = null;
      if (c.you) this.engine.removeEntity(c.you);
      // still here (hung on something by a command), or a copy from while you drove it or after you left it: parked,
      // its riders keeping their seats for next time. A copy from before you took it is just as it was then: a
      // traffic car drives on with its people, a town vehicle stands at its kerb
      const copy = w.get(c.e.id);
      if (this.traffic) this.traffic.driving = null;
      if (copy && (copy.state.driven === true || copy.state.parked === true)) {
        if (c.riders.length) this.traffic?.seated.set(copy.id, c.riders);
        this.traffic?.park(copy.id);
      } else if (copy && copy.state.traffic === true && !copy.parent && this.traffic && !this.traffic.adopt(copy)) {
        // a traffic car from before you took it, off the road: parked there, whoever sat in it still in it
        this.traffic.seated.set(copy.id, ridersOf(copy, figureFor(copy.word), w.children(copy.id)));
        this.traffic.park(copy.id);
      }
      this.opts.onChange?.(false);
      return;
    }
    dt = Math.min(dt, 0.1);
    const e = c.e;
    const throttle = clamp(input.throttle, -1, 1);
    c.steer += clamp(clamp(input.steer, -1, 1) - c.steer, -dt * 5, dt * 5);
    let v = c.v;
    if (input.handbrake) v -= Math.sign(v) * Math.min(Math.abs(v), HANDBRAKE * dt);
    else if (throttle > 0) {
      if (v < -0.3) v = Math.min(0, v + BRAKES * throttle * dt);
      else v = Math.min(TOP_SPEED, v + ENGINE * throttle * Math.max(0.05, 1 - (Math.max(0, v) / (TOP_SPEED + 1)) ** 2) * dt);
    } else if (throttle < 0) {
      if (v > 0.3) v = Math.max(0, v + BRAKES * throttle * dt);
      else v = Math.max(-REVERSE, v + 5 * throttle * dt);
    } else v -= Math.sign(v) * Math.min(Math.abs(v), (1.4 + 0.012 * v * v) * dt);
    // steering: a bicycle model, the wheels turning less the faster it goes; the handbrake swings the tail
    const wheelbase = Math.max(1.4, c.hl * 1.15);
    const lock = 0.6 / (1 + Math.abs(v) / 9);
    const rate = (v / wheelbase) * Math.tan(c.steer * lock) * (input.handbrake ? 1.4 : 1);
    c.heading -= rate * dt;
    const hx = Math.sin(c.heading), hz = Math.cos(c.heading);
    const old: Vec3 = [...e.pos];
    let x = e.pos[0] + hx * v * dt;
    let z = e.pos[2] + hz * v * dt;
    // the edge of the world, and water
    const lim = w.radius - 2;
    const r = Math.hypot(x, z);
    if (r > lim) {
      x *= lim / r;
      z *= lim / r;
      v *= 0.5;
    }
    // the nose and tail too: a long truck is not let out over the water
    const reach = Math.max(0, c.hl - c.hw);
    if (w.wet(x, z, c.hw) || w.wet(x + hx * reach, z + hz * reach, c.hw) || w.wet(x - hx * reach, z - hz * reach, c.hw)) {
      x = old[0];
      z = old[2];
      v = -v * 0.2;
    }
    // the footprint as circles along its length, each pushed out of buildings, big things and other cars
    const rad = Math.max(0.3, c.hw * 0.95);
    const n = Math.max(2, Math.ceil((2 * Math.max(0, c.hl - rad)) / (rad * 1.2)) + 1);
    const skip = new Set([e.id]);
    const near = this.nearby([x, 0, z], c.hl + 4, skip);
    const bodyH = clamp(c.h, 1, 4);
    let push = [0, 0];
    let support = w.ground(x, z);
    const bumps: Bump[] = [];
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0 : -1 + (2 * i) / (n - 1);
        const along = t * Math.max(0, c.hl - rad);
        const pos: Vec3 = [x + hx * along, e.pos[1], z + hz * along];
        const before: Vec3 = [...pos];
        const got = resolvePlayerCollisions(w, pos, rad, near);
        if (pass === 0) bumps.push(...got);
        const contact = resolvePlayerVsStructures(w, pos, w.ground(pos[0], pos[2]), rad, bodyH, near);
        if (i === Math.floor(n / 2)) support = Math.max(support, contact.support);
        const dx = pos[0] - before[0], dz = pos[2] - before[2];
        x += dx;
        z += dz;
        push = [push[0] + dx, push[1] + dz];
      }
    }
    const pl = Math.hypot(push[0], push[1]);
    if (pl > 0.002) {
      // into it: slow down, and bounce back off a hard hit
      const into = -(hx * push[0] + hz * push[1]) / pl * Math.sign(v);
      if (into > 0.5 && Math.abs(v) > 4) {
        this.opts.onCrash?.(Math.min(1, Math.abs(v) / 14));
        v = -v * 0.3;
      } else if (into > 0) v *= Math.max(0, 1 - into * 0.6 * Math.min(1, dt * 20));
    }
    // people and animals jump out of the way; what rides on a car it hits rattles
    this.bumpCool -= dt;
    if (bumps.length && Math.abs(v) > 1 && this.bumpCool <= 0) {
      this.bumpCool = 0.2;
      for (const b of bumps) {
        const o = w.get(b.id);
        if (o && !b.blocked && (o.kind === 'human' || o.kind === 'humanoid' || o.kind === 'animal')) this.dodge(o, x, z, hx, hz, c.hw);
      }
      this.engine.bump(bumps.filter((b) => b.blocked));
    }
    // on the ground (up kerbs and onto patios at once, down off them falling)
    let y = e.pos[1];
    if (y > support + 0.02) {
      c.vy -= GRAVITY * dt;
      y = Math.max(support, y + c.vy * dt);
    } else {
      y = support;
      c.vy = 0;
    }
    c.v = v;
    // where driving put it: an input, like the player's own position
    this.engine.vehicle(e.id, [x, y, z], (c.heading * 180) / Math.PI + (c.fig.view === 'side' ? 90 : 0));
    placeRiders(this.engine, e, c.fig, c.riders);
    // you ride along
    const p = w.player;
    p.pos = [x, y, z];
  }

  /** The chase camera for this frame. */
  camera(dt: number, look: [number, number], sens: number): CameraPose {
    const c = this.car;
    if (!c) return this.cam.pose;
    return this.cam.update(dt, { x: c.e.pos[0], y: c.e.pos[1], z: c.e.pos[2], heading: c.heading, hl: c.hl, h: c.h, v: c.v }, look, sens);
  }
}

/** The Drive / Get out button over the scene (and the E key's hint on a desktop). */
export class DriveButton {
  readonly el: HTMLButtonElement;
  private label = '';

  constructor(hud: HTMLElement, onPress: () => void, private readonly keyHint: boolean) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'drive-btn';
    b.hidden = true;
    b.style.cssText =
      'position:absolute;left:50%;bottom:calc(max(10px, env(safe-area-inset-bottom)) + 104px);transform:translateX(-50%);' +
      'padding:10px 22px;border:3px solid var(--ink, #2b2b2b);border-radius:14px;background:var(--accent, #ffd34d);color:var(--ink, #2b2b2b);' +
      'font:inherit;font-size:16px;font-weight:800;box-shadow:3px 4px 0 rgba(43,43,43,.25);cursor:pointer;z-index:4;touch-action:manipulation;';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      b.blur();
      onPress();
    });
    hud.appendChild(b);
    this.el = b;
  }

  /** Show "Drive the car" when one is near, "Get out" while driving, nothing otherwise. */
  set(near: Entity | null, driving: boolean): void {
    const text = driving ? 'Get out' : near ? `Drive the ${near.label}` : '';
    const label = text && this.keyHint ? `${text} (E)` : text;
    if (label === this.label) return;
    this.label = label;
    this.el.textContent = label;
    this.el.hidden = !label;
  }
}

/** How far a thing is drawn in the town (small things near, big things far), for where cars may appear. */
export function drawDistance(scene: { cullRadius: number; cullPerMetre?: number; cullFar?: number }, e: Entity): number {
  if (scene.cullRadius === Infinity) return 200;
  const fig = figureFor(e.word);
  const size = fig ? Math.max(fig.heightM, 2 * Math.max(fig.halfW, fig.halfD)) * e.scale : 2;
  return Math.min(scene.cullFar ?? Infinity, scene.cullRadius + size * (scene.cullPerMetre ?? 0)) + 8;
}

/** Pictures the town's own things already have, by word (traffic and you take theirs). */
export function townSprites(engine: Engine): (word: string, kind: Kind) => SpriteRef | null {
  const map = new Map<string, SpriteRef>();
  for (const e of engine.world.entities.values()) if (e.sprite.file && !map.has(e.word)) map.set(e.word, e.sprite);
  return (word) => {
    const s = map.get(word);
    return s ? { ...s } : null;
  };
}

/** Throttle and steering from the walking axes ([strafe, forward]; the joystick goes to 2 for running). */
export function driveInput(move: [number, number], handbrake: boolean): DriveInput {
  return { throttle: clamp(move[1], -1, 1), steer: clamp(move[0], -1, 1), handbrake };
}

