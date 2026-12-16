/**
 * Riding and driving by the player (design: "As built (riding and driving)"). Sat on something rideable that can
 * go (a horse, a bike, a skateboard, a scooter, a hoverboard, a car, a dump truck), the player's walking steers it
 * instead of getting them off: forward and back on the pad set its speed (past the run ring, a horse gallops and a
 * car floors it), left and right turn it. A mount and a hoverboard turn on the spot, slowly; anything on wheels
 * turns only while it rolls, like a car. It goes on the ground, stops at walls, things and water, plays its gait or
 * turns its wheels, and the rider, attached to its seat, goes with it; the player's view turns with it.
 *
 * The steering is the engine's: the client logs what the pad says (`Engine.steer`, a logged input) and each logic
 * step moves the ride by it (`rideStep`), so a replay steers the same way and ends in the same place.
 */
import type { Entity, Vec3 } from '../types';
import type { Figure } from '../figure/types';
import type { Engine } from './index';
import { figureOfEntity } from './transform';
import { restFacing } from '../figure/pose';
import { moverBody, pushOut, type MoverBody } from './collide';
import { endTravel, gaitSpeed, travel } from './gait';
import { PLAYER_BODY } from './body';
import { DEG } from './math';

/** What the player's pad says to a ride: `throttle` -1 (back) .. 1 (the ring's edge) .. 2 (past it, flat out);
 *  `turn` -1 (left) .. 1 (right). */
export interface SteerInput {
  throttle: number;
  turn: number;
}

/** How a kind of ride goes. Speeds in m/s, rates in rad/s. */
export interface RideProfile {
  /** `rate`: turns at a rate of its own, on the spot too (a mount, a hoverboard); `wheels`: turns by its speed (a
   *  car, a bike, a board). */
  turns: 'rate' | 'wheels';
  /** Speed at the ring's edge, and flat out past it. */
  cruise: number;
  top: number;
  reverse: number;
  accel: number;
  brake: number;
  /** Coasting to a stop with nothing pushed. */
  coast: number;
  /** `rate`: how fast it turns standing, and going. */
  spin: number;
  turnRate: number;
  /** `wheels`: front to back wheels, and how far the front ones lock (radians). */
  wheelbase: number;
  lock: number;
}

const LIVING = new Set(['animal', 'human', 'humanoid']);

/** How this thing goes when ridden. */
export function rideProfile(e: Entity, fig: Figure | null): RideProfile {
  const hl = fig ? Math.max(fig.halfD, fig.view === 'front' ? fig.halfW : 0) * e.scale : 1;
  if (LIVING.has(e.kind)) {
    // a mount walks, trots at the ring's edge and gallops past it, by its legs (a pony is slower than a horse)
    return { turns: 'rate', cruise: gaitSpeed(e, 2), top: gaitSpeed(e, 6.5), reverse: gaitSpeed(e, 0.7), accel: 3, brake: 6, coast: 3, spin: 0.9, turnRate: 1.5, wheelbase: 0, lock: 0 };
  }
  const w = e.word;
  if (/hover/.test(w)) return { turns: 'rate', cruise: 3, top: 6, reverse: 1.5, accel: 3, brake: 5, coast: 2, spin: 1.6, turnRate: 1.8, wheelbase: 0, lock: 0 };
  if (fig && fig.halfD * e.scale >= 0.8) {
    // a car, a truck, a tractor: big, quick, and turns only while it rolls
    const big = fig.halfD * e.scale > 3;
    return { turns: 'wheels', cruise: big ? 9 : 12, top: big ? 16 : 22, reverse: 5, accel: big ? 4 : 6, brake: 12, coast: 1.5, spin: 0, turnRate: 0, wheelbase: Math.max(1.4, hl * 1.15), lock: 0.6 };
  }
  const motor = /^(scooter|moped|motorbike|motorcycle|go.?kart|quad bike|atv)$/.test(w);
  const bike = /bike|bicycle|cycle/.test(w);
  return {
    turns: 'wheels',
    cruise: motor ? 6 : bike ? 4.5 : 3.5,
    top: motor ? 12 : bike ? 9 : 7,
    reverse: 1.2,
    accel: motor ? 4 : 3,
    brake: 6,
    coast: motor ? 1.5 : 1,
    spin: 0,
    turnRate: 0,
    wheelbase: Math.max(0.6, hl * 1.6),
    lock: 0.55,
  };
}

/** What the player's body sits or stands on that steering moves: a rideable thing (not a building's seat), or
 *  undefined (a chair: moving stands them up). */
export function mountOf(engine: Engine): Entity | undefined {
  const b = engine.world.get(PLAYER_BODY);
  const m = b?.parent ? engine.world.get(b.parent) : undefined;
  if (!m || m.structure || m.parent || m.hidden) return undefined;
  return engine.props(m)?.flags?.includes('rideable') ? m : undefined;
}

