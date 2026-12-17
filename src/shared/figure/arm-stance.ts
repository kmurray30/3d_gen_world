/**
 * First person: the player's own arms, and what their hands hold, at the bottom of the view like any game's (the
 * forearms coming in from the lower corners, the hands a little below and either side of the middle), on a laptop
 * and on a phone held either way, whatever the avatar, with nothing they hold blocking the middle of the view.
 *
 * Pure figure math (no three.js). The arms are a figure of their own (`armsFigure`): the avatar's two arms with all
 * they hold and wear, nothing else (no head, body or legs to come into view). `armStance` poses them and says how
 * to scale and place them in the camera's space; first-person.ts draws them so, playing no animation, so what is
 * drawn is exactly what is checked here.
 */
import type { Entity, PartPose, Vec3 } from '../types';
import { PLAYER_EYE_HEIGHT } from '../types';
import type { FigPart, Figure } from './types';
import { add, apply, euler, measure, mul, shapePoints, solve } from './math';
import { anchorWorld, partOverrides } from './pose';
import { anchorByName } from './anchors';
import { heldPlacement, yawM, type HeldPlacement } from './hold';
import type { M3 } from './math';
import { anchorOffset } from '../engine/transform';
import { restGeometry } from './kinds';

/** A person's head (where their eyes are) and both arms down to the hands. */
const NEEDS = ['head', 'armR', 'armL', 'foreR', 'foreL', 'handR', 'handL'];

/** Whether a figure has a person's arms to show in first person. */
export function hasArms(fig: Figure): boolean {
  if (fig.rig !== 'biped' || fig.view !== 'front') return false;
  const names = new Set(fig.parts.map((p) => p.name));
  return NEEDS.every((n) => names.has(n));
}

/** A part and everything hanging off it, in figure order. */
function below(fig: Figure, name: string): FigPart[] {
  const keep = new Set([name]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of fig.parts)
      if (p.parent && keep.has(p.parent) && !keep.has(p.name)) {
        keep.add(p.name);
        grew = true;
      }
  }
  return fig.parts.filter((p) => keep.has(p.name));
}

/** The turns that stand a person straight: every part but the arms (and what hangs off them) turned back to no
 *  turn at all (a hunchback's or a gorilla's lean, a pianist's hips turned to the keys). */
function straight(fig: Figure): Record<string, Vec3> {
  const arms = new Set([...below(fig, 'armL'), ...below(fig, 'armR')].map((p) => p.name));
  const j: Record<string, Vec3> = {};
  for (const p of fig.parts) if (p.rot && !arms.has(p.name)) j[p.name] = [-p.rot[0], -p.rot[1], -p.rot[2]];
  return j;
}

/** Where a person's eyes are (the middle of the head) with them standing straight, in their figure's space, and how
 *  high that is above the soles of their feet (not their figure's floor: a person stood on a plinth, a ball or a
 *  bar, or seated, has their feet off it). */
function eyeOf(fig: Figure): { eye: Vec3; height: number } {
  const frames = solve(fig, { j: straight(fig) });
  const head = fig.parts.find((p) => p.name === 'head');
  const f = head && frames.get('head');
  const eye: Vec3 = head && f ? add(f.T, apply(f.R, head.off ?? [0, 0, 0])) : [0, fig.heightM * 0.9, 0];
  let feet = Infinity;
  for (const p of fig.parts) {
    if (p.name !== 'footL' && p.name !== 'footR') continue;
    const g = frames.get(p.name)!;
    for (const q of shapePoints(p)) feet = Math.min(feet, add(g.T, apply(g.R, q))[1]);
  }
  return { eye, height: eye[1] - (feet < Infinity ? feet : 0) };
}

const armsCache = new WeakMap<Figure, Figure>();

/**
 * A person's arms as a figure of their own (key `<person>~arms`): both arms with all they hold and wear, each hung
 * from where its shoulder is with the person standing straight, so an arm's turn is a turn in the figure's own
 * space whatever the person's posture. Each arm hangs as the kit hangs one, its elbow straight, whatever pose the
 * person was made in (the stance turns it from there, and the hand keeps its own turn): the cel look sculpts the
 * arms in their rest pose, and hands made together (on the hips, one holding a bag) would melt into one skin,
 * stretched across the view once the stance holds them apart. It keeps the person's rig and height, so the cel look
 * sculpts and outlines it like the person.
 */
export function armsFigure(fig: Figure): Figure {
  const hit = armsCache.get(fig);
  if (hit) return hit;
  const frames = solve(fig, { j: straight(fig) });
  const parts: FigPart[] = [];
  for (const side of ['L', 'R'] as const) {
    const top = `arm${side}`;
    for (const p of below(fig, top))
      parts.push(p.name === top ? { ...p, parent: undefined, at: frames.get(top)!.T, rot: [0, 0, (side === 'L' ? 1 : -1) * HANG_Z] } : p.name === `fore${side}` ? { ...p, rot: undefined } : p);
  }
  const arms: Figure = { ...measure({ key: `${fig.key}~arms`, view: fig.view, rig: fig.rig, group: fig.group, edge: fig.edge, parts }), heightM: fig.heightM };
  armsCache.set(fig, arms);
  return arms;
}

