/**
 * Where a walker stands to do something to a thing (design: "As built (approach)"). The exact spot a `use` or a
 * reach would like (the anchor's normal out by 0.75 of a reach, where the shoulder is over a low target) often lies
 * in something solid: the table the laptop is on, the counter under the toaster. Rather than walk into it, the
 * walker takes the nearest free spot round what it wants to reach, preferring its own side, and is happy to stand a
 * little short: the arm reaches toward the target from there (the IK clamps), and the act goes on.
 *
 * A handful of candidate spots, each one `pushOut` (collide.ts) against the walker's body, in a fixed order, so it
 * is cheap and replays the same.
 */
import type { Entity, Vec3 } from '../types';
import type { WorldModel } from './world';
import { pushOut, type MoverBody } from './collide';

/** Free when nothing pushes a body standing there by more than this. */
const FREE_M = 0.01;
/** Candidate rings round what it reaches for: this many angles each, at most this many rings past the first. */
const ANGLES = 16;
const RINGS = 6;

/** Whether a body standing at (x, z), at the height of its feet now, touches nothing solid. */
export function freeAt(world: WorldModel, e: Entity, body: MoverBody, x: number, z: number): boolean {
  const q: Vec3 = [x, e.pos[1], z];
  const push = pushOut(world, e, body, q);
  return Math.abs(push.x) + Math.abs(push.z) <= FREE_M;
}

/**
 * A free spot to stand near `want` for reaching toward `focus` (both on the ground; y is ignored): `want` itself
 * when it is free; else the free spot round `focus`, from as far out as `want` is and a ring at a time further, that
 * is nearest `want` and the walker (its own side of a table before the far one), and not within half a metre of a
 * spot it already `tried` and could not get to. Null when nothing round it is free.
 */
export function standSpot(world: WorldModel, e: Entity, body: MoverBody, want: Vec3, focus: Vec3, tried: ReadonlyArray<readonly [number, number]> = []): Vec3 | null {
  const away = (x: number, z: number) => tried.every(([tx, tz]) => Math.hypot(x - tx, z - tz) > 0.5);
  if (away(want[0], want[2]) && freeAt(world, e, body, want[0], want[2])) return [want[0], want[1], want[2]];
  const at = e.pos;
  const score = (x: number, z: number) => Math.hypot(x - want[0], z - want[2]) + 0.35 * Math.hypot(x - at[0], z - at[2]);
  let best: { x: number; z: number; s: number } | null = null;
  const consider = (x: number, z: number): boolean => {
    if (!away(x, z) || !freeAt(world, e, body, x, z)) return false;
    const s = score(x, z);
    if (!best || s < best.s - 1e-9) best = { x, z, s };
    return true;
  };
  // pushed straight out of what it is in: the nearer side of it
  const q: Vec3 = [want[0], at[1], want[2]];
  pushOut(world, e, body, q);
  consider(q[0], q[2]);
  const d0 = Math.max(Math.hypot(want[0] - focus[0], want[2] - focus[2]), body.r + 0.05);
  const step = Math.max(0.15, body.r);
  // the rings start at the walker's own bearing from the focus, so a tie goes to its side
  const a0 = Math.atan2(at[2] - focus[2], at[0] - focus[0]);
  let found = -1;
  for (let k = 0; k <= RINGS; k++) {
    const rad = d0 + k * step;
    let any = false;
    for (let i = 0; i < ANGLES; i++) {
      const a = a0 + (i * 2 * Math.PI) / ANGLES;
      if (consider(focus[0] + Math.cos(a) * rad, focus[2] + Math.sin(a) * rad)) any = true;
    }
    // one ring past the first that had a free spot, in case its side is nearer
    if (found >= 0) break;
    if (any) found = k;
  }
  if (!best) return null;
  const b = best as { x: number; z: number };
  return [b.x, world.ground(b.x, b.z), b.z];
}

/** Whether the straight way from where the walker stands to (x, z) is open: free every quarter metre along it (at
 *  most 24 looks; past them it is taken as shut, a long way being worth the walk round anyway). */
export function clearWay(world: WorldModel, e: Entity, body: MoverBody, x: number, z: number): boolean {
  const p = e.pos;
  const d = Math.hypot(x - p[0], z - p[2]);
  const n = Math.ceil(d / 0.25);
  if (n > 24) return false;
  for (let i = 1; i <= n; i++) if (!freeAt(world, e, body, p[0] + ((x - p[0]) * i) / n, p[2] + ((z - p[2]) * i) / n)) return false;
  return true;
}
