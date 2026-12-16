/**
 * Limbs: a body's two-bone chains (shoulder, elbow, hand; hip, knee, ankle), found by part kind so a renamed
 * variant has them too, a forward kinematics that composes only the joints asked for, and analytic two-bone IK on
 * those chains. Pure figure math with no engine in it: the engine's reaches (engine/ik.ts) and the seated pose
 * (pose.ts) both stand on it.
 *
 * IK writes pose deltas the way solve() reads them: solve() turns a joint by `rest + delta` (math.ts), so a joint
 * that must end at the local rotation R gets `toEuler(R) - rest` (design §7.4).
 */
import type { Figure, FigPart, Vec3 } from './types';
import { I3, apply, euler, mul, toEuler, transpose, type Frame, type M3 } from './math';
import { anchorLocal, anchorsOf } from './anchors';
import { kindOf } from './kinds';

/** A body pose as solve() takes it: joint turns (degrees, added to rest), joint nudges, the root's offset and turn. */
export interface BodyPose {
  j: Record<string, Vec3>;
  t?: Record<string, Vec3>;
  root?: Vec3;
  rootRot?: Vec3;
}

/** A two-bone chain. */
export interface Limb {
  /** The upper joint (shoulder, hip), the middle joint (elbow, knee) and the end (hand, foot), as part names. */
  upper: string;
  mid: string;
  end: string;
  /** The point that reaches, in the end part's joint frame: a palm (the hand anchor), else the end joint itself. */
  tip: Vec3;
  /** Which way the middle joint folds about the upper bone's x axis: elbows -1 (the forearm comes forward), knees
   *  +1 (the shin goes back). */
  flex: 1 | -1;
  /** +1 on the figure's left (+x), -1 on its right. */
  side: 1 | -1;
}

/* ----- small vector helpers (no allocation-free pretence: these run when a reach starts, not per frame) ----- */

export const v3add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const v3sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const v3mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const v3dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const v3len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const v3cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function v3unit(a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = v3len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : fallback;
}
/** An angle in degrees wrapped into (-180, 180]. */
export function wrapDeg(a: number): number {
  const m = ((((a + 180) % 360) + 360) % 360) - 180;
  return m === -180 ? 180 : m;
}
const wrap3 = (v: Vec3): Vec3 => [wrapDeg(v[0]), wrapDeg(v[1]), wrapDeg(v[2])];
const rotX = (rad: number): M3 => {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [1, 0, 0, 0, c, -s, 0, s, c];
};
/** The rotation by `rad` about a unit axis (Rodrigues). */
export function axisAngle(axis: Vec3, rad: number): M3 {
  const [x, y, z] = axis;
  const c = Math.cos(rad), s = Math.sin(rad), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}
/** A rotation's axis and angle (radians). */
export function toAxisAngle(m: M3): { axis: Vec3; angle: number } {
  const angle = Math.acos(Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2)));
  if (angle < 1e-9) return { axis: [1, 0, 0], angle: 0 };
  const axis = v3unit([m[7] - m[5], m[2] - m[6], m[3] - m[1]], [1, 0, 0]);
  if (Math.PI - angle < 1e-6) {
    // a half turn: the axis from the diagonal
    const xx = Math.sqrt(Math.max(0, (m[0] + 1) / 2)), yy = Math.sqrt(Math.max(0, (m[4] + 1) / 2)), zz = Math.sqrt(Math.max(0, (m[8] + 1) / 2));
    return { axis: v3unit([xx, m[1] >= 0 ? yy : -yy, m[2] >= 0 ? zz : -zz], [1, 0, 0]), angle };
  }
  return { axis, angle };
}
/** The columns of a frame as a rotation: maps x, y, z to a, b, c. */
const fromColumns = (a: Vec3, b: Vec3, c: Vec3): M3 => [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];

/* ----- parts, chains ----- */