/**
 * The ready stance on a wide screen and on a phone held upright. The person is scaled so their eyes are as high
 * above their feet as the player's (PLAYER_EYE_HEIGHT) and placed with their eyes `fwd` metres along the view and
 * `up` metres up from the camera; each hand's middle is then brought to `side` degrees either side of the middle of
 * the view, `down` degrees below it and `depth` metres out, by turning the upper arm forward and in and bending the
 * elbow, starting from the upper arm turned forward `arm` degrees from hanging and in `in` degrees and the elbow bent
 * `elbow` degrees (the shape found for the everyday people: the forearms coming in from the lower corners, the
 * shoulders below the view). On a phone held upright the view is narrow, so the hands are held further out (and the
 * person stood further forward to reach them) to keep them from crowding it. Screens in between blend the two by
 * their shape.
 */
const WIDE = { side: 22, down: 16, depth: 0.48, fwd: 0.05, up: 0.06, arm: 85, elbow: 30, in: 10 };
const TALL = { side: 13, down: 23, depth: 0.66, fwd: 0.34, up: -0.12, arm: 90, elbow: 60, in: 25 };
/** The width over height at which the stance is all TALL, and all WIDE. */
const TALL_AT = 0.6;
const WIDE_AT = 1.3;
/** A person's eyes are taken to be at least this high (metres): a guard against a figure with no height. */
const LOWEST_EYE = 0.05;
/** How far the arm turns may go in reaching for the hands' spot (degrees): forward, in, and the elbow's bend. */
const REACH_LO = [0, -30, 0];
const REACH_HI = [130, 70, 145];
/**
 * A broad or short-armed person may not reach the hands' spot from where they stand: the arm goes out straight, the
 * hand short of it (or only just on it, the elbow locked). They are then stood forward FORWARD_STEP metres at a
 * time, at most FORWARD_STEPS times, until both elbows bend at least BENT degrees. Only then: an arm that misses the
 * spot with its elbow bent is too long to fold into it, and standing nearer would only take the spot further in.
 */
const BENT = 10;
const FORWARD_STEP = 0.01;
const FORWARD_STEPS = 20;

/**
 * What an arm holds must cover no more than COVER of the view, and neither it nor the arm itself (a gorilla's great
 * hands) any of its middle: MID_X of the half-width either side and MID_Y of the half-height up and down (past
 * WIDEST, width over height, the middle gets no wider, so a wide screen does not move arms a laptop's would keep).
 * If they do, the forearm is first rolled (a turn of the wrist, each of ROLLS degrees in turn, the hand staying
 * where it is) to turn what it holds out of the way: a sword's blade away from the middle, a clipboard edge on. If
 * no roll will do, the hand is moved a step toward the lower outer corner of the view (the arm reaching for it
 * there) and the rolls tried again, until all is clear or it has gone MAX_STEPS: CORNER_AT steps bring the hand's
 * middle to the corner, the steps after take it on past (a shield, a tray, a sign, a surfboard), though never
 * further round than STEEPEST degrees from straight ahead (a very wide screen's corner is far round already, and
 * at 90 degrees the spot would swing over to the other side of the view). If nothing clears it, the arm is left in
 * the step and roll tried that is least in the way: out of the middle if any is, covering least of the view.
 */
const ROLLS = [0, 30, -30, 60, -60, 90, -90];
const MAX_STEPS = 6;
const CORNER_AT = 4;
const STEEPEST = 85;
const COVER = 0.12;
const MID_X = 0.2;
const MID_Y = 0.25;
const WIDEST = 16 / 9;
/** The view is sampled on a grid this many points across and down. */
const GRID_X = 32;
const GRID_Y = 18;
/** A spinning part is checked at this many turns round its sweep. */
const SPIN_SAMPLES = 8;

/** How the person kit hangs an arm (degrees): the stance's turns are from these, whatever pose the figure was made in. */
const HANG_Z = 6;

/**
 * How far the arms sway, metres in the camera's space: side to side with each step (`step`) and lagging after the
 * view as it turns (`turn`, at most), down with each step (`dip`) and up and down with a breath (`breath`).
 * first-person.ts sways them so. What they hold is kept out of the middle wherever the steps and breaths take it;
 * the lag of a quick turn is left out, as it lasts only as long as the turn.
 */
export const ARM_SWAY = { step: 0.012, turn: 0.02, dip: 0.014, breath: 0.003 };