/** The ride the player steers, step to step. */
export interface RideState {
  id: string;
  /** Forward speed (negative backing up). */
  v: number;
  /** The front wheels' turn, eased toward the pad's. */
  steer: number;
  /** Where the last step left it: anything else moving it (a command, an undo) stops it dead. */
  at: Vec3;
  body: MoverBody;
  profile: RideProfile;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The speed the pad asks for. */
export function wantedSpeed(p: RideProfile, throttle: number): number {
  if (throttle > 0) return throttle <= 1 ? p.cruise * throttle : p.cruise + (p.top - p.cruise) * Math.min(1, throttle - 1);
  if (throttle < 0) return p.reverse * Math.max(-1, throttle);
  return 0;
}

/**
 * One logic step of the player's ride: speed toward what the pad asks, turned by it, moved along the ground and
 * pushed out of what it meets (slowing for it), its gait or wheels going, the player's view turned with it.
 * Returns the ride's state (null when there is nothing to steer).
 */
export function rideStep(engine: Engine, prev: RideState | null, input: SteerInput, dt: number): RideState | null {
  const w = engine.world;
  const e = mountOf(engine);
  if (!e || engine.hijacked || engine.scheduler.isClaimed(e.id, 'xz') || engine.scheduler.isClaimed(e.id, 'y')) {
    if (prev) endTravel(engine, prev.id);
    return null;
  }
  const fig = figureOfEntity(e);
  let s = prev;
  if (!s || s.id !== e.id || s.at[0] !== e.pos[0] || s.at[1] !== e.pos[1] || s.at[2] !== e.pos[2]) {
    s = { id: e.id, v: 0, steer: 0, at: [...e.pos], body: moverBody(e, { skip: [PLAYER_BODY], player: false }), profile: rideProfile(e, fig) };
  }
  const p = s.profile;
  // speed
  const want = wantedSpeed(p, clamp(input.throttle, -1, 2));
  const dv = want - s.v;
  const rate = want === 0 ? p.coast : Math.sign(dv) === Math.sign(s.v) || s.v === 0 ? p.accel : p.brake;
  s.v += clamp(dv, -rate * dt, rate * dt);
  if (Math.abs(s.v) < 1e-3 && want === 0) s.v = 0;
  // turning
  const turn = clamp(input.turn, -1, 1);
  s.steer += clamp(turn - s.steer, -dt * 5, dt * 5);
  // sat still with the pad let go: it stands where it is (not nudged out of what it is parked against)
  if (s.v === 0 && turn === 0 && s.steer === 0) {
    endTravel(engine, e.id);
    return s;
  }
  let yawRate: number;
  if (p.turns === 'rate') yawRate = s.steer * (p.spin + (p.turnRate - p.spin) * Math.min(1, Math.abs(s.v) / Math.max(0.1, p.cruise)));
  else yawRate = (s.v / p.wheelbase) * Math.tan(s.steer * (p.lock / (1 + Math.abs(s.v) / 9)));
  const side = fig?.view === 'side';
  let heading = (fig ? restFacing(e, fig) : (e.yaw ?? 0)) * DEG;
  const dh = -yawRate * dt;
  heading += dh;
  const wrapDeg = (a: number) => Math.round((((((a + 180) % 360) + 360) % 360) - 180) * 1e4) / 1e4;
  if (dh !== 0 || (side && e.flip)) {
    e.yaw = wrapDeg(heading / DEG + (side ? 90 : 0));
    e.flip = false;
    // what rides on it (the rider, a load) turns with it: an attached thing's yaw is its own, in world axes
    if (dh !== 0) for (const c of w.children(e.id)) c.yaw = wrapDeg((c.yaw ?? 0) + dh / DEG);
  }
  // along the ground, the way it now faces
  const hx = Math.sin(heading), hz = Math.cos(heading);
  const old: Vec3 = [...e.pos];
  const pos: Vec3 = [old[0] + hx * s.v * dt, old[1], old[2] + hz * s.v * dt];
  const lim = w.radius - 2;
  const r = Math.hypot(pos[0], pos[2]);
  if (r > lim) {
    pos[0] *= lim / r;
    pos[2] *= lim / r;
  }
  if (w.wet(pos[0], pos[2], s.body.r)) {
    pos[0] = old[0];
    pos[2] = old[2];
    s.v = 0;
  }
  const push = pushOut(w, e, s.body, pos);
  const pl = Math.hypot(push.x, push.z);
  if (pl > 1e-4 && s.v !== 0) {
    // into what it hit: it slows, and stops dead against a wall it drives straight at
    const into = (-(hx * push.x + hz * push.z) / pl) * Math.sign(s.v);
    if (into > 0) s.v *= Math.max(0, 1 - into * Math.min(1, dt * 20));
  }
  pos[1] = w.ground(pos[0], pos[2]);
  e.pos = pos;
  s.at = [...pos];
  const dist = (pos[0] - old[0]) * hx + (pos[2] - old[2]) * hz;
  // a mount turning on the spot steps round; one standing still stands
  const stepping = Math.abs(dist) > 1e-4 ? dist : Math.abs(dh) > 1e-4 && p.turns === 'rate' ? Math.abs(dh) * Math.max(0.3, s.body.len + s.body.r) : 0;
  if (stepping) travel(engine, e, stepping, dt);
  else endTravel(engine, e.id);
  // the rider's view turns with it
  const pl2 = w.player;
  pl2.yaw = Math.atan2(Math.sin(pl2.yaw + dh), Math.cos(pl2.yaw + dh));
  // it is the player's now: idle life does not walk it home
  engine.idle.forget(e.id);
  return s;
}
