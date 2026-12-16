/**
 * Walking by distance (design §7.5). A move's speed is Froude-scaled to the walker's leg (`gaitSpeed`), and each
 * step of a move calls `travel` once with the distance it went: it turns the thing's wheels, and for a figure that
 * walks, swims, hops or flutters it keeps the locomotion clip in `Transient.clip`, its phase advanced by
 * `distance / cycle length` (the stride sampled from the clip), so the planted feet stay where they are on the
 * ground. Views and poses read the clip from there. New move tasks call the same two functions. A pose a reach
 * left held lets go as the figure walks off.
 */
import type { Entity } from '../types';
import type { Engine } from './index';
import type { Figure } from '../figure/types';
import { figureOfEntity } from './transform';
import { gaitOf, hasWings, legLength, planClips } from '../figure/gaits';
import { MAN_LEG, WALK_FLOOR, chooseLocomotion, clipsOf, cycleLength } from '../figure/anim';
import { turnWheels } from './wheels';

const LIVING = new Set<string>(['animal', 'human', 'humanoid']);

/** A figure that moves on legs, fins or coils, or flies on wings, by its body plan. */
function walker(e: Entity): Figure | null {
  if (!LIVING.has(e.kind)) return null;
  const fig = figureOfEntity(e);
  return fig && gaitOf(fig) ? fig : null;
}

/**
 * A base speed at a man's size (a speed word, a kind's default) for this thing: times √(L·s / 0.648) for a living
 * figure with leg length L at scale s, but walking never below 0.6 m/s (decision 4(b)). Flying and anything not
 * alive keep the base speed.
 */
export function gaitSpeed(e: Entity, base: number, style?: string): number {
  if (!Number.isFinite(base) || style === 'fly') return base;
  const fig = walker(e);
  if (!fig) return base;
  const v = base * Math.sqrt((legLength(fig) * e.scale) / MAN_LEG);
  return Math.max(v, Math.min(WALK_FLOOR, base));
}

/**
 * One step of a move: `dist` metres forward (negative backs up) in `dt` seconds, in `style` (a MoveAction's:
 * walk, hop, fly, slide). Turns its wheels; for a figure with a gait, sets or advances its locomotion clip.
 * Returns whether the figure now animates its own travel (the caller drops its generic bob).
 */
export function travel(engine: Engine, e: Entity, dist: number, dt: number, style?: string): boolean {
  const fig = figureOfEntity(e);
  turnWheels(engine.world, e.id, fig, dist, e.scale);
  if (style === 'slide') return false;
  const g = walker(e);
  if (!g || dt <= 0) return false;
  const v = Math.abs(dist) / dt;
  const tr = engine.world.trans(e.id);
  // walking off lets go of a pose a reach left held (a salute, a crouch), over 0.3 s
  if (tr.ik && dist !== 0) {
    tr.ik.w -= dt / 0.3;
    if (tr.ik.w <= 0) delete tr.ik;
  }
  const prev = tr.clip?.name;
  let name: string = style === 'fly' ? (hasWings(g) ? chooseLocomotion(g, e.scale, v, prev, true) : '') : chooseLocomotion(g, e.scale, v, prev);
  if (style === 'hop' && planClips(g).has('hopping')) name = 'hopping';
  // standing still inside a move (a chase waiting) keeps the step it was in
  if (name === 'idle') name = prev ?? '';
  if (!name || !clipsOf(g).has(name)) {
    delete tr.clip;
    return false;
  }
  const len = cycleLength(g, name, e.scale, v);
  // distance moves a gait on (backing up, back), wings keep their own time
  const rate = len > 0 ? dist / dt / len : 1 / clipsOf(g).get(name)!.dur;
  const clip = tr.clip && tr.clip.name === name ? tr.clip : { name, t0: engine.time, rate, phase: tr.clip?.phase ?? 0 };
  clip.rate = rate;
  clip.phase += rate * dt;
  tr.clip = clip;
  return true;
}

const warmed = new WeakSet<Figure>();

/**
 * Work out the gaits of living things not yet seen, for at most `budgetMs` of wall time (at least one figure a
 * call): a figure's gait is derived the first time it walks, 5 to 25 ms on a desktop, which on a phone is a dropped
 * frame mid-walk. The client calls this once a frame from the start, so the cost lands while the world loads in.
 * Read-only: gaits are caches. Returns how many it did.
 */
export function warmGaits(engine: Engine, budgetMs = 1): number {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const t0 = now();
  let n = 0;
  for (const e of engine.world.entities.values()) {
    if (!LIVING.has(e.kind)) continue;
    const fig = figureOfEntity(e);
    if (!fig || warmed.has(fig)) continue;
    warmed.add(fig);
    if (gaitOf(fig)) planClips(fig);
    n++;
    if (now() - t0 >= budgetMs) break;
  }
  return n;
}

/** A move is over: its clip goes (the view goes back to standing). */
export function endTravel(engine: Engine, id: string): void {
  const tr = engine.world.transient.get(id);
  if (tr) delete tr.clip;
}