export interface ArmStance {
  /** The arms to draw: `armsFigure` of the person. */
  fig: Figure;
  /** Part poses for the arms figure: each arm turned to its stance from its own rest. */
  pose: Record<string, PartPose>;
  /** The figure in the camera's space (which looks down -z): scaled by `scale`, turned half round to look the way
   *  the camera looks, then moved by `at`. */
  scale: number;
  at: Vec3;
  /** How many steps each hand was moved toward the corner of the view, and how far (degrees) its forearm was
   *  rolled, to keep it and what it holds out of the way. */
  lowered: { L: number; R: number };
  rolled: { L: number; R: number };
  /** Whether a hand is still in the way however it is moved and rolled (it is then where it is least in the way). */
  stuck: { L: boolean; R: boolean };
  /** Each arm's turns in the stance (armRig's: forward, in, the elbow's bend; degrees). */
  q: { L: number[]; R: number[] };
}

/**
 * An arms figure (`armsFigure`) as the camera carries it: scaled by `scale`, turned half round to look the way the
 * camera looks, then moved by `at` (read as it is when called: the stance stands the person forward by changing it).
 * Each arm has three turns `q` (degrees): forward from hanging, in toward the middle, and the elbow's bend, which
 * only ever folds the forearm forward and up, so the elbow is always behind and below the hand, never inside out;
 * and a fourth, the upper arm's roll (0 when left out), which swings the elbow round the line from the shoulder to
 * the hand.
 */
export interface ArmRig {
  /** A point of the arms figure in the camera's space (which looks down -z). */
  toCamera(p: Vec3): Vec3;
  /** The middle of a hand in the camera's space with its arm turned `q`. */
  hand(side: 'L' | 'R', q: number[]): Vec3;
  /** The shoulder, elbow, wrist and the hand's middle in the camera's space with the arm turned `q`. */
  joints(side: 'L' | 'R', q: number[]): { shoulder: Vec3; elbow: Vec3; wrist: Vec3; hand: Vec3 };
  /** The turns (from `start`, within the arm's range) that bring the hand's middle to `target` in the camera's
   *  space, or as near it as it reaches: the arm never stretches. */
  solve(side: 'L' | 'R', target: Vec3, start: number[]): number[];
  /**
   * The four turns (the roll too, from `start`) that bring the hand's middle to `target` with the elbow hanging down
   * and out to its own side (as near as the hand's place lets it), or as near it as it reaches.
   */
  solveElbow(side: 'L' | 'R', target: Vec3, start: number[]): number[];
  /** The part poses that turn the arm to `q` (the forearm rolled `roll` degrees) from the pose its figure was made in. */
  turns(side: 'L' | 'R', q: number[], roll: number): Record<string, PartPose>;
  /** How far from the shoulder the hand's middle is with the arm straight, in the camera's space (metres). */
  reach(side: 'L' | 'R'): number;
}

export function armRig(arms: Figure, scale: number, at: Vec3): ArmRig {
  const toCamera = (p: Vec3): Vec3 => [-p[0] * scale + at[0], p[1] * scale + at[1], -p[2] * scale + at[2]];
  const byName = new Map(arms.parts.map((p) => [p.name, p]));
  // an arm's turns: forward `a` degrees from hanging, in `z`, and the elbow bent `b`, in the figure's own space
  const armTurn = (side: 'L' | 'R', a: number, z: number, t = 0): Vec3 => [-a, (side === 'R' ? 1 : -1) * t, (side === 'R' ? 1 : -1) * (z - HANG_Z)];
  const foreTurn = (side: 'L' | 'R', b: number, roll = 0): Vec3 => [-b, (side === 'R' ? 1 : -1) * roll, 0];
  const joints = (side: 'L' | 'R', [a, z, b, t = 0]: number[]) => {
    const arm = byName.get(`arm${side}`)!;
    const fore = byName.get(`fore${side}`)!;
    const hand = byName.get(`hand${side}`)!;
    const Ra = euler(armTurn(side, a, z, t));
    const Rf = mul(Ra, euler(foreTurn(side, b)));
    const Rh = mul(Rf, euler(hand.rot));
    const elbow = add(arm.at, apply(Ra, fore.at));
    const wrist = add(elbow, apply(Rf, hand.at));
    return { shoulder: toCamera(arm.at), elbow: toCamera(elbow), wrist: toCamera(wrist), hand: toCamera(add(wrist, apply(Rh, hand.off ?? [0, 0, 0]))) };
  };
  const hand = (side: 'L' | 'R', q: number[]): Vec3 => joints(side, q).hand;
  const reaches = new Map<string, number>();
  return {
    toCamera,
    hand,
    joints,
    solve: (side, target, start) => reachFor((q) => hand(side, q), target, start, REACH_LO, REACH_HI),
    solveElbow: (side, target, start) => {
      const sx = side === 'R' ? 1 : -1;
      const sh = toCamera(byName.get(`arm${side}`)!.at);
      const upper = Math.hypot(...byName.get(`fore${side}`)!.at) * scale;
      // where the elbow would rather be: halfway to the hand, then down and out to its side (and a little back)
      const pole = (h: Vec3): Vec3 => {
        const m: Vec3 = [(sh[0] + h[0]) / 2, (sh[1] + h[1]) / 2, (sh[2] + h[2]) / 2];
        const d = [0.45 * sx, -1, 0.25];
        const n = Math.hypot(d[0], d[1], d[2]);
        return [m[0] + (d[0] / n) * upper * 0.5, m[1] + (d[1] / n) * upper * 0.5, m[2] + (d[2] / n) * upper * 0.5];
      };
      const residual = (q: number[]): number[] => {
        const j = joints(side, q);
        const p = pole(target);
        return [j.hand[0] - target[0], j.hand[1] - target[1], j.hand[2] - target[2], (j.elbow[0] - p[0]) * ELBOW_PULL, (j.elbow[1] - p[1]) * ELBOW_PULL, (j.elbow[2] - p[2]) * ELBOW_PULL];
      };
      const s4 = [start[0], start[1], start[2], start[3] ?? 0];
      return leastSquares(residual, s4, [...REACH_LO, -ROLL_MAX], [...REACH_HI, ROLL_MAX]);
    },
    turns: (side, [a, z, b, t = 0], roll) => {
      const want: Record<string, Vec3> = { [`arm${side}`]: armTurn(side, a, z, t), [`fore${side}`]: foreTurn(side, b, roll) };
      const out: Record<string, PartPose> = {};
      for (const [name, w] of Object.entries(want)) {
        const rest = byName.get(name)?.rot ?? [0, 0, 0];
        out[name] = { r: [w[0] - rest[0], w[1] - rest[1], w[2] - rest[2]] };
      }
      return out;
    },
    reach: (side) => {
      let r = reaches.get(side);
      if (r === undefined) {
        const j = joints(side, [90, 0, 0]);
        r = Math.hypot(j.hand[0] - j.shoulder[0], j.hand[1] - j.shoulder[1], j.hand[2] - j.shoulder[2]);
        reaches.set(side, r);
      }
      return r;
    },
  };
}

