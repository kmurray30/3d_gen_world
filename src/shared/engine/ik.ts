/**
 * Reaching (design §7.4): a hand, both hands or a mouth goes to a target, on the body's own two-bone chains by
 * analytic IK (figure/limbs.ts), writing pose deltas that the engine's pose (figure/pose.ts) blends over the clip.
 *
 * Out of reach, the fallbacks run in order: an `alt` target; with `lean`, a lean of the head (at most 25°) and the
 * torso (at most 15°) where the body stands (CCD); then, for a target elsewhere, a crouch and stoop (a person: knees
 * from 180° to 45°, torso to 80°, hips dropping with the feet planted) or a bow (a four-legged animal's mouth: the
 * neck down, then the body pitched nose-down up to 25° about the hind feet with the front legs planted), found by
 * bisection, after walking to where that pose puts the reaching shoulder (both shoulders' midpoint, the mouth)
 * straight above the target; a part of the body itself (a hat) is brought down to the hand; else `UNREACHABLE` and
 * the canned clip. The search runs once, when the reach starts, at most two per logic step (the rest wait), and the
 * body keeps the pose until the next reach or `back`.
 */
import { handsOf } from './hands';
import type { Entity, Vec3 } from '../types';
import type { Figure } from '../figure/types';
import type { Channel, Script, Task } from './scheduler';
import type { Engine } from './index';
import type { AnimAction } from '../schema';
import { ANIM } from '../schema';
import { figureOfEntity, thingAnchorWorld } from './transform';
import { renderHeight } from './sizing';
import { anchorWorld, applyBodyTerms, framesOf, restFacing, toWorldAxes, type IkHold } from '../figure/pose';
import { anchorByName, anchorLocal, anchorRest, anchorsOf, parseAnchorRef, partsOfKind, resolveAnchor, type FigAnchor } from '../figure/anchors';
import { boxCentre, kindOf, restGeometry } from '../figure/kinds';
import { apply, euler, mul, transpose, type M3 } from '../figure/math';
import {
  axisAngle,
  deltaFor,
  frameOf,
  limbReach,
  limbSpan,
  limbsOf,
  movesWith,
  partMap,
  pointOf,
  restWorld,
  rotX,
  toAxisAngle,
  twoBone,
  upperJoint,
  v3add,
  v3cross,
  v3dot,
  v3len,
  v3mul,
  v3sub,
  v3unit,
  type BodyPose,
  type Limb,
} from '../figure/limbs';
import { makeTasks } from './tasks';
import { endTravel, gaitSpeed, travel } from './gait';
import { moverBody } from './collide';
import { Steer } from './steer';
import { standSpot } from './approach';

export { twoBone, type BodyPose, type Limb } from '../figure/limbs';

const DEG = Math.PI / 180;

/* ----- what a reach is asked to do ----- */

/** Which limb reaches: a hand, both hands, or the mouth (neck and head; a four-legged animal bows). */
export type ReachHand = 'L' | 'R' | 'both' | 'mouth';

export interface ReachArgs {
  /** The entity that reaches. */
  actor: string;
  /** An entity id (its grip, else its centre), an anchor reference (`door_1@grip`, `self.brow`, `self%hat.grip`;
   *  `self` is the actor), or a world point. Not needed with `back`. */
  target?: string | Vec3;
  hand: ReachHand;
  /** Let the body help: lean, then crouch and stoop or bow. */
  lean?: boolean;
  /** Take hold of the target entity once the hand (both hands: the chest; the mouth) is on it. */
  grip?: boolean;
  /** Fallback targets, tried in order when the target is out of reach (`alt` in §3.5). */
  alt?: Array<string | Vec3>;
  /** Offset from the target in the actor's frame (+x its left, +y up, +z its front), metres. */
  off?: Vec3;
  /** Seconds to move into the pose (default 0.4; 0.7 when the body lowers). */
  dur?: number;
  /** Seconds to hold the pose before the step ends (it stays held after, until the next reach or `back`). */
  hold?: number;
  /** Return the body to its clip pose instead of reaching. */
  back?: boolean;
  /** The canned clip to play when nothing reaches (an anim name: `salute`, `clap`...). */
  clip?: string;
}

/** What the search found. Angles in degrees; lengths in metres. */
export interface ReachPlan {
  kind: 'direct' | 'alt' | 'lean' | 'crouch' | 'kneel' | 'bow' | 'bring' | 'unreachable';
  /** Which target reached: 0 the target, 1 and on its `alt` entries (-1 none reached, -2 none found). */
  goal: number;
  /** Where the actor walks first (its feet) and the yaw it ends with. */
  spot?: { pos: Vec3; yaw: number; at: Vec3; on?: string };
  /** The crouch and stoop: knees' inside angle (180 straight), the torso from upright, how far the hips dropped. */
  knee?: number;
  torso?: number;
  drop?: number;
  /** The bow: the neck lowered by, and the body pitched by. */
  neck?: number;
  bow?: number;
  /** The pose held, once worked out (after any walk). */
  pose?: BodyPose;
  /** The hand that reaches, when it is not the one asked for (the other one gets there without the body moving). */
  hand?: 'L' | 'R';
  /** Out of reach from where it stands, and staying there (close enough is close enough): `arms` (toward the
   *  player's rooted body, or what it holds) the arms out as far as they go, the face kept out of the player's
   *  view; `lean` (the player's rooted body itself, whose eye does not go with it) the arms and a lean. */
  stretch?: 'arms' | 'lean';
}

/* ----- the body a reach works with ----- */

interface Quad {
  neck: string;
  head: string;
  front: Array<{ leg: string; paw?: string }>;
  hind: Array<{ leg: string; paw?: string }>;
  /** The hind feet's contact point at rest: the bow's pivot. */
  pivot: Vec3;
  /** The neck turn that points the mouth straight down from the neck joint. */
  neckMax: number;
}
interface Body {
  fig: Figure;
  arms: { L: Limb | null; R: Limb | null };
  legs: Limb[];
  hands: { L?: FigAnchor; R?: FigAnchor };
  mouth?: FigAnchor;
  torso?: string;
  head?: string;
  quad?: Quad;
}
const bodyMemo = new WeakMap<Figure, Body>();

function bodyOf(fig: Figure): Body {
  const hit = bodyMemo.get(fig);
  if (hit) return hit;
  const limbs = limbsOf(fig);
  const byKind = (k: string) => fig.parts.filter((p) => kindOf(fig, p.name) === k);
  const torso = byKind('torso')[0]?.name;
  const head = byKind('head')[0]?.name;
  const body: Body = {
    fig,
    arms: limbs.arms,
    legs: limbs.legs,
    hands: { L: anchorByName(fig, 'handL'), R: anchorByName(fig, 'handR') },
    mouth: anchorByName(fig, 'mouth'),
    torso,
    head,
  };
  const neck = byKind('neck').find((p) => p.parent === torso)?.name;
  if (fig.rig === 'quad' && torso && neck && head && body.mouth && movesWith(fig, head, neck)) {
    const g = restGeometry(fig);
    const mid = boxCentre(g.world.get(torso)!)[2];
    const legs = fig.parts.filter((p) => p.parent === torso && kindOf(fig, p.name) === 'thigh');
    const paw = (leg: string) => fig.parts.find((p) => p.parent === leg && kindOf(fig, p.name) === 'foot')?.name;
    const front = legs.filter((l) => g.frames.get(l.name)!.T[2] >= mid).map((l) => ({ leg: l.name, paw: paw(l.name) }));
    const hind = legs.filter((l) => g.frames.get(l.name)!.T[2] < mid).map((l) => ({ leg: l.name, paw: paw(l.name) }));
    const feet = anchorsOf(fig).list.filter((a) => a.type === 'foot' && hind.some((h) => h.paw === a.on));
    if (front.length && feet.length) {
      const pts = feet.map((a) => anchorRest(fig, a));
      const pivot: Vec3 = [0, Math.min(...pts.map((p) => p[1])), pts.reduce((s, p) => s + p[2], 0) / pts.length];
      const pivotN = g.frames.get(neck)!.T;
      const m = anchorRest(fig, body.mouth);
      const neckMax = Math.max(0, Math.min(140, Math.atan2(m[2] - pivotN[2], -(m[1] - pivotN[1])) / DEG));
      body.quad = { neck, head, front, hind, pivot, neckMax };
    }
  }
  bodyMemo.set(fig, body);
  return body;
}

/** The actor's pose without a reach: its seat and part poses (no clip: the reach holds over whatever clip plays;
 *  no earlier hold: a new reach solves from the body as it is without one). */
function bodyPose(e: Entity, fig: Figure): BodyPose {
  const p = { j: {} as Record<string, Vec3>, t: {} as Record<string, Vec3>, root: [0, 0, 0] as Vec3, rootRot: [0, 0, 0] as Vec3 };
  applyBodyTerms(p, e, fig, 0, 0);
  return p;
}

const clonePose = (p: BodyPose): BodyPose => ({
  j: { ...p.j },
  t: { ...(p.t ?? {}) },
  root: p.root ? [...p.root] : [0, 0, 0],
  rootRot: p.rootRot ? [...p.rootRot] : [0, 0, 0],
});

/* ----- where the actor stands: figure space and world ----- */