const partMemo = new WeakMap<Figure, Map<string, FigPart>>();
/** A figure's parts by name, memoised. */
export function partMap(fig: Figure): Map<string, FigPart> {
  let m = partMemo.get(fig);
  if (!m) {
    m = new Map(fig.parts.map((p) => [p.name, p]));
    partMemo.set(fig, m);
  }
  return m;
}

interface Limbs {
  arms: { L: Limb | null; R: Limb | null };
  legs: Limb[];
}
const limbMemo = new WeakMap<Figure, Limbs>();

function chainUp(fig: Figure, end: string, kinds: [string, string]): [string, string] | null {
  const parts = partMap(fig);
  const mid = parts.get(end)?.parent;
  const upper = mid ? parts.get(mid)?.parent : undefined;
  if (!mid || !upper || kindOf(fig, mid) !== kinds[0] || kindOf(fig, upper) !== kinds[1]) return null;
  return [upper, mid];
}

/** A figure's arms (by its hand anchors, up through a forearm and an upper arm) and two-bone legs (by its foot
 *  anchors, up through a shin and a thigh), memoised. A leg of one bone (a dog's) is not a two-bone leg. */
export function limbsOf(fig: Figure): Limbs {
  const hit = limbMemo.get(fig);
  if (hit) return hit;
  const list = anchorsOf(fig).list;
  const arm = (side: 'L' | 'R'): Limb | null => {
    const a = list.find((x) => x.type === 'hand' && x.name === `hand${side}`);
    if (!a || !a.on || kindOf(fig, a.on) !== 'hand') return null;
    const up = chainUp(fig, a.on, ['forearm', 'upper_arm']);
    return up ? { upper: up[0], mid: up[1], end: a.on, tip: anchorLocal(fig, a), flex: -1, side: side === 'L' ? 1 : -1 } : null;
  };
  const legs: Limb[] = [];
  for (const a of list) {
    if (a.type !== 'foot' || !a.on || kindOf(fig, a.on) !== 'foot') continue;
    const up = chainUp(fig, a.on, ['shin', 'thigh']);
    if (up) legs.push({ upper: up[0], mid: up[1], end: a.on, tip: [0, 0, 0], flex: 1, side: a.name.endsWith('R') ? -1 : 1 });
  }
  const out: Limbs = { arms: { L: arm('L'), R: arm('R') }, legs };
  limbMemo.set(fig, out);
  return out;
}

/* ----- forward kinematics of a few joints ----- */

/** The root frame of a pose. */
export function rootFrame(pose: BodyPose): Frame {
  return { R: pose.rootRot ? euler(pose.rootRot) : I3, T: pose.root ?? [0, 0, 0] };
}

/** A part's joint frame under a pose (figure space), composing only it and its ancestors, as solve() would. */
export function frameOf(fig: Figure, pose: BodyPose, name: string): Frame {
  const p = partMap(fig).get(name);
  if (!p) return rootFrame(pose);
  const pf = p.parent ? frameOf(fig, pose, p.parent) : rootFrame(pose);
  const extra = pose.j[name];
  const r = p.rot;
  const rot: Vec3 | undefined = extra ? [(r?.[0] ?? 0) + extra[0], (r?.[1] ?? 0) + extra[1], (r?.[2] ?? 0) + extra[2]] : r;
  const nudge = pose.t?.[name];
  const at = nudge ? v3add(p.at, nudge) : p.at;
  return { R: mul(pf.R, euler(rot)), T: v3add(pf.T, apply(pf.R, at)) };
}

/** A point given in a part's joint frame, in figure space under a pose. */
export function pointOf(fig: Figure, pose: BodyPose, part: string, local: Vec3): Vec3 {
  const f = frameOf(fig, pose, part);
  return v3add(f.T, apply(f.R, local));
}