export interface ArmView {
  /** Width over height. */
  aspect: number;
  /** Vertical field of view, degrees. */
  fov: number;
  /** The near plane's distance, metres. */
  near: number;
}

/** An arm's solids as drawn (not its paper-only details), and which of them are what it holds (or has strapped to
 *  it or wears): all but the arm, forearm and hand themselves. */
function sideOf(arms: Figure, side: 'L' | 'R'): { solids: FigPart[]; held: Set<FigPart> } {
  const own = new Set([`arm${side}`, `fore${side}`, `hand${side}`]);
  const solids = below(arms, `arm${side}`).filter((p) => p.only !== 'paper');
  return { solids, held: new Set(solids.filter((p) => !own.has(p.name))) };
}

type P2 = [number, number];

/** The convex hull of points, anticlockwise (none if they are fewer than three or all in a line). */
function hull(pts: P2[]): P2[] {
  return hullOf(pts.length > 48 ? outer(pts) : pts);
}

function hullOf(pts: P2[]): P2[] {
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

/** The points that can be on the hull: the furthest along each axis and diagonal make an octagon, and what is
 *  strictly inside it cannot be (most of the points of a solid seen whole). */
function outer(pts: P2[]): P2[] {
  // the furthest point along x, -x, y, -y, x+y, -x-y, x-y and y-x
  const best: P2[] = new Array(8).fill(pts[0]);
  const at = new Array(8).fill(-Infinity);
  for (const q of pts) {
    const k = [q[0], -q[0], q[1], -q[1], q[0] + q[1], -q[0] - q[1], q[0] - q[1], q[1] - q[0]];
    for (let i = 0; i < 8; i++)
      if (k[i] > at[i]) {
        at[i] = k[i];
        best[i] = q;
      }
  }
  const oct = hullOf(best);
  if (oct.length < 3) return [...pts];
  return pts.filter((q) => {
    for (let i = 0; i < oct.length; i++) {
      const a = oct[i];
      const b = oct[(i + 1) % oct.length];
      if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0) return true;
    }
    return false;
  });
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
const CUT_POINTS = 24;
function thin(pts: Vec3[]): Vec3[] {
  if (pts.length <= CUT_POINTS) return pts;
  let step = Math.ceil(pts.length / CUT_POINTS);
  if (step % 2 === 0) step++;
  return pts.filter((_, i) => i % step === 0);
}

/**
 * Where a solid's points land on the screen (-1 to 1 across and up) when moved by each of `shifts` (across and up,
 * in the camera's space), the solid cut off at the near plane: what is behind it is not drawn, and the cut edge is
 * where its edges cross the plane. A shift across and up moves nothing through the plane, so the solid is cut once,
 * and of the cut only its outline is kept.
 */
function onScreen(pts: Vec3[], view: ArmView, shifts: Vec3[]): P2[] {
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  const tanX = tanY * view.aspect;
  const front = pts.filter((p) => -p[2] >= view.near);
  const behind = pts.filter((p) => -p[2] < view.near);
  let seen = front;
  if (behind.length && front.length) {
    const cut: P2[] = [];
    for (const a of thin(front))
      for (const b of thin(behind)) {
        const t = (-view.near - a[2]) / (b[2] - a[2]);
        cut.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    const edge = hull(cut);
    seen = front.concat((edge.length ? edge : cut).map((c): Vec3 => [c[0], c[1], -view.near]));
  }
  const out: P2[] = [];
  for (const d of shifts) for (const p of seen) out.push([(p[0] + d[0]) / -p[2] / tanX, (p[1] + d[1]) / -p[2] / tanY]);
  return out;
}

/**
 * Whether points (each moved by every one of `shifts`) all lie beyond one face of the pyramid from the eye |x| <= a
 * (-z), |y| <= b (-z), -z >= near: then nothing of their solid can be seen in it, and its outline need not be made.
 */
function beyond(pts: Vec3[], shifts: Vec3[], a: number, b: number, near: number): boolean {
  const m = [Infinity, Infinity, Infinity, Infinity, Infinity];
  for (const p of pts) {
    m[0] = Math.min(m[0], p[0] + a * p[2]);
    m[1] = Math.min(m[1], -p[0] + a * p[2]);
    m[2] = Math.min(m[2], p[1] + b * p[2]);
    m[3] = Math.min(m[3], -p[1] + b * p[2]);
    m[4] = Math.min(m[4], p[2] + near);
  }
  const dx = shifts.map((d) => d[0]);
  const dy = shifts.map((d) => d[1]);
  return m[0] + Math.min(...dx) > 0 || m[1] - Math.max(...dx) > 0 || m[2] + Math.min(...dy) > 0 || m[3] - Math.max(...dy) > 0 || m[4] > 0;
}

/** The corners of the sway (see ARM_SWAY): every offset the arms are drawn at lies between them. */
const SWAY_CORNERS: Vec3[] = (() => {
  const out: Vec3[] = [];
  for (const dx of [-ARM_SWAY.step, ARM_SWAY.step]) for (const dy of [-(ARM_SWAY.dip + ARM_SWAY.breath), ARM_SWAY.breath]) out.push([dx, dy, 0]);
  return out;
})();

/** Solves the 3 by 3 system m x = v (Cramer's rule), or null when it has no single answer. */
function solve3(m: number[][], v: number[]): number[] | null {
  const det = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-18) return null;
  return [0, 1, 2].map((k) => det(m.map((row, i) => row.map((x, j) => (j === k ? v[i] : x)))) / d);
}

/**
 * The turns (within lo to hi) from `start` that bring `reach(turns)` to `target`, or as near it as they can go:
 * damped least squares, the slopes measured by nudging each turn half a degree.
 */
function reachFor(reach: (q: number[]) => Vec3, target: Vec3, start: number[], lo: number[], hi: number[]): number[] {
  const clampTo = (q: number[]) => q.map((v, k) => Math.max(lo[k], Math.min(hi[k], v)));
  const miss = (q: number[]): Vec3 => {
    const p = reach(q);
    return [p[0] - target[0], p[1] - target[1], p[2] - target[2]];
  };
  const size = (r: Vec3) => Math.hypot(r[0], r[1], r[2]);
  let q = clampTo(start);
  let r = miss(q);
  let damp = 1e-3;
  for (let it = 0; it < 40 && size(r) > 1e-4; it++) {
    const cols = [0, 1, 2].map((k) => {
      const n = [...q];
      n[k] += 0.5;
      const rn = miss(n);
      return [0, 1, 2].map((i) => (rn[i] - r[i]) / 0.5);
    });
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const m = cols.map((a, i) => cols.map((b, j) => dot(a, b) * (i === j ? 1 + damp : 1)));
    const step = solve3(m, cols.map((a) => -dot(a, r)));
    if (!step) break;
    const next = clampTo(q.map((v, k) => v + Math.max(-20, Math.min(20, step[k]))));
    const rn = miss(next);
    if (size(rn) < size(r)) {
      q = next;
      r = rn;
      damp = Math.max(1e-6, damp * 0.3);
    } else if ((damp *= 10) > 1e6) break;
  }
  return q;
}

/** How hard the elbow is pulled toward where it would rather be, against the hand reaching its spot (a share). */
const ELBOW_PULL = 0.25;
/** How far the upper arm may roll either way (degrees). */
const ROLL_MAX = 70;

/** Solves n by n m x = v (Gaussian elimination with pivoting), or null when it has no single answer. */
function solveN(m: number[][], v: number[]): number[] | null {
  const n = v.length;
  const a = m.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    if (Math.abs(a[p][c]) < 1e-18) return null;
    [a[c], a[p]] = [a[p], a[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k <= n; k++) a[r][k] -= f * a[c][k];
    }
  }
  return a.map((row, i) => row[n] / row[i]);
}