interface Stand {
  feet: Vec3;
  facing: number;
  scale: number;
}
function standOf(engine: Engine, e: Entity, fig: Figure): Stand {
  return { feet: engine.world.worldPos(e), facing: restFacing(e, fig), scale: e.scale || 1 };
}
function toFig(st: Stand, w: Vec3): Vec3 {
  const a = st.facing * DEG;
  const d = v3sub(w, st.feet);
  const c = Math.cos(a), s = Math.sin(a);
  return [(d[0] * c - d[2] * s) / st.scale, d[1] / st.scale, (d[0] * s + d[2] * c) / st.scale];
}
function dirToFig(st: Stand, d: Vec3): Vec3 {
  const a = st.facing * DEG;
  const c = Math.cos(a), s = Math.sin(a);
  return [d[0] * c - d[2] * s, d[1], d[0] * s + d[2] * c];
}

/* ----- targets ----- */

interface Goal {
  label: string;
  /** On the actor's own body: an anchor, or parts (a hat), read under a pose. */
  self?: { anchor?: FigAnchor; parts?: string[] };
  /** Elsewhere: its world point now. */
  at?: () => Vec3 | null;
  /** The entity it is on (to take hold of; both hands go either side of it). */
  entity?: string;
  /** Across, metres, for both hands. */
  width?: number;
  /** On the actor's own body: the offset in its figure units. */
  offF?: Vec3;
  /** Another's hand (a handshake): the reach keeps the hand it was asked for, crossing the body if it must. */
  hand?: boolean;
}

/** The parts a part reference moves as one: a hat group, else the part with its numbered siblings (`hat_bow_0`,
 *  `hat_bow_1` hung from one parent). */
function groupOf(fig: Figure, part: string): string[] {
  if (kindOf(fig, part) === 'hat') {
    const g = partsOfKind(fig, 'hat').find((gr) => gr.some((n) => movesWith(fig, part, n)));
    if (g) return g;
  }
  const parts = partMap(fig);
  const p = parts.get(part);
  if (!p) return [part];
  const stem = part.replace(/_?\d+$/, '');
  if (stem === part) return [part];
  return fig.parts.filter((q) => q.parent === p.parent && q.name.replace(/_?\d+$/, '') === stem).map((q) => q.name);
}

function resolveGoal(engine: Engine, actor: Entity, ref: string | Vec3, off: Vec3 | undefined, stand: Stand): Goal | null {
  const w = engine.world;
  const offW = (): Vec3 => {
    if (!off) return [0, 0, 0];
    const a = stand.facing * DEG;
    // the actor's frame turned into world axes (as toWorldAxes, unscaled: the offset is in metres)
    return [off[0] * Math.cos(a) + off[2] * Math.sin(a), off[1], -off[0] * Math.sin(a) + off[2] * Math.cos(a)];
  };
  if (typeof ref !== 'string') {
    const p: Vec3 = [ref[0], ref[1], ref[2]];
    return { label: 'a point', at: () => v3add(p, offW()) };
  }
  const plain = w.get(ref);
  if (plain) {
    if (plain.id === actor.id) return null;
    const tf = figureOfEntity(plain);
    // by its handle, else the grip held things get on their body (a watermelon's middle, not its footprint's)
    const grips = tf ? anchorsOf(tf).list.filter((a) => a.type === 'grip') : [];
    const grip = grips.find((a) => a.kind === 'handle' || a.kind === 'held_item') ?? grips[0];
    return {
      label: plain.word,
      entity: plain.id,
      width: tf ? acrossOf(plain, tf, grip?.on, stand) : renderHeight(plain) * 0.5,
      at: () => {
        const t = w.get(plain.id);
        if (!t) return null;
        const base = w.worldPos(t);
        const p = tf && grip ? v3add(base, thingAnchorWorld(t, tf, grip, (id) => w.get(id)).at) : v3add(base, [0, renderHeight(t) / 2, 0]);
        return v3add(p, offW());
      },
    };
  }
  const r = parseAnchorRef(ref);
  if (!r) return null;
  const role = r.role === 'self' ? actor.id : r.role;
  const te = w.get(role);
  const tf = te ? figureOfEntity(te) : null;
  if (!te || !tf) return null;
  const local = r.role === 'self' ? role + ref.slice(r.role.length) : ref;
  const res = resolveAnchor(tf, local, 'point', { strict: false, cls: 'thing' });
  if (!res.ok) return null;
  const a = res.anchors[0];
  const parts = a ? undefined : res.parts ?? (res.part ? groupOf(tf, res.part) : undefined);
  if (!a && !parts) return null;
  if (te.id === actor.id && a?.type === 'base') {
    // the ground under the actor's own feet, offset (a spot in front to put a thing down on): a world point fixed
    // when the reach starts, so the body walks and lowers to it as to anything on the floor
    const p = v3add(v3add(w.worldPos(te), anchorWorld(te, tf, a).at), offW());
    return { label: ref, at: () => p };
  }
  if (te.id === actor.id) {
    return { label: ref, self: a ? { anchor: a } : { parts }, ...(off ? { offF: v3mul(off, 1 / stand.scale) } : {}) };
  }
  return {
    label: ref,
    entity: te.id,
    ...(a?.type === 'hand' ? { hand: true } : {}),
    width: acrossOf(te, tf, a?.on ?? parts?.[0], stand),
    at: () => {
      const t = w.get(te.id);
      if (!t) return null;
      const base = w.worldPos(t);
      const p = a ? thingAnchorWorld(t, tf, a, (id) => w.get(id)).at : partCentreWorld(t, tf, parts!);
      return v3add(v3add(base, p), offW());
    },
  };
}

/** How wide a thing is across the actor's front, metres (both hands go either side of it): the part held (a
 *  door's handle), else its whole box, turned by how it faces the actor; a round one as the ellipse its box
 *  holds. */
function acrossOf(t: Entity, tf: Figure, part: string | undefined, stand: Stand): number {
  const g = restGeometry(tf);
  const b = (part ? g.world.get(part) : undefined) ?? g.all;
  const wx = b.max[0] - b.min[0];
  const wz = b.max[2] - b.min[2];
  // a part's own shape; the whole thing (a derived grip has no part) by its biggest part's
  const big = tf.parts.reduce<Figure['parts'][number] | undefined>((m, p) => (!m || p.size[0] * p.size[1] * p.size[2] > m.size[0] * m.size[1] * m.size[2] ? p : m), undefined);
  const shape = (part ? tf.parts.find((q) => q.name === part) : big)?.shape;
  const a = (restFacing(t, tf) - stand.facing) * DEG;
  const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const round = shape !== undefined && shape !== 'box' && shape !== 'wedge';
  return (round ? Math.hypot(wx * c, wz * s) : wx * c + wz * s) * (t.scale || 1);
}

/** A part group's centre at rest, in its first part's joint frame. */
function groupLocal(fig: Figure, parts: string[]): Vec3 {
  const g = restGeometry(fig);
  let lo: Vec3 = [Infinity, Infinity, Infinity];
  let hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const n of parts) {
    const b = g.world.get(n);
    if (!b) continue;
    lo = [Math.min(lo[0], b.min[0]), Math.min(lo[1], b.min[1]), Math.min(lo[2], b.min[2])];
    hi = [Math.max(hi[0], b.max[0]), Math.max(hi[1], b.max[1]), Math.max(hi[2], b.max[2])];
  }
  const c = boxCentre({ min: lo, max: hi });
  const f = g.frames.get(parts[0])!;
  return apply(transpose(f.R), v3sub(c, f.T));
}
function partCentreWorld(e: Entity, fig: Figure, parts: string[]): Vec3 {
  const f = framesOf(e, fig).get(parts[0]);
  const l = groupLocal(fig, parts);
  return toWorldAxes(e, fig, f ? v3add(f.T, apply(f.R, l)) : l);
}

/** A goal's point in the actor's figure space under a pose. */
function goalPoint(body: Body, goal: Goal, pose: BodyPose, stand: Stand): Vec3 | null {
  if (goal.self) {
    const offF = goal.offF;
    let p: Vec3;
    if (goal.self.anchor) {
      const a = goal.self.anchor;
      p = a.on ? pointOf(body.fig, pose, a.on, anchorLocal(body.fig, a)) : anchorLocal(body.fig, a);
    } else p = pointOf(body.fig, pose, goal.self.parts![0], groupLocal(body.fig, goal.self.parts!));
    return offF ? v3add(p, offF) : p;
  }
  const w = goal.at?.();
  return w ? toFig(stand, w) : null;
}
/** The host part a self goal rides (for CCD: which joints move it). */
function goalHost(goal: Goal): string | undefined {
  return goal.self ? (goal.self.anchor ? goal.self.anchor.on || undefined : goal.self.parts![0]) : undefined;
}

/* ----- solving limbs ----- */

/** How far a point (figure space) lies across the body's midline from a limb's own side, as a share of the
 *  shoulders' width: 0 on its own side, 1 as far across as the other shoulder (more past it). */
export function acrossMidline(limb: Limb, S: Vec3, T: Vec3): number {
  return Math.max(0, -limb.side * T[0]) / Math.max(1e-6, 2 * Math.abs(S[0]));
}

/** Elbows down and back, out to the side as the hand rises past the shoulder. A hand reaching across the body (a
 *  right hand to a point left of the chest) turns the upper arm in at the shoulder instead: the elbow comes forward
 *  and down, a little out to its own side, so the forearm crosses in front of the chest and never through it. */
