/**
 * First person: how the player's own arms stand and where they sit, so they read like any game's (the forearms
 * coming in from the lower corners, the hands a little below and either side of the middle of the view) on a
 * laptop and on a phone held upright, whatever the avatar, and so nothing in their hands blocks the middle of the
 * view. Pure figure math (no three.js): the first-person view poses and places a copy of the avatar's figure by it.
 */
import type { PartPose, Vec3 } from '../../../shared/types';
import type { FigPart, Figure } from '../../../shared/figure/types';
import { add, apply, shapePoints, solve } from '../../../shared/figure/math';

/** A person's head (folded away in first person) and both arms down to the hands. */
const NEEDS = ['head', 'armR', 'armL', 'foreR', 'foreL', 'handR', 'handL'];

/** Whether a figure has a person's arms to show in first person. */
export function hasArms(fig: Figure): boolean {
  if (fig.rig !== 'biped' || fig.view !== 'front') return false;
  const names = new Set(fig.parts.map((p) => p.name));
  return NEEDS.every((n) => names.has(n));
}

/** The arms are drawn as if their owner were this tall, whatever the avatar, so they sit where an adult's would
 *  under the eye (which is always PLAYER_EYE_HEIGHT up). */
const HEIGHT = 1.75;

/**
 * The ready stance on a wide screen and on a phone held upright: the upper arms turned forward (`arm`, degrees
 * from hanging) and in (`in`), the elbows bent (`elbow`), and the figure moved `fwd` metres along the view and `up`
 * metres up from having its eyes (the middle of its head) at the camera. Searched for on the boy, girl, man, woman
 * and knight: on a laptop (70° tall, 16:9) both hands sit 14-19° below the middle of the view and 21-24° either
 * side, 0.40-0.46 m out, the forearms coming in from the lower corners; on a phone (80° tall, 390 by 844) 20-24°
 * below and 12-14° either side, 0.51-0.56 m out, with the shoulders (and a knight's pauldrons) kept below the
 * view. Screens in between blend the two by their shape.
 */
const WIDE = { arm: 85, elbow: 30, in: 10, fwd: 0.05, up: 0.06 };
const TALL = { arm: 85, elbow: 50, in: 20, fwd: 0.2, up: -0.09 };
/** The width over height at which the stance is all TALL, and all WIDE. */
const TALL_AT = 0.6;
const WIDE_AT = 1.3;

/**
 * An arm holding something big (a shield, a tray, a sign, a surfboard) is lowered in steps, LOWER degrees and
 * turned OUT degrees further out each, until what it holds covers no more than COVER of the view and none of its
 * middle (MID_X of the half-width either side, MID_Y of the half-height up and down), or it has gone MAX_STEPS.
 */
const LOWER = 10;
const OUT = 3;
const MAX_STEPS = 6;
const COVER = 0.12;
const MID_X = 0.2;
const MID_Y = 0.25;
/** The view is sampled on a grid this many points across and down. */
const GRID_X = 32;
const GRID_Y = 18;

/** How the person kit hangs an arm (degrees): the stance's turns are from these, whatever pose the figure was made in. */
const HANG_Z = 6;

export interface ArmStance {
  /** Part poses for the arms' figure: the head folded away, each arm turned to its stance from its own rest. */
  pose: Record<string, PartPose>;
  /** The figure in the camera's space (which looks down -z): scaled by `scale`, turned half round to look the way
   *  the camera looks, then moved by `at`. */
  scale: number;
  at: Vec3;
  /** How many steps each arm was lowered to keep what it holds out of the way. */
  lowered: { L: number; R: number };
}

export interface ArmView {
  /** Width over height. */
  aspect: number;
  /** Vertical field of view, degrees. */
  fov: number;
  /** The near plane's distance, metres. */
  near: number;
}

/** What hangs off an arm below the elbow: the things its hand holds and what is strapped to its forearm. */
function heldBy(fig: Figure, side: 'L' | 'R'): FigPart[] {
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const own = new Set([`arm${side}`, `fore${side}`, `hand${side}`]);
  return fig.parts.filter((p) => {
    if (own.has(p.name) || p.scale === 0 || p.only === 'paper') return false;
    for (let n = p.parent; n; n = byName.get(n)?.parent) if (n === `fore${side}` || n === `hand${side}`) return true;
    return false;
  });
}

type P2 = [number, number];

/** The convex hull of points, anticlockwise (none if they are fewer than three or all in a line). */
function hull(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return [];
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [];
  const upper: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  const h = lower.slice(0, -1).concat(upper.slice(0, -1));
  return h.length >= 3 ? h : [];
}

/** Whether a convex outline (anticlockwise) reaches into the rectangle |x| < w, |y| < h: no axis separates them
 *  (the rectangle's own two, or the outward normal of one of the outline's edges). */
function reachesMiddle(o: P2[], w: number, h: number): boolean {
  if (o.length < 3) return false;
  if (o.every((p) => p[0] <= -w) || o.every((p) => p[0] >= w) || o.every((p) => p[1] <= -h) || o.every((p) => p[1] >= h)) return false;
  for (let i = 0; i < o.length; i++) {
    const a = o[i];
    const b = o[(i + 1) % o.length];
    const nx = b[1] - a[1];
    const ny = a[0] - b[0];
    if (-(Math.abs(nx) * w + Math.abs(ny) * h) >= nx * a[0] + ny * a[1]) return false;
  }
  return true;
}