/**
 * The turns (within lo to hi) from `start` that make `residual` as small as they can: damped least squares, the
 * slopes measured by nudging each turn half a degree.
 */
function leastSquares(residual: (q: number[]) => number[], start: number[], lo: number[], hi: number[]): number[] {
  const clampTo = (q: number[]) => q.map((v, k) => Math.max(lo[k], Math.min(hi[k], v)));
  const size = (r: number[]) => Math.hypot(...r);
  let q = clampTo(start);
  let r = residual(q);
  let damp = 1e-3;
  for (let it = 0; it < 40; it++) {
    const cols = q.map((_, k) => {
      const n = [...q];
      n[k] += 0.5;
      const rn = residual(n);
      return rn.map((x, i) => (x - r[i]) / 0.5);
    });
    const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
    const m = cols.map((a, i) => cols.map((b, j) => dot(a, b) * (i === j ? 1 + damp : 1)));
    const step = solveN(m, cols.map((a) => -dot(a, r)));
    if (!step) break;
    const next = clampTo(q.map((v, k) => v + Math.max(-20, Math.min(20, step[k]))));
    const rn = residual(next);
    if (size(rn) < size(r) - 1e-7) {
      q = next;
      r = rn;
      damp = Math.max(1e-6, damp * 0.3);
    } else if ((damp *= 10) > 1e6) break;
  }
  return q;
}