function elbowPole(limb: Limb, S: Vec3, T: Vec3): Vec3 {
  const d = v3sub(T, S);
  const up = Math.max(0, Math.min(1, d[1] / Math.max(1e-9, v3len(d))));
  const plain: Vec3 = [limb.side * (0.35 + 0.9 * up), -1 + 0.6 * up, -0.7 + 0.3 * up];
  const c = Math.min(1, acrossMidline(limb, S, T));
  if (c <= 0) return v3unit(plain);
  const cross: Vec3 = [limb.side * 0.45, -1, 0.35];
  return v3unit([plain[0] + (cross[0] - plain[0]) * c, plain[1] + (cross[1] - plain[1]) * c, plain[2] + (cross[2] - plain[2]) * c]);
}

/** The torso's box under a pose: its joint frame and its box in that frame, else null. */
function torsoBox(body: Body, pose: BodyPose): { R: M3; T: Vec3; min: Vec3; max: Vec3 } | null {
  if (!body.torso) return null;
  const box = restGeometry(body.fig).local.get(body.torso);
  if (!box) return null;
  const f = frameOf(body.fig, pose, body.torso);
  return { R: f.R, T: f.T, min: box.min, max: box.max };
}

/** A hand's point kept out of the chest: one inside the torso's box, or in front of it closer than a hand's
 *  breadth (a cross-body reach to a point by the other shoulder), goes out in front of it, so the arm bends round
 *  the chest rather than through it. */
function clearOfTorso(body: Body, pose: BodyPose, T: Vec3): Vec3 {
  const tb = torsoBox(body, pose);
  if (!tb) return T;
  const m = 0.03 * body.fig.heightM;
  const q = apply(transpose(tb.R), v3sub(T, tb.T));
  if (q[0] < tb.min[0] - m || q[0] > tb.max[0] + m || q[1] < tb.min[1] || q[1] > tb.max[1] + m) return T;
  if (q[2] < (tb.min[2] + tb.max[2]) / 2 || q[2] >= tb.max[2] + m) return T;
  return v3add(tb.T, apply(tb.R, [q[0], q[1], tb.max[2] + m]));
}

/** Whether an arm goes through the chest under a pose: a point along its upper arm (past the shoulder) or forearm
 *  inside the torso's box, shrunk by `inset` (figure units). */
export function armThroughTorso(fig: Figure, pose: BodyPose, side: 'L' | 'R', inset = 0.01): boolean {
  const body = bodyOf(fig);
  const limb = body.arms[side];
  const tb = torsoBox(body, pose);
  if (!limb || !tb) return false;
  const S = upperJoint(fig, limb, pose);
  const E = frameOf(fig, pose, limb.mid).T;
  const W = frameOf(fig, pose, limb.end).T;
  const H = pointOf(fig, pose, limb.end, limb.tip);
  const pts: Vec3[] = [];
  for (const k of [0.4, 0.7, 1]) pts.push(v3add(S, v3mul(v3sub(E, S), k)));
  for (const k of [0.33, 0.66, 1]) pts.push(v3add(E, v3mul(v3sub(W, E), k)));
  pts.push(H);
  return pts.some((p) => {
    const q = apply(transpose(tb.R), v3sub(p, tb.T));
    return [0, 1, 2].every((i) => q[i] > tb.min[i] + inset && q[i] < tb.max[i] - inset);
  });
}

interface ArmGoal {
  side: 'L' | 'R';
  at: Vec3;
  /** Palm facing (its normal) and the fingers' way, when the hand must turn (palms together). */
  palm?: { n: Vec3; fingers: Vec3 };
}

/** Solve arms onto their points from a pose; returns the pose with them and whether every one reached. */
function solveArms(body: Body, pose: BodyPose, goals: ArmGoal[]): { pose: BodyPose; ok: boolean; worst: number } {
  const out = clonePose(pose);
  let ok = true;
  let worst = 0;
  for (const g of goals) {
    const limb = body.arms[g.side];
    if (!limb) return { pose: out, ok: false, worst: Infinity };
    const S = upperJoint(body.fig, limb, out);
    if (g.palm) {
      // the hand turned so the palm faces n with the fingers along `fingers`; the wrist goes where that puts the palm
      const z = v3unit(g.palm.n);
      const f = v3sub(g.palm.fingers, v3mul(z, v3dot(g.palm.fingers, z)));
      const y = v3mul(v3unit(f, [0, 1, 0]), -1);
      const x = v3cross(y, z);
      const Rh: M3 = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
      const wrist = v3sub(g.at, apply(Rh, limb.tip));
      const sol = twoBone(body.fig, { ...limb, tip: [0, 0, 0] }, out, wrist, elbowPole(limb, S, wrist));
      Object.assign(out.j, sol.j);
      out.j[limb.end] = deltaFor(body.fig, out, limb.end, Rh);
      ok &&= sol.ok;
      worst = Math.max(worst, sol.dist / Math.max(1e-9, sol.reach));
    } else {
      let sol = twoBone(body.fig, limb, out, g.at, elbowPole(limb, S, g.at));
      // through the chest all the same (a point right by the other shoulder): the elbow out wide instead
      if (armThroughTorso(body.fig, { ...out, j: { ...out.j, ...sol.j } }, g.side)) {
        const wide = twoBone(body.fig, limb, out, g.at, v3unit([limb.side, -0.6, 0.4]));
        if (!armThroughTorso(body.fig, { ...out, j: { ...out.j, ...wide.j } }, g.side)) sol = wide;
      }
      Object.assign(out.j, sol.j);
      ok &&= sol.ok;
      worst = Math.max(worst, sol.dist / Math.max(1e-9, sol.reach));
    }
  }
  return { pose: out, ok, worst };
}

/** Where a palm is under a pose. */
function palmAt(body: Body, side: 'L' | 'R', pose: BodyPose): Vec3 | null {
  const limb = body.arms[side];
  return limb ? pointOf(body.fig, pose, limb.end, limb.tip) : null;
}

/** The arm goals a reach makes for a target point (figure space): a hand's own point kept out of its chest when
 *  it is on something else (`body` and `pose` given). */
function armGoals(hand: ReachHand, T: Vec3, goal: Goal, stand: Stand, body?: Body, pose?: BodyPose): ArmGoal[] {
  if (hand === 'L' || hand === 'R') return [{ side: hand, at: body && pose && !goal.self ? clearOfTorso(body, pose, T) : T }];
  if (hand !== 'both') return [];
  // both palms on one point, facing each other; on another thing, one each side of it, half its width out
  const half = goal.self || !goal.width ? 0 : goal.width / 2 / stand.scale;
  const fingers: Vec3 = goal.self ? [0, 0.6, 1] : [0, -0.2, 1];
  return [
    { side: 'L', at: v3add(T, [half, 0, 0]), palm: { n: [-1, 0, 0], fingers } },
    { side: 'R', at: v3add(T, [-half, 0, 0]), palm: { n: [1, 0, 0], fingers } },
  ];
}

/** The mouth's point under a pose. */
function mouthAt(body: Body, pose: BodyPose): Vec3 | null {
  const a = body.mouth;
  if (!a) return null;
  return a.on ? pointOf(body.fig, pose, a.on, anchorLocal(body.fig, a)) : anchorLocal(body.fig, a);
}
/** How near a mouth comes to what it bites: 1% of the figure's height, and at most a tenth of its hand's width
 *  where it has hands, so a bite lands within §4.4's 0.15 hand sizes on any proportions (a re-proportioned baby's
 *  hand can be well under the 7% of its height a stock one is). */
const mouthTol = (body: Body): number => {
  const hand = body.hands.R ?? body.hands.L;
  const b = hand ? restGeometry(body.fig).world.get(hand.on) : undefined;
  return Math.min(0.01 * body.fig.heightM, b ? 0.1 * (b.max[0] - b.min[0]) : Infinity);
};

/** Try a goal from a pose without moving the body: arms by IK, a mouth only if it is already there. */
function reachFrom(body: Body, pose: BodyPose, hand: ReachHand, goal: Goal, stand: Stand): { pose: BodyPose; ok: boolean } | null {
  const T = goalPoint(body, goal, pose, stand);
  if (!T) return null;
  if (hand === 'mouth') {
    const m = mouthAt(body, pose);
    return m ? { pose, ok: v3len(v3sub(m, T)) <= mouthTol(body) } : null;
  }
  const r = solveArms(body, pose, armGoals(hand, T, goal, stand, body, pose));
  return { pose: r.pose, ok: r.ok };
}

/* ----- the lean in place (CCD) ----- */

interface LeanJoint {
  name: string;
  max: number;
}

/** Turn a joint so the point `moving` (which it carries) swings toward `goal`, within `max` degrees of `base`. */
function ccdStep(fig: Figure, pose: BodyPose, base: BodyPose, j: LeanJoint, moving: Vec3, goal: Vec3): void {
  const f = frameOf(fig, pose, j.name);
  const u = v3sub(moving, f.T);
  const v = v3sub(goal, f.T);
  const lu = v3len(u), lv = v3len(v);
  if (lu < 1e-9 || lv < 1e-9) return;
  const axis = v3cross(u, v);
  const sin = v3len(axis) / (lu * lv);
  const cos = v3dot(u, v) / (lu * lv);
  const ang = Math.atan2(sin, cos);
  if (ang < 1e-6) return;
  let R = mul(axisAngle(v3unit(axis), ang), f.R);
  const R0 = frameOf(fig, base, j.name).R;
  const rel = toAxisAngle(mul(R, transpose(R0)));
  if (rel.angle > j.max * DEG) R = mul(axisAngle(rel.axis, j.max * DEG), R0);
  pose.j[j.name] = deltaFor(fig, pose, j.name, R);
}

