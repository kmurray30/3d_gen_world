/**
 * While a command drives the player's body (engine/body.ts, "I pick up the cheese"), the player rides along: their
 * own walking is held off and counts as struggle (a look round as a third of it), which drains when they let go.
 * Pushed for STRUGGLE_S, the command gives up and they have their body back where it stands (the engine's logged
 * `free('struggle')`). Sat on something with no command running, a push to walk gets up (`free('stand')`). In
 * first person the view looks where the body's hands go while it reaches, and ahead while it walks.
 */
import type { Engine } from '../../shared/engine/index';
import type { Vec3 } from '../../shared/types';
import { PLAYER_BODY, bodyPart } from '../../shared/engine/body';

/** Seconds of steady pushing before a command lets go. */
export const STRUGGLE_S = 1.2;
/** A look round counts this much of a push. */
const LOOK_WEIGHT = 0.35;
/** Struggle drains this many times faster than it builds. */
const DRAIN = 1.5;

/** What the player's input did this frame. */
export type HijackState = 'none' | 'ride' | 'resist' | 'free' | 'sit' | 'stand';

export class Hijack {
  /** Seconds of struggle built up. */
  struggle = 0;

  /** Read this frame's input while the player has a body (`none` when they don't, and their input is theirs). */
  update(engine: Engine, dt: number, move: [number, number], look: [number, number]): HijackState {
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
    const w = push ? 1 : Math.hypot(look[0], look[1]) > 1.5 ? LOOK_WEIGHT : 0;
    this.struggle = w > 0 ? this.struggle + dt * w : Math.max(0, this.struggle - dt * DRAIN);
    if (this.struggle >= STRUGGLE_S) {
      this.struggle = 0;
      engine.free('struggle');
      return 'free';
    }
    return w > 0 ? 'resist' : 'ride';
  }
}

/**
 * The pitch a first-person view eases to while a command drives the body, its eyes at `eye`: down at its hands while
 * a reach holds them out, else a little below ahead.
 */
export function ridePitch(engine: Engine, eye: Vec3): number {
  const b = engine.body;
  const ik = engine.world.transient.get(PLAYER_BODY)?.ik;
  if (!b || !ik || ik.w < 0.05) return -0.12;
  const at = engine.world.renderPos(b);
  const r = bodyPart(b, at, 'handR');
  const l = bodyPart(b, at, 'handL');
  const hands = [r, l].filter((x): x is Vec3 => !!x);
  if (!hands.length) return -0.12;
  // the hand further from the eye is the one reaching out
  const far = hands.reduce((a, h) => (Math.hypot(h[0] - eye[0], h[2] - eye[2]) > Math.hypot(a[0] - eye[0], a[2] - eye[2]) ? h : a));
  const d = Math.max(0.15, Math.hypot(far[0] - eye[0], far[2] - eye[2]));
  return Math.max(-1.1, Math.min(0.2, Math.atan2(far[1] - eye[1], d) * 0.85));
}