/** The stance and place of a person's arms in first person on a view of this shape. */
export function armStance(fig: Figure, view: ArmView): ArmStance {
  const arms = armsFigure(fig);
  const t = Math.max(0, Math.min(1, (view.aspect - TALL_AT) / (WIDE_AT - TALL_AT)));
  const mix = (key: keyof typeof WIDE): number => TALL[key] + (WIDE[key] - TALL[key]) * t;
  const { eye, height } = eyeOf(fig);
  const scale = PLAYER_EYE_HEIGHT / Math.max(LOWEST_EYE, height);
  // their eyes `fwd` metres along the view and `up` metres up from the camera (stood further forward below if their
  // hands fall short of their spot)
  const at: Vec3 = [eye[0] * scale, -eye[1] * scale + mix('up'), eye[2] * scale - mix('fwd')];
  const rig = armRig(arms, scale, at);
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  const tanX = tanY * view.aspect;
  const byName = new Map(arms.parts.map((p) => [p.name, p]));
  const toCamera = rig.toCamera;
  // each arm reaches for its hand's spot (the right hand to the right of the middle of the view: the figure is
  // turned half round, so its right is the camera's right), moved `step` steps toward the lower outer corner
  const deg = Math.PI / 180;
  const depth = mix('depth');
  const corner = [Math.atan(tanX) / deg, Math.atan(tanY) / deg];
  const reaches: Record<'L' | 'R', number[][]> = { L: [], R: [] };
  const reached = (side: 'L' | 'R', step: number): number[] => {
    const done = reaches[side][step];
    if (done) return done;
    const f = step / CORNER_AT;
    const across = Math.min(STEEPEST, mix('side') + (corner[0] - mix('side')) * f);
    const down = Math.min(STEEPEST, mix('down') + (corner[1] - mix('down')) * f);
    const target: Vec3 = [(side === 'R' ? 1 : -1) * depth * Math.tan(across * deg), -depth * Math.tan(down * deg), -depth];
    const start = step ? reached(side, step - 1) : [mix('arm'), mix('in'), mix('elbow')];
    return (reaches[side][step] = rig.solve(side, target, start));
  };
  // a person whose arms go out straight for their spot is stood forward until they reach it with the elbows bent
  // (see BENT)
  const short = (side: 'L' | 'R'): boolean => reached(side, 0)[2] < BENT;
  for (let k = 0; k < FORWARD_STEPS && (short('L') || short('R')); k++) {
    at[2] -= FORWARD_STEP;
    reaches.L = [];
    reaches.R = [];
  }
  // the turns that put an arm in its stance (its hand moved `step` steps, the forearm rolled `roll` degrees) from
  // whatever pose its figure was made in (a boxer's guard, a waiter's tray): the arm's own rest turn is taken back off
  const turns = (side: 'L' | 'R', step: number, roll: number): Record<string, PartPose> => rig.turns(side, reached(side, step), roll);
  const midX = (MID_X * Math.min(view.aspect, WIDEST)) / view.aspect;
  const solids = new Map<FigPart, Vec3[]>();
  const solid = (p: FigPart): Vec3[] => {
    let pts = solids.get(p);
    if (!pts) solids.set(p, (pts = shapePoints(p)));
    return pts;
  };
  // how far an arm and what it holds are in the way, lowered `step` times and rolled `roll` degrees: posed as drawn
  // (the stance, and any of its parts that start moved: a laptop's lid open, a propeller spinning through its whole
  // sweep), wherever the steps and breaths sway it. Infinity if any of it reaches the middle, else how many of the
  // grid's points what it holds covers.
  const inWay = (side: 'L' | 'R', solids: FigPart[], held: Set<FigPart>, step: number, roll: number): number => {
    const e = { pose: turns(side, step, roll), state: {} };
    const spins = solids.some((p) => p.mover?.on && p.mover.kind === 'spin');
    const pts = new Map<FigPart, Vec3[]>(solids.map((p) => [p, []]));
    for (let i = 0; i < (spins ? SPIN_SAMPLES : 1); i++) {
      const o = partOverrides(e, 0, arms, (360 * i) / SPIN_SAMPLES);
      const frames = solve(arms, { j: o.j, t: o.t });
      // a part sized to nothing is not drawn, nor anything hanging off it
      const gone = (p: FigPart | undefined): boolean => !!p && ((o.sc[p.name] ?? p.scale ?? 1) <= 0.001 || gone(p.parent ? byName.get(p.parent) : undefined));
      for (const p of solids) {
        if (gone(p)) continue;
        const f = frames.get(p.name)!;
        const list = pts.get(p)!;
        for (const q of solid(p)) list.push(toCamera(add(f.T, apply(f.R, q))));
      }
    }
    // a spinning point's samples lie evenly round a circle about the spin's axis, so their own middle is the
    // circle's: pushed out from it by 1 / cos(half the turn between samples), they make a polygon round the whole
    // circle rather than one inside it, and the outline holds all of the sweep (a part spinning on another spinning
    // part goes round no circle, and is held only roughly)
    if (spins) {
      const out = 1 / Math.cos(Math.PI / SPIN_SAMPLES);
      for (const list of pts.values()) {
        const n = list.length / SPIN_SAMPLES;
        for (let i = 0; i < n; i++) {
          const mid: Vec3 = [0, 0, 0];
          for (let s = 0; s < SPIN_SAMPLES; s++) for (let k = 0; k < 3; k++) mid[k] += list[s * n + i][k] / SPIN_SAMPLES;
          for (let s = 0; s < SPIN_SAMPLES; s++) {
            const p = list[s * n + i];
            list[s * n + i] = [mid[0] + (p[0] - mid[0]) * out, mid[1] + (p[1] - mid[1]) * out, mid[2] + (p[2] - mid[2]) * out];
          }
        }
      }
    }
    // the outlines on the screen of what could reach the middle, or (of what it holds) be seen at all
    const outlines: P2[][] = [];
    for (const [p, list] of pts) {
      if (!list.length || beyond(list, SWAY_CORNERS, tanX, tanY, view.near)) continue;
      const toMiddle = !beyond(list, SWAY_CORNERS, midX * tanX, MID_Y * tanY, view.near);
      if (!toMiddle && !held.has(p)) continue;
      const h = hull(onScreen(list, view, SWAY_CORNERS));
      if (toMiddle && reachesMiddle(h, midX, MID_Y)) return Infinity;
      if (held.has(p) && h.length) outlines.push(h);
    }
    // the grid points what it holds covers, each outline looked in only inside its bounds
    const box = outlines.map((h) => {
      const xs = h.map((p) => p[0]);
      const ys = h.map((p) => p[1]);
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    });
    let covered = 0;
    for (let i = 0; i < GRID_X; i++) {
      const x = -1 + (2 * i + 1) / GRID_X;
      for (let k = 0; k < GRID_Y; k++) {
        const y = -1 + (2 * k + 1) / GRID_Y;
        if (outlines.some((h, n) => x >= box[n][0] && x <= box[n][1] && y >= box[n][2] && y <= box[n][3] && inside(h, x, y))) covered++;
      }
    }
    return covered;
  };
  const most = COVER * GRID_X * GRID_Y;
  const pose: Record<string, PartPose> = {};
  const lowered = { L: 0, R: 0 };
  const rolled = { L: 0, R: 0 };
  const stuck = { L: false, R: false };
  const q = { L: [0, 0, 0], R: [0, 0, 0] };
  for (const side of ['L', 'R'] as const) {
    const { solids, held } = sideOf(arms, side);
    // the first step and roll that clear it or, failing that, the least in the way of all those tried (the last
    // step, unrolled, if every one of them reaches the middle)
    let best = { step: MAX_STEPS, roll: 0, cost: Infinity };
    out: for (let step = 0; step <= MAX_STEPS; step++)
      for (const roll of ROLLS) {
        const cost = inWay(side, solids, held, step, roll);
        if (cost < best.cost) best = { step, roll, cost };
        if (cost <= most) break out;
      }
    lowered[side] = best.step;
    rolled[side] = best.roll;
    stuck[side] = best.cost > most;
    Object.assign(pose, turns(side, best.step, best.roll));
    q[side] = reached(side, best.step);
  }
  return { fig: arms, pose, scale, at, lowered, rolled, stuck, q };
}