/** A lean that makes `done` true, as little of it as does: CCD to the limits, then bisection on its size. */
function leanTo(body: Body, base: BodyPose, joints: LeanJoint[], moving: (p: BodyPose) => Vec3 | null, goal: (p: BodyPose) => Vec3 | null, done: (p: BodyPose) => boolean): BodyPose | null {
  if (!joints.length) return null;
  const full = clonePose(base);
  for (let pass = 0; pass < 4; pass++) {
    for (const j of joints) {
      const m = moving(full), g = goal(full);
      if (!m || !g) return null;
      ccdStep(body.fig, full, base, j, m, g);
    }
  }
  if (!done(full)) return null;
  const at = (k: number): BodyPose => {
    const p = clonePose(base);
    for (const j of joints) {
      const a = base.j[j.name] ?? [0, 0, 0];
      const b = full.j[j.name] ?? [0, 0, 0];
      p.j[j.name] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
    return p;
  };
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (done(at(mid))) hi = mid;
    else lo = mid;
  }
  return at(hi);
}

/** The lean joints for a reach, and which of the two points (the limb's reference, the goal) each one carries. */
function leanFor(body: Body, hand: ReachHand, goal: Goal, base: BodyPose, stand: Stand): BodyPose | null {
  const fig = body.fig;
  const host = goalHost(goal);
  const T = (p: BodyPose) => goalPoint(body, goal, p, stand);
  if (hand === 'mouth') {
    const joints: LeanJoint[] = body.quad ? [{ name: body.quad.head, max: 25 }, { name: body.quad.neck, max: Math.max(15, body.quad.neckMax) }] : [body.head && { name: body.head, max: 25 }, body.torso && { name: body.torso, max: 15 }].filter((x): x is LeanJoint => !!x);
    const usable = joints.filter((j) => !host || !movesWith(fig, host, j.name));
    return leanTo(body, base, usable, (p) => mouthAt(body, p), T, (p) => {
      const m = mouthAt(body, p), t = T(p);
      return !!m && !!t && v3len(v3sub(m, t)) <= mouthTol(body);
    });
  }
  const sides: Array<'L' | 'R'> = hand === 'both' ? ['L', 'R'] : [hand];
  const limbs = sides.map((s) => body.arms[s]).filter((l): l is Limb => !!l);
  if (limbs.length !== sides.length) return null;
  const ref = (p: BodyPose): Vec3 => {
    const pts = limbs.map((l) => upperJoint(fig, l, p));
    return v3mul(pts.reduce((s, q) => v3add(s, q), [0, 0, 0] as Vec3), 1 / pts.length);
  };
  const done = (p: BodyPose) => reachFrom(body, p, hand, goal, stand)?.ok ?? false;
  // the torso carries the shoulders toward the goal; on the body's own head, the head carries the goal toward them
  const out: LeanJoint[] = [];
  if (body.head && host && movesWith(fig, host, body.head)) out.push({ name: body.head, max: 25 });
  if (body.torso && !(host && movesWith(fig, host, body.torso))) out.push({ name: body.torso, max: 15 });
  if (!out.length) return null;
  const headJoint = out[0].name === body.head;
  const posed = leanTo(body, base, out, headJoint ? T : ref, headJoint ? ref : T, () => true);
  if (!posed) return null;
  // the lean found, as little of it as the arms need
  const at = (k: number): BodyPose => {
    const p = clonePose(base);
    for (const j of out) {
      const a = base.j[j.name] ?? [0, 0, 0];
      const b = posed.j[j.name] ?? [0, 0, 0];
      p.j[j.name] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
    return p;
  };
  if (!done(at(1))) return null;
  let lo = 0, hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (done(at(mid))) hi = mid;
    else lo = mid;
  }
  return at(hi);
}

/* ----- lowering the body: the crouch and stoop, the bow ----- */

interface Lowered {
  pose: BodyPose;
  knee?: number;
  torso?: number;
  drop?: number;
  neck?: number;
  bow?: number;
}

/** A person along the one path from standing, through the lean (s to 1), to the crouch and stoop (s to 2), then
 *  down onto the knees and hands (s to 3). */
function personPath(body: Body, base: BodyPose, s: number): Lowered {
  if (s > 2 && body.legs.length) return kneelPath(body, base, Math.min(1, s - 2));
  const fig = body.fig;
  const p = clonePose(base);
  const add = (name: string | undefined, dx: number) => {
    if (!name) return;
    const v = p.j[name] ?? [0, 0, 0];
    p.j[name] = [v[0] + dx, v[1], v[2]];
  };
  const lean = Math.min(1, s);
  const u = Math.max(0, s - 1);
  const torso = 15 * lean + 65 * u;
  add(body.torso, torso);
  // the head nods with the lean, then lifts as the body goes down, so the face looks ahead of the feet
  add(body.head, 25 * lean - 40 * u);
  if (u <= 0 || !body.legs.length) return { pose: p, knee: 180, torso, drop: 0 };
  // knees from straight to 45° inside; the hips drop as far as that brings them to the planted ankles
  const fold = 135 * u * DEG;
  const leg = body.legs[0];
  const rest: BodyPose = { j: {} };
  const H0 = upperJoint(fig, leg, rest);
  const A0 = frameOf(fig, rest, leg.end).T;
  const d = v3sub(H0, A0);
  const span = limbSpan(fig, leg, fold);
  const drop = d[1] - Math.sqrt(Math.max(0, span * span - d[0] * d[0] - d[2] * d[2]));
  const r = p.root ?? [0, 0, 0];
  p.root = [r[0], r[1] - drop, r[2]];
  for (const l of body.legs) {
    const ankle = frameOf(fig, rest, l.end).T;
    Object.assign(p.j, twoBone(fig, l, p, ankle, [0, 0.2, 1]).j);
  }
  for (const l of body.legs) p.j[l.end] = deltaFor(fig, p, l.end, restWorld(fig, l.end));
  // a hand the reach does not use rests on top of its thigh by the knee (the reaching ones are solved after)
  for (const [side, arm] of [[1, body.arms.L], [-1, body.arms.R]] as const) {
    const l = body.legs.find((x) => x.side === side);
    if (!arm || !l) continue;
    const th = partMap(fig).get(l.upper)!;
    const f = frameOf(fig, p, l.upper);
    const T = v3add(f.T, apply(f.R, [0, -0.8 * Math.hypot(...partMap(fig).get(l.mid)!.at), Math.min(th.size[0], th.size[2]) / 2]));
    Object.assign(p.j, twoBone(fig, arm, p, T, elbowPole(arm, upperJoint(fig, arm, p), T)).j);
  }
  return { pose: p, knee: 180 - 135 * u, torso, drop: drop };
}

/**
 * A person past the crouch, `u` from 0 (the deepest crouch) to 1 (all fours): the hips come up onto the knees, which
 * rest on the ground under them with the shins flat behind and the feet laid back, the hips sinking back toward the
 * heels at the end; the back goes past level (to 125°) and the head bows (to 65°); the hands come off the thighs
 * onto the ground under the shoulders. So a mouth reaches food lying on the ground (§7.4).
 */
