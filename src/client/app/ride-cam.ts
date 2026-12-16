/**
 * First person while a command moves the player's body (engine/body.ts): a calm view of what it does. The view keeps
 * looking where the player looked when it began, and they can look round all along (it never counts as fighting
 * the command: app/hijack.ts). Until they do, it turns gently toward where the body faces (at most YAW_RATE, so a
 * body turning round to sit swings the view over a second or two, not in a blink) and tilts a little toward a hand
 * that reaches. The eye rides the body's feet at the player's own eye height, so a lean, a stoop, a bow or a
 * gesture never rocks it; seated (or lying, or mounted) it is the body's real eye, damped. It never rolls, never
 * goes below the ground, and stays under whatever the body sits beneath (the top bunk over the bottom one).
 */
import type { Vec3 } from '../../shared/types';
import { PLAYER_EYE_HEIGHT } from '../../shared/types';
import { DEG, clamp } from '../../shared/engine/math';
import type { CameraPose } from './camera';

/** Fastest the view turns on its own toward where the body faces (radians a second). */
export const YAW_RATE = 1.4;
/** How far the view tilts on its own: down to see a hand reach low, up a little. */
export const AUTO_PITCH: [number, number] = [-0.8, 0.15];
/** How far the player may look up and down. */
export const LOOK_PITCH = 70 * DEG;
/** The eye stays this far under what hangs over it, and this far over the ground and the feet. */
const HEAD_GAP = 0.14;
const FLOOR_GAP = 0.3;
/** Seated, the eye is no higher over the seat than this share of the body's height. */
const SEATED_EYE = 0.5;
/** Damping rates (per second): along the ground, up and down, and of a seated eye (which also damps its gestures). */
const K_FLAT = 12;
const K_UP = 6;
const K_SEATED = 4;
/** Longest the eye waits outside a thing the body goes into before it follows anyway (seconds). */
const WAIT_S = 4;
/** A body that moved further than this in a frame was put somewhere: the eye goes at once. */
const SNAP = 3;

/** What the ride sees of the body this frame. */
export interface RideFrame {
  /** Where the body's feet are drawn. */
  root: Vec3;
  /** Where its eyes really are as it is posed (used while it is seated). */
  eye: Vec3;
  /** Its height standing (metres). */
  heightM: number;
  /** It sits, lies or rides on something. */
  seated: boolean;
  /** The view yaw that looks the way it faces. */
  facing: number;
  /** The pitch from the eye toward the hand that reaches, or null when none does. */
  reach: number | null;
  /** Ground height under it. */
  ground: number;
  /** Highest the eye may be (the underside of what hangs over it), Infinity for open sky. */
  ceiling: number;
  /** Whether the eye may be at a point (not inside a thing near the body); everywhere when left out. */
  clear?: (p: Vec3) => boolean;
}

const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class RideCam {
  active = false;
  readonly pose: CameraPose = { pos: [0, PLAYER_EYE_HEIGHT, 0], yaw: 0, pitch: 0 };
  /** The player looked round during this ride: the view is theirs until it ends. */
  looked = false;
  /** The pitch the player looked at when it began (the view tilts back to it after, unless they looked round). */
  startPitch = 0;
  /** Seconds the eye has waited outside a thing the body went into. */
  private held = 0;
  /** What it last saw of the body (for the console and tests). */
  last: RideFrame | null = null;

  /** Begin from the view as it is (where the eye is, where it looks). */
  start(pos: Vec3, yaw: number, pitch: number): void {
    this.active = true;
    this.looked = false;
    this.held = 0;
    this.pose.pos = [...pos];
    this.pose.yaw = yaw;
    this.pose.pitch = clamp(pitch, -LOOK_PITCH, LOOK_PITCH);
    this.startPitch = this.pose.pitch;
  }

  /** The ride is over: the view it ends on (the player takes it on from there). */
  end(): CameraPose {
    this.active = false;
    return this.pose;
  }

  /** The player looked round by this much (radians: turn, tilt up). */
  look(dYaw: number, dPitch: number): void {
    if (dYaw === 0 && dPitch === 0) return;
    this.looked = true;
    this.pose.yaw = wrap(this.pose.yaw + dYaw);
    this.pose.pitch = clamp(this.pose.pitch + dPitch, -LOOK_PITCH, LOOK_PITCH);
  }

  /** Follow the body for `dt` seconds. */
  update(dt: number, f: RideFrame): CameraPose {
    this.last = f;
    const p = this.pose;
    const want = rideEye(f);
    const far = Math.hypot(want[0] - p.pos[0], want[1] - p.pos[1], want[2] - p.pos[2]) > SNAP;
    const kf = f.seated ? K_SEATED : K_FLAT;
    const ku = f.seated ? K_SEATED : K_UP;
    const next: Vec3 = far ? want : [damp(p.pos[0], want[0], kf, dt), damp(p.pos[1], want[1], ku, dt), damp(p.pos[2], want[2], kf, dt)];
    // whatever the damping did, never under the ground or into what hangs over the body
    next[1] = clamp(next[1], f.ground + FLOOR_GAP, Math.max(f.ground + FLOOR_GAP, f.ceiling - HEAD_GAP));
    // the body goes where the eye cannot (into the frame of the bed it climbs): the eye waits where it is, out of
    // it, and comes on once the way is clear (if it is in something already, or has waited WAIT_S, it goes on)
    const wait = !far && !!f.clear && this.held < WAIT_S && !f.clear(next) && f.clear(p.pos);
    this.held = wait ? this.held + dt : 0;
    if (!wait) p.pos = next;
    if (!this.looked) {
      const d = wrap(f.facing - p.yaw);
      p.yaw = wrap(p.yaw + clamp(d * (1 - Math.exp(-2.5 * dt)), -YAW_RATE * dt, YAW_RATE * dt));
      const tilt = clamp(f.reach ?? -0.12, AUTO_PITCH[0], AUTO_PITCH[1]);
      p.pitch = damp(p.pitch, tilt, 2.5, dt);
    }
    return p;
  }
}

/**
 * Where the eye wants to be for a body this frame: standing or walking, over its feet at the player's own eye
 * height (a stoop, a lean, a bow and a gesture leave it be); seated, at its real eye, but no higher over the seat
 * than half its height, and no lower than a little over it. Kept under what hangs over it and over the ground.
 */
export function rideEye(f: RideFrame): Vec3 {
  let out: Vec3;
  if (f.seated) {
    const y = clamp(f.eye[1], f.root[1] + FLOOR_GAP, f.root[1] + SEATED_EYE * f.heightM);
    out = [f.eye[0], y, f.eye[2]];
  } else out = [f.root[0], f.root[1] + PLAYER_EYE_HEIGHT, f.root[2]];
  out[1] = Math.max(f.ground + FLOOR_GAP, Math.min(out[1], f.ceiling - HEAD_GAP));
  return out;
}