/** The local rotation a joint needs to have world rotation `world` under its parent's frame, as a pose delta. */
export function deltaFor(fig: Figure, pose: BodyPose, part: string, world: M3): Vec3 {
  const p = partMap(fig).get(part)!;
  const pf = p.parent ? frameOf(fig, pose, p.parent) : rootFrame(pose);
  const local = mul(transpose(pf.R), world);
  const rest = p.rot ?? [0, 0, 0];
  const e = toEuler(local);
  return wrap3([e[0] - rest[0], e[1] - rest[1], e[2] - rest[2]]);
}

/* ----- two-bone IK ----- */

export interface TwoBone {
  /** Deltas for the upper and middle joints. */
  j: Record<string, Vec3>;
  /** Distance from the upper joint to the target, and the longest the chain reaches. */
  dist: number;
  reach: number;
  /** The target is within reach (else the chain points at it, stretched out). */
  ok: boolean;
  /** Where the tip ends up (figure space). */
  at: Vec3;
}

/** The longest a limb reaches from its upper joint, with its end turned as `pose` has it (else at rest). */
export function limbReach(fig: Figure, limb: Limb, pose?: BodyPose): number {
  return bend(fig, limb, pose).maxD;
}

/** How far a limb's tip is from its upper joint with its middle joint folded `fold` radians from straight. */
export function limbSpan(fig: Figure, limb: Limb, fold: number, pose?: BodyPose): number {
  const b = bend(fig, limb, pose);
  return Math.sqrt(Math.max(0, b.AA + b.BB + 2 * b.K + 2 * b.R * Math.cos(fold)));
}

/** Whether a part moves with a joint: it is the joint or hangs off it. */
export function movesWith(fig: Figure, part: string, joint: string): boolean {
  const parts = partMap(fig);
  for (let q: string | undefined = part; q; q = parts.get(q)?.parent) if (q === joint) return true;
  return false;
}

function bend(fig: Figure, limb: Limb, pose?: BodyPose) {
  const parts = partMap(fig);
  const md = parts.get(limb.mid)!;
  const en = parts.get(limb.end)!;
  const A = pose?.t?.[limb.mid] ? v3add(md.at, pose.t[limb.mid]) : md.at;
  const er = en.rot ?? [0, 0, 0];
  const ed = pose?.j[limb.end];
  const Rend = euler(ed ? [er[0] + ed[0], er[1] + ed[1], er[2] + ed[2]] : er);
  const B = v3add(pose?.t?.[limb.end] ? v3add(en.at, pose.t[limb.end]) : en.at, apply(Rend, limb.tip));
  // the middle joint folds from straight as modelled, whatever turn the figure rests it at (a hand on the hip)
  const Em = I3;
  const Bp = apply(Em, B);
  const K = A[0] * Bp[0];
  const M = A[1] * Bp[1] + A[2] * Bp[2];
  const N = A[2] * Bp[1] - A[1] * Bp[2];
  const R = Math.hypot(M, N);
  const AA = v3dot(A, A), BB = v3dot(Bp, Bp);
  const maxD = Math.sqrt(Math.max(0, AA + BB + 2 * K + 2 * R));
  const minD = Math.sqrt(Math.max(0, AA + BB + 2 * K - 2 * R));
  return { A, Bp, Em, K, R, AA, BB, delta: Math.atan2(N, M), maxD, minD, md };
}

/**
 * Solve a two-bone limb so its tip reaches `target` (figure space), from the body as `pose` holds it: the middle
 * joint folds about the upper bone's x axis by the law of cosines, and the upper joint turns the chain onto the
 * target with the middle joint toward `pole` (figure space; elbows down and back, knees forward). Out of reach,
 * the limb stretches out toward the target. The end joint keeps its turn in `pose`.
 */