function kneelPath(body: Body, base: BodyPose, u: number): Lowered {
  const fig = body.fig;
  const crouch = personPath(body, base, 2);
  if (u <= 0) return crouch;
  const p = clonePose(base);
  const add = (name: string | undefined, dx: number) => {
    if (!name) return;
    const v = p.j[name] ?? [0, 0, 0];
    p.j[name] = [v[0] + dx, v[1], v[2]];
  };
  const torso = 80 + 45 * u;
  add(body.torso, torso);
  // the face comes round to looking straight down, no further (past that the brow, not the mouth, meets the ground)
  add(body.head, 65 + 25 * u - torso);
  const rest: BodyPose = { j: {} };
  const parts = partMap(fig);
  const leg = body.legs[0];
  const H0 = upperJoint(fig, leg, rest);
  const K0 = frameOf(fig, rest, leg.mid).T;
  const A0 = frameOf(fig, rest, leg.end).T;
  const thigh = v3len(v3sub(K0, H0));
  const shin = v3len(v3sub(A0, K0));
  const sz = parts.get(leg.mid)!.size;
  const kr = Math.min(sz[0], sz[2]) / 2;
  const d0 = crouch.drop ?? 0;
  // up onto the knees, then sinking back a little toward the heels as the face goes down
  const kneelH = (thigh + kr) * (1 - 0.15 * u * u);
  const drop = d0 + (H0[1] - kneelH - d0) * u;
  const r = p.root ?? [0, 0, 0];
  p.root = [r[0], r[1] - drop, r[2]];
  for (const l of body.legs) {
    const ankle = frameOf(fig, rest, l.end).T;
    const H = upperJoint(fig, l, p);
    const back: Vec3 = [ankle[0], kr, H[2] - 0.97 * shin];
    const A: Vec3 = [ankle[0] + (back[0] - ankle[0]) * u, ankle[1] + (back[1] - ankle[1]) * u, ankle[2] + (back[2] - ankle[2]) * u];
    Object.assign(p.j, twoBone(fig, l, p, A, v3unit([0, 0.2 - 0.6 * u, 1])).j);
  }
  // the feet go from flat on the ground to laid back along the shins (the tops of the feet on the ground), turned
  // whichever way keeps the toes out of it
  for (const l of body.legs) {
    const flat = deltaFor(fig, p, l.end, restWorld(fig, l.end));
    const box = restGeometry(fig).local.get(l.end);
    const c = box ? boxCentre(box) : ([0, 0, 0] as Vec3);
    let best: Vec3 = flat;
    let high = -Infinity;
    for (const sign of [1, -1]) {
      const d: Vec3 = [flat[0] * (1 - u) + sign * 90 * u, flat[1] * (1 - u), flat[2] * (1 - u)];
      const q = { ...p, j: { ...p.j, [l.end]: d } };
      const y = pointOf(fig, q, l.end, c)[1];
      if (y > high) {
        high = y;
        best = d;
      }
    }
    p.j[l.end] = best;
  }
  // the hands go from the thighs to the ground under the shoulders, planted a third of the way down (a body that
  // stops partway, its face already low, is on its hands, not hovering them)
  const w = Math.min(1, u / 0.35);
  const hw = w * w * (3 - 2 * w);
  for (const [side, arm] of [[1, body.arms.L], [-1, body.arms.R]] as const) {
    const l = body.legs.find((x) => x.side === side);
    if (!arm || !l) continue;
    const th = parts.get(l.upper)!;
    const f = frameOf(fig, p, l.upper);
    const onThigh = v3add(f.T, apply(f.R, [0, -0.8 * Math.hypot(...parts.get(l.mid)!.at), Math.min(th.size[0], th.size[2]) / 2]));
    const S = upperJoint(fig, arm, p);
    const planted: Vec3 = [S[0], 0.01 * fig.heightM, S[2] + 0.04 * fig.heightM];
    const T: Vec3 = [onThigh[0] + (planted[0] - onThigh[0]) * hw, onThigh[1] + (planted[1] - onThigh[1]) * hw, onThigh[2] + (planted[2] - onThigh[2]) * hw];
    // the wrist turns, as the hand goes down, from the crouch's to palm down with the fingers ahead (the end joint
    // keeps its turn through twoBone, which puts the palm on the point; twice, as the forearm it is turned from moves)
    const PALM_DOWN: M3 = [-1, 0, 0, 0, 0, -1, 0, -1, 0];
    const pole = v3unit([side * 0.6, 0, -1]);
    const j0 = p.j[arm.end] ?? [0, 0, 0];
    Object.assign(p.j, twoBone(fig, arm, p, T, pole).j);
    for (let k = 0; k < 2 && hw > 0; k++) {
      const down = deltaFor(fig, p, arm.end, PALM_DOWN);
      p.j[arm.end] = [j0[0] + (down[0] - j0[0]) * hw, j0[1] + (down[1] - j0[1]) * hw, j0[2] + (down[2] - j0[2]) * hw];
      Object.assign(p.j, twoBone(fig, arm, p, T, pole).j);
    }
  }
  return { pose: p, knee: 45 + 45 * u, torso, drop };
}

/** A four-legged animal along its path: the neck down (s to 1), then the bow about the hind feet (s to 2). */
function quadPath(body: Body, base: BodyPose, s: number): Lowered {
  const fig = body.fig;
  const q = body.quad!;
  const p = clonePose(base);
  const neck = q.neckMax * Math.min(1, s);
  const nv = p.j[q.neck] ?? [0, 0, 0];
  p.j[q.neck] = [nv[0] + neck, nv[1], nv[2]];
  const bow = 25 * Math.max(0, s - 1);
  if (bow <= 0) return { pose: p, neck, bow: 0 };
  const R = rotX(bow * DEG);
  const H = q.pivot;
  const r0 = p.root ?? [0, 0, 0];
  p.root = v3add(r0, v3sub(H, apply(R, H)));
  const rr = p.rootRot ?? [0, 0, 0];
  p.rootRot = [rr[0] + bow, rr[1], rr[2]];
  // the front legs swing forward to keep their feet on the ground
  for (const f of q.front) {
    const legPart = partMap(fig).get(f.leg)!;
    const contact = f.paw ? pawContact(fig, f.paw) : ([0, -Math.hypot(...legPart.size) / 2, 0] as Vec3);
    const pf = frameOf(fig, p, legPart.parent!);
    const S = v3add(pf.T, apply(pf.R, legPart.at));
    // the paw's contact in the leg's frame as the leg hangs at rest, turned by the leg's own rest turn
    const legRest = frameOf(fig, { j: {} }, f.leg).R;
    const c = apply(legRest, contact);
    // the body turned by `bow` about x; find the extra turn g about x putting the contact on y = 0
    const cy = c[1], cz = c[2];
    const rho = Math.hypot(cy, cz);
    const phi0 = Math.atan2(cz, cy);
    const want = -S[1] / Math.max(1e-9, rho);
    if (Math.abs(want) > 1) continue;
    const a1 = Math.acos(want) - phi0, a2 = -Math.acos(want) - phi0;
    const pick = (x: number) => Math.abs(wrapRad(x - bow * DEG));
    const gamma = pick(a1) <= pick(a2) ? a1 : a2;
    const v = p.j[f.leg] ?? [0, 0, 0];
    p.j[f.leg] = [v[0] + gamma / DEG - bow, v[1], v[2]];
  }
  for (const l of [...q.front, ...q.hind]) if (l.paw) p.j[l.paw] = deltaFor(fig, p, l.paw, restWorld(fig, l.paw));
  return { pose: p, neck, bow };
}
const wrapRad = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** The point a paw stands on (its box's bottom middle), in its leg's joint frame. */
function pawContact(fig: Figure, paw: string): Vec3 {
  const p = partMap(fig).get(paw)!;
  const b = restGeometry(fig).local.get(paw)!;
  const c = boxCentre(b);
  return v3add(p.at, apply(euler(p.rot), [c[0], b.min[1], c[2]]));
}

/** The first point along a path that makes `ok` true (bisection), or null when its end does not. */
function firstAlong<P>(path: (s: number) => P, ok: (p: P) => boolean, sMax: number): { s: number; p: P } | null {
  const p0 = path(0);
  if (ok(p0)) return { s: 0, p: p0 };
  if (sMax <= 0) return null;
  const pm = path(sMax);
  if (!ok(pm)) return null;
  let lo = 0, hi = sMax, best = pm;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const pmid = path(mid);
    if (ok(pmid)) {
      hi = mid;
      best = pmid;
    } else lo = mid;
  }
  return { s: hi, p: best };
}

/* ----- the plan ----- */

interface Working {
  engine: Engine;
  actor: Entity;
  body: Body;
  args: ReachArgs;
  goals: Array<Goal | null>;
  base: BodyPose;
  stand: Stand;
}

/** Reach a goal by walking and lowering the body (lean allowing): the plan, with where to stand. */
function lowerFor(wk: Working, gi: number): ReachPlan | null {
  const { engine, actor, body, args, base } = wk;
  const goal = wk.goals[gi];
  if (!goal?.at || goal.self) return null;
  const T = goal.at();
  if (!T) return null;
  const world = engine.world;
  const k = wk.stand.scale;
  const floor = world.ground(T[0], T[2]);
  const ty = (T[1] - floor) / k;
  const fig = body.fig;
  const sides: Array<'L' | 'R'> = args.hand === 'both' ? ['L', 'R'] : args.hand === 'mouth' ? [] : [args.hand];
  const limbs = sides.map((s) => body.arms[s]);
  if (limbs.some((l) => !l)) return null;
  if (args.hand === 'mouth' && !body.mouth) return null;
  const quad = args.hand === 'mouth' && !!body.quad;
  if (!quad && !body.torso) return null;
  const path = (s: number) => (quad ? quadPath(body, base, s) : personPath(body, base, s));
  const ref = (p: BodyPose): Vec3 => {
    if (args.hand === 'mouth') return mouthAt(body, p)!;
    const pts = limbs.map((l) => upperJoint(fig, l!, p));
    return v3mul(pts.reduce((s, q) => v3add(s, q), [0, 0, 0] as Vec3), 1 / pts.length);
  };
  const reachOf = (p: BodyPose): number => (args.hand === 'mouth' ? mouthTol(body) : Math.min(...limbs.map((l) => limbReach(fig, l!, p))));
  const margin = args.hand === 'mouth' ? 1 : 0.98;
  // the target within reach straight below the reference point (lowering the body only takes it further from one
  // above)
  const ok = (low: Lowered) => ref(low.pose)[1] - ty <= reachOf(low.pose) * margin;
  if (ty - ref(base)[1] > reachOf(base) * margin) return null;
  const found = firstAlong(path, ok, args.lean ? (quad ? 2 : 3) : 0);
  if (!found) return null;
  const P = ref(found.p.pose);
  const R = reachOf(found.p.pose);
  const dy = Math.abs(P[1] - ty);
  const ahead = args.hand === 'mouth' ? 0 : Math.sqrt(Math.max(0, (0.95 * R) ** 2 - dy * dy));
  // face the target from where the actor stands, and stand so the reference point is over it
  const feet = world.worldPos(actor);
  const dx = T[0] - feet[0], dz = T[2] - feet[2];
  const facing = Math.hypot(dx, dz) > 1e-3 ? Math.atan2(dx, dz) / DEG : restFacing(actor, fig);
  const a = facing * DEG;
  const lx = P[0] * k, lz = (P[2] + ahead) * k;
  const ox = lx * Math.cos(a) + lz * Math.sin(a), oz = -lx * Math.sin(a) + lz * Math.cos(a);
  const x = T[0] - ox, z = T[2] - oz;
  const yaw = fig.view === 'side' ? facing + 90 : facing;
  const kind: ReachPlan['kind'] = found.s > 2 ? 'kneel' : found.s > 1 ? (quad ? 'bow' : 'crouch') : found.s > 0 ? 'lean' : gi ? 'alt' : 'direct';
  const low = found.p;
  return {
    kind,
    goal: gi,
    spot: { pos: [x, world.ground(x, z), z], yaw, at: [...T], ...(goal.entity ? { on: goal.entity } : {}) },
    ...(low.knee !== undefined && found.s > 1 ? { knee: low.knee, torso: low.torso, drop: (low.drop ?? 0) * k } : {}),
    ...(quad ? { neck: low.neck, bow: low.bow } : {}),
    pose: low.pose,
  };
}