/** A thing held in the stance taller than this (metres, as big as it is in the world) without a handle is carried
 *  low, by its top: held up by its middle it would stand in the middle of the view. */
export const LOW_FROM = 0.2;
/** How much of such a thing shows above the hands holding it (metres, at most). */
const ABOVE_HANDS = 0.05;

/**
 * Where the stance's hands hold a thing (in the arms figure's space, the thing's `scale` its size in that space):
 * in the right hand by its handle, pointing the way it is held (figure/hold.ts: a blade up out of the fist, a cup
 * upright); else resting against the right hand as it stands, or between both hands when it is carried in both
 * arms. One carried in both arms, or a tall one with no handle, is carried low the way a box is, its top just over
 * the hands and its near side at them, turned to lie across the arms when it is longer than it is wide, so it does
 * not fill the view. `held` is the handle's placement (its `at` the grip's point); else `at` is the thing's feet and
 * `facing` the way it faces (degrees). `unit`: metres to a unit of the arms figure (the stance's scale).
 *
 * `tip`: how far the hand holding it is turned of its own (degrees, the body's hand's pose: a pour, an emptying).
 * The thing tips with it, its top away from the eye about the hand, so a can or a cup poured is seen tipping in the
 * hand. `turn` is then how to draw it: its figure space to the arms' (`R`), turned about `pivot` (in its figure
 * space) which goes on `at`; null when it is drawn by `held` or as it stands at `at`, facing `facing`.
 */