export function twoBone(fig: Figure, limb: Limb, pose: BodyPose, target: Vec3, pole: Vec3): TwoBone {
  const parts = partMap(fig);
  const up = parts.get(limb.upper)!;
  const b = bend(fig, limb, pose);
  const pf = up.parent ? frameOf(fig, pose, up.parent) : rootFrame(pose);
  const S = v3add(pf.T, apply(pf.R, pose.t?.[limb.upper] ? v3add(up.at, pose.t[limb.upper]) : up.at));
  const toT = v3sub(target, S);
  const dist = v3len(toT);
  const dc = Math.max(b.minD + 1e-9, Math.min(b.maxD, dist));
  const Q = (dc * dc - b.AA - b.BB) / 2 - b.K;
  const alpha = b.R > 1e-12 ? Math.acos(Math.max(-1, Math.min(1, Q / b.R))) : 0;
  // folding from straight (phi = delta) toward the way the joint bends, never more than 165 degrees
  const fold = Math.min(alpha, (165 * Math.PI) / 180);
  const phi = b.delta + limb.flex * fold;
  const v = v3add(b.A, apply(rotX(phi), b.Bp));
  // the chain's own frame: along shoulder->tip, and toward the elbow (a slight fold's when it is straight)
  const x1 = v3unit(v, [0, -1, 0]);
  let e = v3sub(b.A, v3mul(x1, v3dot(b.A, x1)));
  if (v3len(e) < 1e-6 * Math.max(1e-6, v3len(b.A))) {
    const vr = v3add(b.A, apply(rotX(b.delta + limb.flex * 0.3), b.Bp));
    const xr = v3unit(vr, x1);
    e = v3sub(b.A, v3mul(xr, v3dot(b.A, xr)));
    e = v3sub(e, v3mul(x1, v3dot(e, x1)));
  }
  const y1 = v3unit(e, [0, 0, 1]);
  const z1 = v3cross(x1, y1);
  // the target's frame: along shoulder->target, the elbow toward the pole
  const x2 = v3unit(toT, apply(pf.R, x1));
  let pp = v3sub(pole, v3mul(x2, v3dot(pole, x2)));
  if (v3len(pp) < 1e-6) {
    const alt: Vec3 = Math.abs(x2[1]) < 0.9 ? [0, -1, 0] : [0, 0, 1];
    pp = v3sub(alt, v3mul(x2, v3dot(alt, x2)));
  }
  const y2 = v3unit(pp, [0, 0, 1]);
  const z2 = v3cross(x2, y2);
  const Rw = mul(fromColumns(x2, y2, z2), transpose(fromColumns(x1, y1, z1)));
  const upLocal = mul(transpose(pf.R), Rw);
  const ur = up.rot ?? [0, 0, 0];
  const ue = toEuler(upLocal);
  const mr = b.md.rot ?? [0, 0, 0];
  // the middle joint ends at Rx(phi): its delta takes away whatever turn it rests at
  const at = v3add(S, apply(Rw, v));
  return {
    j: { [limb.upper]: wrap3([ue[0] - ur[0], ue[1] - ur[1], ue[2] - ur[2]]), [limb.mid]: wrap3([(phi * 180) / Math.PI - mr[0], -mr[1], -mr[2]]) },
    dist,
    reach: b.maxD,
    ok: dist <= b.maxD * (1 + 1e-6) && dist >= b.minD,
    at,
  };
}

/** Where a limb's upper joint is under a pose (figure space). */
export function upperJoint(fig: Figure, limb: Limb, pose: BodyPose): Vec3 {
  const up = partMap(fig).get(limb.upper)!;
  const pf = up.parent ? frameOf(fig, pose, up.parent) : rootFrame(pose);
  return v3add(pf.T, apply(pf.R, pose.t?.[limb.upper] ? v3add(up.at, pose.t[limb.upper]) : up.at));
}

/** The end joint's delta that keeps its world rotation at `world` once the chain is posed by `pose`. */
export function endDeltaFor(fig: Figure, limb: Limb, pose: BodyPose, world: M3): Vec3 {
  return deltaFor(fig, pose, limb.end, world);
}

/** A rotation matrix's world turn of a part at rest (no pose): what "keep the foot flat" keeps. */
export function restWorld(fig: Figure, part: string): M3 {
  return frameOf(fig, { j: {} }, part).R;
}

export { rotX };