/** Point at a goal out of reach from where the actor stands (the player's rooted body): it turns to face it there,
 *  and the arm goes out toward it as far as it goes (finalPose solves it once it faces the goal). A goal already
 *  within KEEP_FACING_DEG of where it faces is reached without turning (the player's view stays put). */
function pointFor(wk: Working, gi: number, stretch: 'arms' | 'lean' = 'lean'): ReachPlan | null {
  const { engine, actor, body, args, base } = wk;
  const goal = wk.goals[gi];
  if (!goal?.at || goal.self || args.hand === 'mouth') return null;
  const T = goal.at();
  if (!T) return null;
  const feet = engine.world.worldPos(actor);
  const dx = T[0] - feet[0], dz = T[2] - feet[2];
  const now = restFacing(actor, body.fig);
  let facing = Math.hypot(dx, dz) > 1e-3 ? Math.atan2(dx, dz) / DEG : now;
  const off = Math.abs(((((facing - now) % 360) + 540) % 360) - 180);
  if (off <= KEEP_FACING_DEG) facing = now;
  const yaw = facing === now ? (actor.yaw ?? 0) : body.fig.view === 'side' ? facing + 90 : facing;
  return { kind: 'direct', goal: gi, spot: { pos: [feet[0], feet[1], feet[2]], yaw, at: [T[0], T[1], T[2]] }, pose: base, stretch };
}

/** A reach toward a goal this near where the body faces is made without turning to it (degrees). */
const KEEP_FACING_DEG = 40;

/** Whether a reach's target is the player's rooted body, or something it holds (a thing held out to be taken). */
function onRootedBody(engine: Engine, goal: Goal | null): boolean {
  const w = engine.world;
  for (let e = goal?.entity ? w.get(goal.entity) : undefined, n = 0; e && n < 8; e = e.parent ? w.get(e.parent) : undefined, n++) if (engine.bodyRooted(e.id)) return true;
  return false;
}

/**
 * Which hand reaches (design: "As built (two-person acts with the player)"). The hand asked for, unless it is a
 * plain one-hand reach (not taking hold of the thing, not to another's hand, the other hand free) that it cannot
 * make from where the body stands and the other hand can: that one, the body not moving. A handshake keeps the
 * right hand and crosses the body to the other's right when it must. `near` (for a stretch, where neither reaches)
 * takes the hand whose shoulder is nearer the target.
 */
function pickHand(wk: Working, gi: number, near = false): 'L' | 'R' | null {
  const { engine, actor, body, args, base, stand } = wk;
  const goal = wk.goals[gi];
  if ((args.hand !== 'L' && args.hand !== 'R') || args.grip || !goal || goal.self || goal.hand) return null;
  const other = args.hand === 'L' ? 'R' : 'L';
  const held = handsOf(engine, actor.id);
  if (held.both !== undefined || (other === 'L' ? held.l : held.r) !== undefined) return null;
  const mine = body.arms[args.hand], theirs = body.arms[other];
  if (!mine || !theirs) return null;
  const T = goalPoint(body, goal, base, stand);
  if (!T) return null;
  if (near) {
    const d = (l: Limb) => v3len(v3sub(T, upperJoint(body.fig, l, base))) / Math.max(1e-6, limbReach(body.fig, l, base));
    return d(theirs) < d(mine) - 0.1 ? other : null;
  }
  return reachFrom(body, base, other, goal, stand)?.ok ? other : null;
}

/**
 * The arms of a person carrying a thing in front of them, as the library's pick up leaves a carrier's (the player's
 * avatar in third person holds what they carry so): one wider than the chest, or `heavy`, in both arms, the hands
 * either side of it at the chest (`width` and `depth` its size, figure units); else in the right hand, held a
 * little forward at the waist. Null for a figure without the arms.
 */
export function carryPose(fig: Figure, width: number, depth: number, heavy = false): { pose: BodyPose; both: boolean } | null {
  const body = bodyOf(fig);
  const R = body.arms.R, L = body.arms.L;
  if (!R || !L) return null;
  const base: BodyPose = { j: {}, t: {}, root: [0, 0, 0], rootRot: [0, 0, 0] };
  const reach = limbReach(fig, R, base);
  const sR = upperJoint(fig, R, base);
  const sL = upperJoint(fig, L, base);
  const both = heavy || width > Math.abs(sL[0] - sR[0]);
  if (!both) return { both, pose: solveArms(body, base, [{ side: 'R', at: v3add(sR, [0.15 * reach, -0.6 * reach, 0.55 * reach]) }]).pose };
  const chest = anchorsOf(fig).list.find((a) => a.type === 'chest');
  const mid = v3mul(v3add(sL, sR), 0.5);
  const at = chest ? anchorRest(fig, chest) : v3add(mid, [0, -0.35 * reach, 0]);
  const T = v3add(at, [0, 0, depth / 2 + 0.03]);
  const half = Math.max(0.06, width / 2);
  const fingers: Vec3 = [0, -0.2, 1];
  const pose = solveArms(body, base, [
    { side: 'L', at: v3add(T, [half, 0, 0]), palm: { n: [-1, 0, 0], fingers } },
    { side: 'R', at: v3add(T, [-half, 0, 0]), palm: { n: [1, 0, 0], fingers } },
  ]).pose;
  return { both, pose };
}

/** Bring a part of the actor's own body (a hat) down to the hand that reaches up for it. */
function bringFor(wk: Working, gi: number): ReachPlan | null {
  const { body, args, base, stand } = wk;
  const goal = wk.goals[gi];
  if (!goal?.self || (args.hand !== 'L' && args.hand !== 'R')) return null;
  const limb = body.arms[args.hand];
  if (!limb) return null;
  const host = goalHost(goal);
  if (!host || movesWith(body.fig, host, limb.upper)) return null;
  const parts = goal.self.parts ?? groupOf(body.fig, host);
  const G = goalPoint(body, goal, base, stand)!;
  const S = upperJoint(body.fig, limb, base);
  const reach = limbReach(body.fig, limb, base);
  const toward = v3sub(G, S);
  const palmGoal = v3add(S, v3mul(v3unit(toward), Math.min(v3len(toward), 0.85 * reach)));
  const arm = solveArms(body, base, [{ side: args.hand, at: palmGoal }]);
  const pose = arm.pose;
  const palm = palmAt(body, args.hand, pose)!;
  const move = v3sub(palm, G);
  pose.t ??= {};
  const parts0 = partMap(body.fig);
  for (const n of parts) {
    const parent = parts0.get(n)?.parent;
    const pf = parent ? frameOf(body.fig, pose, parent) : { R: [1, 0, 0, 0, 1, 0, 0, 0, 1] as M3, T: [0, 0, 0] as Vec3 };
    const local = apply(transpose(pf.R), move);
    pose.t[n] = v3add(pose.t[n] ?? [0, 0, 0], local);
  }
  return { kind: 'bring', goal: gi, pose };
}

