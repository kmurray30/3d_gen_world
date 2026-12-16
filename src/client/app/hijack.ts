/**
 * While a command drives the player's body (engine/body.ts, "I pick up the cheese"), the player rides along: their
 * own walking is held off and counts as struggle, which drains when they let go. Looking round is never struggle:
 * they may look about all they like while it runs (app/ride-cam.ts).
 * Pushed for STRUGGLE_S, the command gives up and they have their body back where it stands (the engine's logged
 * `free('struggle')`). Sat on something with no command running, a push to walk gets up (`free('stand')`). In
 * first person the view looks where the body's hands go while it reaches, and ahead while it walks.
 */
import type { Engine } from '../../shared/engine/index';
import type { Vec3 } from '../../shared/types';
import { PLAYER_BODY, bodyPart } from '../../shared/engine/body';

/** Seconds of steady pushing before a command lets go. */
export const STRUGGLE_S = 1.2;
/** Struggle drains this many times faster than it builds. */
const DRAIN = 1.5;

/** What the player's input did this frame. */
export type HijackState = 'none' | 'ride' | 'resist' | 'free' | 'sit' | 'stand';

export class Hijack {
  /** Seconds of struggle built up. */
  struggle = 0;

  /** Read this frame's input while the player has a body (`none` when they don't, and their input is theirs). */
  update(engine: Engine, dt: number, move: [number, number]): HijackState {
    if (!engine.body) {
      this.struggle = 0;
      return 'none';
    }
    const push = Math.hypot(move[0], move[1]) > 0.15;
    if (!engine.hijacked) {
      this.struggle = 0;
      if (!push) return 'sit';
      engine.free('stand');
      return 'stand';
    }
    this.struggle = push ? this.struggle + dt : Math.max(0, this.struggle - dt * DRAIN);
    if (this.struggle >= STRUGGLE_S) {
      this.struggle = 0;
      engine.free('struggle');
      return 'free';
    }
    return push ? 'resist' : 'ride';
  }
}

/**
 * The pitch from a first-person eye at `eye` down (or up) to the hand the body reaches out with, or null while no
 * reach holds a hand out (app/ride-cam.ts tilts toward it, a little).
 */
export function reachPitch(engine: Engine, eye: Vec3): number | null {
  const b = engine.body;
  const ik = engine.world.transient.get(PLAYER_BODY)?.ik;
  if (!b || !ik || ik.w < 0.05) return null;
  const at = engine.world.renderPos(b);
  const hands = [bodyPart(b, at, 'handR'), bodyPart(b, at, 'handL')].filter((x): x is Vec3 => !!x);
  if (!hands.length) return null;
  // the hand further from the eye is the one reaching out
  const far = hands.reduce((a, h) => (Math.hypot(h[0] - eye[0], h[2] - eye[2]) > Math.hypot(a[0] - eye[0], a[2] - eye[2]) ? h : a));
  const d = Math.max(0.15, Math.hypot(far[0] - eye[0], far[2] - eye[2]));
  return Math.atan2(far[1] - eye[1], d) * 0.85;
}