function inside(h: P2[], x: number, y: number): boolean {
  for (let i = 0; i < h.length; i++) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false;
  }
  return h.length >= 3;
}

/** Every so many of a solid's points, at most CUT_POINTS of them (an odd step, so the rings of a round solid's
 *  points are not all picked at the same angle): enough to find where it crosses the near plane. A long handle
 *  reaching back past the eye would otherwise pair up hundreds of points on either side. */
const CUT_POINTS = 40;
function thin(pts: Vec3[]): Vec3[] {
  if (pts.length <= CUT_POINTS) return pts;
  let step = Math.ceil(pts.length / CUT_POINTS);
  if (step % 2 === 0) step++;
  return pts.filter((_, i) => i % step === 0);
}

/**
 * Where a solid's points land on the screen (-1 to 1 across and up), the solid cut off at the near plane: what is
 * behind it is not drawn, and the cut edge is where its edges cross the plane.
 */
function onScreen(pts: Vec3[], view: ArmView): P2[] {
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  const tanX = tanY * view.aspect;
  const front = pts.filter((p) => -p[2] >= view.near);
  const behind = pts.filter((p) => -p[2] < view.near);
  const seen = [...front];
  if (behind.length && front.length)
    for (const a of thin(front))
      for (const b of thin(behind)) {
        const t = (-view.near - a[2]) / (b[2] - a[2]);
        seen.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, -view.near]);
      }
  return seen.map((p) => [p[0] / -p[2] / tanX, p[1] / -p[2] / tanY]);
}

/** Points on a part's solid in its joint frame, its own scale included (the solid styles scale it about `off`). */
function pointsOf(p: FigPart): Vec3[] {
  const pts = shapePoints(p);
  const s = p.scale;
  if (s === undefined || s === 1) return pts;
  const o = p.off ?? [0, 0, 0];
  return pts.map((q) => [o[0] + (q[0] - o[0]) * s, o[1] + (q[1] - o[1]) * s, o[2] + (q[2] - o[2]) * s]);
}

/** The middle of a figure's head as it stands at rest, in its own space (feet at the origin, facing +z). */
function headMiddle(fig: Figure): Vec3 {
  const head = fig.parts.find((p) => p.name === 'head');
  const f = head ? solve(fig).get('head') : undefined;
  if (!head || !f) return [0, fig.heightM * 0.9, 0];
  return add(f.T, apply(f.R, head.off ?? [0, 0, 0]));
}

/** The stance and place of a figure's arms in first person on a view of this shape. */
export function armStance(fig: Figure, view: ArmView): ArmStance {
  const t = Math.max(0, Math.min(1, (view.aspect - TALL_AT) / (WIDE_AT - TALL_AT)));
  const mix = (key: keyof typeof WIDE): number => TALL[key] + (WIDE[key] - TALL[key]) * t;
  const scale = HEIGHT / fig.heightM;
  const eye = headMiddle(fig);
  const at: Vec3 = [eye[0] * scale, -eye[1] * scale + mix('up'), eye[2] * scale - mix('fwd')];
  // figure space to the camera's: scaled, turned half round (the figure faces +z, the camera looks down -z), moved
  const toCamera = (p: Vec3): Vec3 => [-p[0] * scale + at[0], p[1] * scale + at[1], -p[2] * scale + at[2]];
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const arm = mix('arm');
  const elbow = mix('elbow');
  const inward = mix('in');
  // the turns that put an arm in the stance (lowered `step` times) from whatever pose its figure was made in (a
  // boxer's guard, a waiter's tray): the arm's own rest turn is taken back off
  const turns = (side: 'L' | 'R', step: number): Record<string, Vec3> => {
    const toward = side === 'R' ? 1 : -1;
    const want: Record<string, Vec3> = {
      [`arm${side}`]: [-(arm - LOWER * step), 0, toward * (inward - OUT * step - HANG_Z)],
      [`fore${side}`]: [-elbow, 0, 0],
    };
    const out: Record<string, Vec3> = {};
    for (const [name, w] of Object.entries(want)) {
      const rest = byName.get(name)?.rot ?? [0, 0, 0];
      out[name] = [w[0] - rest[0], w[1] - rest[1], w[2] - rest[2]];
    }
    return out;
  };
  // whether what an arm holds is out of the way at this step
  const clear = (side: 'L' | 'R', held: FigPart[], step: number): boolean => {
    const frames = solve(fig, { j: turns(side, step) });
    const shapes = held.map((p) => {
      const f = frames.get(p.name)!;
      return hull(onScreen(pointsOf(p).map((q) => toCamera(add(f.T, apply(f.R, q)))), view));
    });
    if (shapes.some((h) => reachesMiddle(h, MID_X, MID_Y))) return false;
    let covered = 0;
    for (let i = 0; i < GRID_X; i++)
      for (let k = 0; k < GRID_Y; k++) if (shapes.some((h) => inside(h, -1 + (2 * i + 1) / GRID_X, -1 + (2 * k + 1) / GRID_Y))) covered++;
    return covered <= COVER * GRID_X * GRID_Y;
  };
  const pose: Record<string, PartPose> = { head: { s: 0 } };
  const lowered = { L: 0, R: 0 };
  for (const side of ['L', 'R'] as const) {
    const held = heldBy(fig, side);
    let step = 0;
    if (held.length) while (step < MAX_STEPS && !clear(side, held, step)) step++;
    lowered[side] = step;
    for (const [name, r] of Object.entries(turns(side, step))) pose[name] = { r };
  }
  return { pose, scale, at, lowered };
}