/** Work out a reach: what reaches the target (or a fallback), and the pose, unless it walks first. */
export function planReach(engine: Engine, args: ReachArgs): ReachPlan {
  const actor = engine.world.get(args.actor);
  const fig = actor ? figureOfEntity(actor) : null;
  if (!actor || !fig || args.target === undefined) return { kind: 'unreachable', goal: -1 };
  const body = bodyOf(fig);
  const stand = standOf(engine, actor, fig);
  {
    const base = bodyPose(actor, fig);
    const goals = [args.target, ...(args.alt ?? [])].map((r) => resolveGoal(engine, actor, r, args.off, stand));
    if (goals.every((g) => !g)) return { kind: 'unreachable', goal: -2 };
    const wk: Working = { engine, actor, body, args, goals, base, stand };
    // where it stands: the target, then each fallback
    for (let i = 0; i < goals.length; i++) {
      const g = goals[i];
      if (!g) continue;
      const r = reachFrom(body, base, args.hand, g, stand);
      if (r?.ok) return { kind: i ? 'alt' : 'direct', goal: i, pose: r.pose };
    }
    // the other hand, where it gets there and the one asked for does not
    for (let i = 0; i < goals.length; i++) {
      const g = goals[i];
      const h = g ? pickHand(wk, i) : null;
      const r = h ? reachFrom(body, base, h, g!, stand) : null;
      if (h && r?.ok) return { kind: i ? 'alt' : 'direct', goal: i, pose: r.pose, hand: h };
    }
    if (args.lean) {
      for (let i = 0; i < goals.length; i++) {
        const g = goals[i];
        if (!g) continue;
        const leaned = leanFor(body, args.hand, g, base, stand);
        if (!leaned) continue;
        const r = reachFrom(body, leaned, args.hand, g, stand);
        if (r?.ok) return { kind: 'lean', goal: i, pose: r.pose };
      }
    }
    // the player's body does things from where it stands (engine/body.ts): it turns to the target and points at it
    if (engine.bodyRooted(actor.id)) {
      for (let i = 0; i < goals.length; i++) {
        // a lean into what is just out of the arm's reach (a hand held out to shake); only the arm at what is further
        const T = goals[i]?.at?.();
        const near = !!T && v3len(v3sub(T, engine.world.worldPos(actor))) < renderHeight(actor);
        const p = pointFor(wk, i, near ? 'lean' : 'arms');
        if (p) return p;
      }
    }
    // toward the player's rooted body, or what it holds: from where it stands (it came to stand in front of them),
    // as far as the arms go; it never walks on into them
    else if (goals.some((g) => onRootedBody(engine, g))) {
      for (let i = 0; i < goals.length; i++) {
        const p = pointFor(wk, i, 'arms');
        if (!p) continue;
        const h = pickHand(wk, i, true);
        return h ? { ...p, hand: h } : p;
      }
    }
    // walking and lowering the body: things elsewhere, for a body that stands on its own feet
    else if (!actor.parent) {
      for (let i = 0; i < goals.length; i++) {
        const p = lowerFor(wk, i);
        if (p) return p;
      }
    }
    const b = bringFor(wk, 0);
    if (b) return b;
    return { kind: 'unreachable', goal: -1 };
  }
}

/** The pose for a plan once the actor stands where it reaches from: the lowered body, the limb on the target. */
function finalPose(engine: Engine, args: ReachArgs, plan: ReachPlan): BodyPose | null {
  const actor = engine.world.get(args.actor);
  const fig = actor ? figureOfEntity(actor) : null;
  if (!actor || !fig || !plan.pose) return null;
  if (!plan.spot) return plan.pose;
  const body = bodyOf(fig);
  const stand = standOf(engine, actor, fig);
  const ref = plan.goal === 0 ? args.target : args.alt?.[plan.goal - 1];
  if (ref === undefined) return plan.pose;
  const goal = resolveGoal(engine, actor, ref, args.off, stand);
  if (!goal) return plan.pose;
  if (args.hand === 'mouth') return plan.pose;
  const T = goalPoint(body, goal, plan.pose, stand);
  if (!T) return plan.pose;
  return solveArms(body, plan.pose, armGoals(args.hand, T, goal, stand, body, plan.pose)).pose;
}

/**
 * The pose for a reach from short of its spot (the way there was shut close by): as near as the arms get, from the
 * body lowered as planned or from a lean or a little crouch toward the target, whichever puts the hand nearest. The act goes on either
 * way; the hand just falls a little short.
 */
function shortPose(engine: Engine, args: ReachArgs, plan: ReachPlan, steps: readonly number[] = [0.5, 1, 1.25, 1.5]): BodyPose | null {
  const actor = engine.world.get(args.actor);
  const fig = actor ? figureOfEntity(actor) : null;
  if (!actor || !fig || !plan.pose) return null;
  const body = bodyOf(fig);
  const stand = standOf(engine, actor, fig);
  const ref = plan.goal === 0 ? args.target : args.alt?.[plan.goal - 1];
  if (ref === undefined || args.hand === 'mouth') return plan.pose;
  const goal = resolveGoal(engine, actor, ref, args.off, stand);
  if (!goal) return plan.pose;
  const T = goalPoint(body, goal, plan.pose, stand);
  if (!T) return plan.pose;
  let best = solveArms(body, plan.pose, armGoals(args.hand, T, goal, stand, body, plan.pose));
  if (best.ok || !body.torso || body.quad) return best.pose;
  // along the body's own path from standing: the lean, then the start of the crouch
  const base = bodyPose(actor, fig);
  for (const k of steps) {
    const pose = personPath(body, base, k).pose;
    const Tk = goalPoint(body, goal, pose, stand);
    if (!Tk) continue;
    const r = solveArms(body, pose, armGoals(args.hand, Tk, goal, stand, body, pose));
    if (r.worst < best.worst - 1e-6) best = r;
  }
  return best.pose;
}

/* ----- the task ----- */

/** A body walking up to reach something is this share of its footprint wide. */
const REACH_BODY = 0.7;

/** Searches started per logic step, per engine. */
export const SEARCHES_PER_STEP = 2;
const budgets = new WeakMap<Engine, { tick: number; n: number }>();
function takeSearch(engine: Engine): boolean {
  const b = budgets.get(engine);
  if (!b || b.tick !== engine.tick) {
    budgets.set(engine, { tick: engine.tick, n: 1 });
    return true;
  }
  if (b.n >= SEARCHES_PER_STEP) return false;
  b.n++;
  return true;
}

const smooth = (k: number) => k * k * (3 - 2 * k);

/** A reach on the scheduler: it plans when it starts (or waits its turn), walks if it must, moves into the pose,
 *  takes hold if asked, and holds. With `back`, it blends the body back to its clip pose. */
export class ReachTask implements Task {
  entity: string;
  channel: Channel = 'pose:@reach';
  /** Its feet, while it runs: idle life leaves a reaching body where it is, and a move on it ends the reach. */
  claims: Array<{ entity: string; channel: Channel }> = [];
  delay = 0;
  started = false;
  preempted = false;
  /** What the search found (null until it has run). */
  plan: ReachPlan | null = null;
  private phase: 'plan' | 'walk' | 'blend' | 'hold' | 'clip' | 'back' | 'done' = 'plan';
  private t = 0;
  private dur = 0.4;
  private walking = false;
  /** Walking along the ground: round what is in the way, for at most `cap` seconds, close enough within `loose` of
   *  the target. */
  private steer?: Steer;
  private cap = 0;
  private loose = 1;
  /** Where the plan wanted it to stand, before a free spot was found. */
  private planned: Vec3 = [0, 0, 0];
  private clipTask: Task | null = null;
  private hold: IkHold | null = null;
  private backFrom = 1;

  constructor(
    private readonly engine: Engine,
    private readonly script: Script,
    public args: ReachArgs,
  ) {
    this.entity = args.actor;
    if (!args.back) this.claims = [{ entity: args.actor, channel: 'xz' }];
  }

  start(): boolean {
    if (!this.engine.world.has(this.args.actor)) return false;
    if (this.args.back) {
      const ik = this.engine.world.trans(this.args.actor).ik;
      if (!ik) return false;
      this.phase = 'back';
      this.backFrom = ik.w;
      this.dur = this.args.dur ?? 0.4;
    }
    return true;
  }