export function stanceHold(arms: Entity, armsFig: Figure, item: Entity, ifig: Figure, both: boolean, unit: number, tip = 0): { at: Vec3; held: HeldPlacement | null; facing: number; turn: { R: M3; pivot: Vec3 } | null } {
  const T = tipTurn(tip);
  const plain = stanceHoldUpright(arms, armsFig, item, ifig, both, unit);
  if (!T) return { ...plain, turn: plain.held ? { R: plain.held.R, pivot: plain.held.grip } : null };
  if (plain.held) {
    const R = mul(T, plain.held.R);
    return { at: plain.held.at, held: { ...plain.held, R }, facing: 0, turn: { R, pivot: plain.held.grip } };
  }
  // held as it stands: turned about its own middle, which comes up to the hand (both hands: between them) as it
  // tips (fully by TIP_FULL), so what is poured is up in the view where the hands hold it, not hanging below them
  const hands = ['handR', ...(both ? ['handL'] : [])].map((n) => anchorByName(armsFig, n)).filter((a) => !!a).map((a) => anchorWorld(arms, armsFig, a!).at);
  if (!hands.length) return { ...plain, turn: null };
  const p: Vec3 = [0, 0, 0];
  for (const h of hands) for (let i = 0; i < 3; i++) p[i] += h[i] / hands.length;
  const k = item.scale;
  const F = yawM(plain.facing);
  const box = restGeometry(ifig).all;
  const pivot: Vec3 = [0, 1, 2].map((i) => (box.min[i] + box.max[i]) / 2) as Vec3;
  const mid = apply(F, pivot);
  const was: Vec3 = [plain.at[0] + mid[0] * k, plain.at[1] + mid[1] * k, plain.at[2] + mid[2] * k];
  const u = Math.min(1, Math.abs(tip) / TIP_FULL);
  const at: Vec3 = [was[0] + (p[0] - was[0]) * u, was[1] + (p[1] - was[1]) * u, was[2] + (p[2] - was[2]) * u];
  return { at, held: null, facing: plain.facing, turn: { R: mul(T, F), pivot } };
}

/** The tip (degrees) by which a thing held as it stands has come up to its hands to be poured. */
const TIP_FULL = 40;

/** The most a held thing tips with its hand (degrees): past it, it would be upside down in the view. */
export const TIP_MAX = 110;

/** The turn tipping a held thing's top away from the eye by `tip` degrees (its size; null for none): about the
 *  arms figure's x (across the view), taking up (+y) toward the front (+z, ahead of the eye). */
function tipTurn(tip: number): M3 | null {
  const a = (Math.min(TIP_MAX, Math.abs(tip)) * Math.PI) / 180;
  if (a < 1e-3) return null;
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

function stanceHoldUpright(arms: Entity, armsFig: Figure, item: Entity, ifig: Figure, both: boolean, unit: number): { at: Vec3; held: HeldPlacement | null; facing: number } {
  const hand = anchorByName(armsFig, 'handR');
  const held = hand && !both ? heldPlacement(arms, armsFig, hand, item, ifig, true) : null;
  if (held) return { at: held.at, held, facing: 0 };
  const k = item.scale;
  const h = ifig.heightM * k;
  if (!both && h * unit <= LOW_FROM) return { at: anchorOffset(arms, '@handR', undefined, item), held: null, facing: 0 };
  const hands = ['handR', ...(both ? ['handL'] : [])].map((n) => anchorByName(armsFig, n)).filter((a) => !!a).map((a) => anchorWorld(arms, armsFig, a!).at);
  const mid: Vec3 = [0, 0, 0];
  for (const p of hands) for (let i = 0; i < 3; i++) mid[i] += p[i] / hands.length;
  const box = restGeometry(ifig).all;
  const across = box.max[2] - box.min[2] > box.max[0] - box.min[0];
  // the box's middle over the hands, its near side at them (turned a quarter, its x is the arms' depth)
  const cx = (box.min[0] + box.max[0]) / 2, cz = (box.min[2] + box.max[2]) / 2;
  const near = across ? -box.max[0] : box.min[2];
  const at: Vec3 = across ? [mid[0] - cz * k, 0, mid[2] - near * k] : [mid[0] - cx * k, 0, mid[2] - near * k];
  at[1] = Math.min(...hands.map((p) => p[1])) + Math.min(0.15 * h, ABOVE_HANDS / unit) - h;
  return { at, held: null, facing: across ? 90 : 0 };
}
