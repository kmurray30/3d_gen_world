/**
 * The player's walking while they have a body (engine/body.ts). Doing something where they stand, the body is
 * rooted: it goes where they walk, and their input is theirs. Sat on something (or lying, or on a ride the pad does
 * not steer) with no command taking them anywhere, a push to walk gets up (`free('stand')`). Only while a command
 * takes the body somewhere (a walk of their own, "I walk to the barn") is their walking held off: it counts as
 * struggle, which drains when they let go, and pushed for STRUGGLE_S the command gives up and they have their body
 * back where it stands (the logged `free('struggle')`). Looking round is never struggle.
 */
import type { Engine } from '../../shared/engine/index';

/** Seconds of steady pushing before a command lets go. */
export const STRUGGLE_S = 1.2;
/** Struggle drains this many times faster than it builds. */
const DRAIN = 1.5;

/** What the player's input did this frame. */
export type HijackState = 'none' | 'ride' | 'resist' | 'free' | 'sit' | 'stand';

export class Hijack {
  /** Seconds of struggle built up. */
  struggle = 0;

  /** Read this frame's input (`none` when it is theirs: no body, or a body that stays where they stand). */
  update(engine: Engine, dt: number, move: [number, number]): HijackState {
    if (!engine.body || engine.rooted) {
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