  update(dt: number): boolean {
    const w = this.engine.world;
    const e = w.get(this.args.actor);
    if (!e) return true;
    const tr = w.trans(e.id);
    switch (this.phase) {
      case 'plan': {
        if (!takeSearch(this.engine)) return false;
        const plan = planReach(this.engine, this.args);
        this.plan = plan;
        // the other hand gets there: it reaches instead
        if (plan.hand && plan.hand !== this.args.hand) this.args = { ...this.args, hand: plan.hand };
        if (plan.kind === 'unreachable') {
          const where = typeof this.args.target === 'string' ? this.args.target : 'a point';
          if (plan.goal === -2) this.engine.warn('ANCHOR_MISSING', `${e.word}: nothing to reach at ${where}`);
          else this.engine.warn('UNREACHABLE', `${e.word} cannot reach ${where} with ${this.args.hand === 'mouth' ? 'its mouth' : this.args.hand === 'both' ? 'both hands' : `hand ${this.args.hand}`}`);
          const name = this.args.clip;
          if (name && (ANIM as readonly string[]).includes(name)) {
            const action = { op: 'anim', id: e.id, name } as AnimAction;
            this.clipTask = makeTasks(action, this.script, this.engine)[0] ?? null;
            if (this.clipTask && this.clipTask.start()) {
              this.phase = 'clip';
              return false;
            }
          }
          return true;
        }
        this.dur = this.args.dur ?? (plan.kind === 'kneel' ? 1 : plan.kind === 'crouch' || plan.kind === 'bow' ? 0.7 : 0.4);
        // already there: within 1% of the actor's height (2 cm on a man), and a mouth, which only the body carries
        // over its target, within its bite (a baby's, a quarter-size one's above all, would miss a watermelon's top
        // by the step it did not take)
        const near = this.args.hand === 'mouth' ? Math.min(0.01 * renderHeight(e), mouthTol(bodyOf(figureOfEntity(e)!)) * e.scale) : 0.01 * renderHeight(e);
        if (plan.spot && Math.hypot(plan.spot.pos[0] - e.pos[0], plan.spot.pos[2] - e.pos[2]) > near) this.groundWalk(e, plan.spot);
        if (plan.spot && Math.hypot(plan.spot.pos[0] - e.pos[0], plan.spot.pos[2] - e.pos[2]) > near) {
          this.phase = 'walk';
          this.walking = true;
          tr.walk = 'face';
          return false;
        }
        if (plan.spot) this.arrive(e);
        this.beginBlend();
        return false;
      }
      case 'walk': {
        const spot = this.plan!.spot!;
        if (tr.ik) {
          // an earlier hold lets go as the walk starts
          tr.ik.w = Math.max(0, tr.ik.w - dt / 0.3);
          if (tr.ik.w <= 0) delete tr.ik;
        }
        const dx = spot.pos[0] - e.pos[0], dz = spot.pos[2] - e.pos[2];
        const dist = Math.hypot(dx, dz);
        // a gait's speed for its legs, the feet planted by the walk clip (§7.5)
        const speed = gaitSpeed(e, e.kind === 'animal' ? 2.2 : 1.4, 'walk');
        const step = speed * dt;
        if (this.steer) {
          // round what is in the way, never through it: close enough (the way shut near the spot, or stuck within a
          // reach of the target), or out of time, it reaches from where it stands
          const steer = this.steer;
          this.t += dt;
          const [mx, mz] = steer.advance(spot.pos[0], spot.pos[2], step, dt);
          e.pos[1] = w.ground(e.pos[0], e.pos[2]);
          const moved = Math.hypot(mx, mz);
          if (moved > 1e-4) {
            const fig = figureOfEntity(e);
            const heading = Math.atan2(mx, mz) / DEG;
            e.yaw = fig?.view === 'side' ? heading + 90 : heading;
            e.flip = false;
            e.faceDir = [mx / moved, mz / moved];
          }
          travel(this.engine, e, moved, dt, 'walk');
          const left = Math.hypot(spot.pos[0] - e.pos[0], spot.pos[2] - e.pos[2]);
          const off = Math.hypot(spot.at[0] - e.pos[0], spot.at[2] - e.pos[2]);
          if (left <= 1e-3 || this.t > this.cap || steer.stuck || (steer.blocked && (left < steer.body.r + 0.75 || off < this.loose))) {
            if (left <= 1e-3) [e.pos[0], e.pos[2]] = [spot.pos[0], spot.pos[2]];
            this.steer = undefined;
            this.endWalk();
            this.arrive(e, Math.hypot(this.planned[0] - e.pos[0], this.planned[2] - e.pos[2]) <= 0.02);
            this.beginBlend();
          }
          return false;
        }
        if (dist <= step) {
          e.pos[0] = spot.pos[0];
          e.pos[2] = spot.pos[2];
          e.pos[1] = w.ground(e.pos[0], e.pos[2]);
          this.endWalk();
          this.arrive(e);
          this.beginBlend();
          return false;
        }
        const fig = figureOfEntity(e);
        const heading = Math.atan2(dx, dz) / DEG;
        e.yaw = fig?.view === 'side' ? heading + 90 : heading;
        e.flip = false;
        e.faceDir = [dx / dist, dz / dist];
        e.pos[0] += (dx / dist) * step;
        e.pos[2] += (dz / dist) * step;
        e.pos[1] = w.ground(e.pos[0], e.pos[2]);
        travel(this.engine, e, step, dt, 'walk');
        return false;
      }
      case 'blend': {
        this.t += dt;
        const k = Math.min(1, this.t / Math.max(1e-6, this.dur));
        if (this.hold) {
          this.hold.w = smooth(k);
          if (k >= 1) delete this.hold.from;
        }
        if (k < 1) return false;
        if (this.args.grip) this.takeHold(e);
        this.phase = 'hold';
        this.t = 0;
        return (this.args.hold ?? 0) <= 0;
      }
      case 'hold':
        this.t += dt;
        return this.t >= (this.args.hold ?? 0);
      case 'clip':
        if (!this.clipTask || this.clipTask.update(dt)) return true;
        return false;
      case 'back': {
        this.t += dt;
        const k = Math.min(1, this.t / Math.max(1e-6, this.dur));
        const ik = tr.ik;
        if (!ik) return true;
        ik.w = this.backFrom * (1 - smooth(k));
        if (k >= 1) {
          delete tr.ik;
          return true;
        }
        return false;
      }
      default:
        return true;
    }
  }

  cancel(): void {
    this.endWalk();
    this.clipTask?.cancel?.();
    const tr = this.engine.world.transient.get(this.args.actor);
    if (tr?.ik && this.hold === tr.ik) delete tr.ik.from;
  }

  /**
   * A walk to the spot along the ground goes round what is in the way (design: "As built (approach)"): a spot in
   * something solid (the middle of the table the cup is on) becomes the nearest free one round the target, and it
   * steers there, stopping close enough. A body on something (a seat, a horse) or off the ground walks straight, as
   * before.
   */
  private groundWalk(e: Entity, spot: NonNullable<ReachPlan['spot']>): void {
    const w = this.engine.world;
    if (e.parent || !w.onGround(e, 0.1)) return;
    // the last steps up to something to reach: its legs and middle, not its elbows (a man's toes go under the edge
    // of the table he bends over)
    const body = moverBody(e, { skip: spot.on ? [spot.on] : [], turns: true });
    body.r = Math.max(0.04, body.r * REACH_BODY);
    this.planned = [...spot.pos];
    const free = standSpot(w, e, body, spot.pos, spot.at);
    if (free) spot.pos = free;
    const dist = Math.hypot(spot.pos[0] - e.pos[0], spot.pos[2] - e.pos[2]);
    const reach = Math.max(0.3, Math.hypot(spot.pos[0] - spot.at[0], spot.pos[2] - spot.at[2]));
    this.loose = Math.max(0.7 * (e.scale || 1), reach + 0.35, body.r + 0.5);
    this.steer = new Steer(w, e, body);
    this.t = 0;
    // a reach's walk is the last few steps (the long way round is the approach's): it does not wander for long
    this.cap = (1.5 * dist) / gaitSpeed(e, e.kind === 'animal' ? 2.2 : 1.4, 'walk') + 2;
  }

  /** At the spot: face the target exactly, then work the pose out where it stands. Short of it (stopped close by),
   *  it faces the target from where it is and reaches toward it as far as it goes. */
  private arrive(e: Entity, exact = true): void {
    const plan = this.plan!;
    if (plan.spot) {
      const p = this.engine.world.worldPos(e);
      const at = plan.spot.at;
      const fig = figureOfEntity(e);
      if (exact || Math.hypot(at[0] - p[0], at[2] - p[2]) < 1e-3) e.yaw = plan.spot.yaw;
      else {
        const heading = Math.atan2(at[0] - p[0], at[2] - p[2]) / DEG;
        e.yaw = fig?.view === 'side' ? heading + 90 : heading;
      }
      e.flip = false;
    }
    // a stretch toward the player's body: the arms only (her face stays out of their view); the player's own body
    // may lean into it too (their eye does not go with it)
    const pose = plan.stretch ? shortPose(this.engine, this.args, plan, plan.stretch === 'lean' ? [0.5, 1] : []) : exact ? finalPose(this.engine, this.args, plan) : shortPose(this.engine, this.args, plan);
    plan.pose = pose ?? plan.pose;
  }

  private beginBlend(): void {
    const tr = this.engine.world.trans(this.args.actor);
    const old = tr.ik;
    this.hold = { pose: this.plan!.pose!, w: 0, ...(old && old.w > 0 ? { from: { pose: old.pose, w: old.w } } : {}) };
    tr.ik = this.hold;
    this.phase = 'blend';
    this.t = 0;
  }

  /** Take the target in the reaching hand (both hands: against the chest; the mouth: in it). */
  private takeHold(e: Entity): void {
    // an entity, or the thing an anchor reference is on (`cup_1.handle`)
    const ref = this.args.target;
    const target = typeof ref === 'string' ? (this.engine.world.get(ref) ?? this.engine.world.get(parseAnchorRef(ref)?.role ?? '')) : undefined;
    if (!target || target.id === e.id) return;
    const where: `@${string}` = this.args.hand === 'both' ? '@chest' : this.args.hand === 'mouth' ? '@mouth' : `@hand${this.args.hand}`;
    const fig = figureOfEntity(e);
    if (!fig || !anchorByName(fig, where.slice(1))) return;
    // a hand that holds something else already does not take another (engine/hands.ts): the program's own attach
    // says NO_SLOT
    const h = handsOf(this.engine, e.id);
    const busy = (x?: string) => x !== undefined && x !== target.id;
    if (this.args.hand === 'both' ? busy(h.both) || busy(h.r) || busy(h.l) : this.args.hand === 'mouth' ? busy(h.mouth) : busy(h.both) || busy(this.args.hand === 'L' ? h.l : h.r)) return;
    if (this.engine.world.attach(target.id, e.id, where)) this.engine.emit({ type: 'attach', id: target.id, to: e.id });
  }

  private endWalk(): void {
    if (!this.walking) return;
    this.walking = false;
    const tr = this.engine.world.transient.get(this.args.actor);
    if (tr) delete tr.walk;
    endTravel(this.engine, this.args.actor);
  }
}

/**
 * The reach step's entry point: a task for the scheduler (the act language's `reach` makes one per step). It plans
 * when it starts, at most SEARCHES_PER_STEP per logic step.
 */
export function startReach(engine: Engine, script: Script, args: ReachArgs): ReachTask {
  return new ReachTask(engine, script, args);
}

/** Run one reach as a script of its own (tests, the console, v1 callers): returns the task to watch. */
export function runReach(engine: Engine, args: ReachArgs, id?: string): ReachTask {
  const script = engine.run([], id);
  const task = startReach(engine, script, args);
  script.running.push(task);
  return task;
}
