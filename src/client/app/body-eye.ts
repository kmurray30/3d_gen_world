/**
 * Where the first-person eye is while the player's body sits, lies or rides on something (engine/body.ts): at the
 * body's real eye, but no higher over the seat than half its height and a little over it, under whatever hangs
 * over it (the top bunk over the bottom one) and over the ground. The view never turns by itself: where the player
 * looks is theirs; getting on and off, the camera glides from where it was (app/camera.ts `glide`).
 */
import type { Vec3 } from '../../shared/types';
import { clamp } from '../../shared/engine/math';

/** The eye stays this far under what hangs over it, and this far over the ground and the seat. */
const HEAD_GAP = 0.14;
const FLOOR_GAP = 0.3;
/** Seated, the eye is no higher over the seat than this share of the body's height. */
const SEATED_EYE = 0.5;

/** What the eye sees of a seated body this frame. */
export interface SeatFrame {
  /** Where the body's feet point is drawn (on the seat). */
  root: Vec3;
  /** Where its eyes really are as it is posed. */
  eye: Vec3;
  /** Its height standing (metres). */
  heightM: number;
  /** Ground height under it. */
  ground: number;
  /** Highest the eye may be (the underside of what hangs over it), Infinity for open sky. */
  ceiling: number;
}

/** The first-person eye for a seated body. */
export function seatEye(f: SeatFrame): Vec3 {
  const y = clamp(f.eye[1], f.root[1] + FLOOR_GAP, f.root[1] + SEATED_EYE * f.heightM);
  return [f.eye[0], Math.max(f.ground + FLOOR_GAP, Math.min(y, f.ceiling - HEAD_GAP)), f.eye[2]];
}
