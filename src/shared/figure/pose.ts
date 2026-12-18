/**
 * The bridge between a code-drawn figure and the entity that shows it in the world: which way the solid model
 * faces, how its parts are moved away from their rest pose (`pose` steps, operated movers, pieces taken off),
 * where its anchors are in the world, and the figure of a piece taken off it.
 *
 * Shared by the engine (anchors, detaching) and every renderer, so they agree on where things are.
 */
import type { Entity, PartPose, Vec3 } from '../types';
import type { Figure, FigPart } from './types';
import { apply, euler, measure, solve, toEuler, type Frame } from './math';
export { toEuler };
import { anchorByName, anchorPosed, type FigAnchor } from './anchors';
import { clipDuration, samplePose } from './anim';
import { seatedPose } from './seated';
import type { BodyPose } from './limbs';

const DEG = Math.PI / 180;

/**
 * Which way the solid model faces when it is not walking or looking at something: degrees about y, turning the
 * figure's +z. Front-view figures face the entity's yaw; profile figures (vehicles, animals) show their side to
 * it, nose to the left (or the right when flipped), like their paper cutout.
 */
export function restFacing(e: Pick<Entity, 'yaw' | 'flip'>, fig: Pick<Figure, 'view'>): number {
  const yaw = e.yaw ?? 0;
  return fig.view === 'side' ? yaw + (e.flip ? 90 : -90) : yaw;
}

/** Joint deltas for the animator from the entity's part poses, at clock `time` (spinning parts keep turning).
 *  Parts that came off (`off_<name>`) are hidden. With the figure, movers that start on (and were never
 *  operated) show on; `spin` puts each such spinning part that many degrees round instead of where `time` has
 *  turned it (to see the whole of its sweep). */
export function partOverrides(e: Pick<Entity, 'pose' | 'state'>, time: number, fig?: Figure, spin?: number): { j: Record<string, Vec3>; t: Record<string, Vec3>; sc: Record<string, number> } {
  const j: Record<string, Vec3> = {};
  const t: Record<string, Vec3> = {};
  const sc: Record<string, number> = {};
  if (fig) {
    for (const p of fig.parts) {
      const m = p.mover;
      if (!m?.on || typeof e.state[`op_${p.name}`] === 'boolean' || e.pose?.[p.name]) continue;
      const ax = m.axis ?? (m.kind === 'slide' || m.kind === 'spin' ? 'z' : 'x');
      const v = (k: number): Vec3 => [ax === 'x' ? k : 0, ax === 'y' ? k : 0, ax === 'z' ? k : 0];
      if (m.kind === 'swing') j[p.name] = v(m.amount ?? 100);
      else if (m.kind === 'slide') t[p.name] = v(m.amount ?? 0.3);
      else if (m.kind === 'spin') j[p.name] = v(spin ?? (m.amount ?? 720) * time);
    }
  }
  for (const [name, p] of Object.entries(e.pose ?? {})) {
    const r = p.r ?? [0, 0, 0];
    const w = p.w;
    j[name] = w ? [r[0] + w[0] * time, r[1] + w[1] * time, r[2] + w[2] * time] : [...r];
    if (p.t) t[name] = [...p.t];
    if (p.s !== undefined) sc[name] = p.s;
  }
  for (const [k, v] of Object.entries(e.state)) {
    if (v !== true || !k.startsWith('off_')) continue;
    // a piece taken off is hidden with everything hanging off it
    if (fig) for (const p of subtree(fig, k.slice(4))) sc[p.name] = 0;
    else sc[k.slice(4)] = 0;
  }
  return { j, t, sc };
}

/** Merge part overrides into an animation pose (turns and shifts add, sizes multiply). */
export function applyOverrides(pose: { j: Record<string, Vec3>; t?: Record<string, Vec3>; sc?: Record<string, number> }, o: ReturnType<typeof partOverrides>): void {
  for (const [k, v] of Object.entries(o.j)) {
    const a = pose.j[k];
    pose.j[k] = a ? [a[0] + v[0], a[1] + v[1], a[2] + v[2]] : v;
  }
  if (Object.keys(o.t).length) {
    pose.t ??= {};
    for (const [k, v] of Object.entries(o.t)) {
      const a = pose.t[k];
      pose.t[k] = a ? [a[0] + v[0], a[1] + v[1], a[2] + v[2]] : v;
    }
  }
  if (Object.keys(o.sc).length) {
    pose.sc ??= {};
    for (const [k, v] of Object.entries(o.sc)) pose.sc[k] = (pose.sc[k] ?? 1) * v;
  }
}

/** The entity fields a figure's pose and anchors read. */
export type PosedEntity = Pick<Entity, 'yaw' | 'flip' | 'scale' | 'pose' | 'state'> & Partial<Pick<Entity, 'id' | 'parent' | 'anchor'>>;

/* ----- the engine's share of a pose (design §7.3) ----- */

/** The clip the engine plays on a body (`Transient.clip`): its name, when it started, its rate and how far through
 *  it is, in cycles (`phase += v·dt / stride` for a walk, §7.5). The locomotion code advances it. */
export interface ClipState {
  name: string;
  t0: number;
  rate: number;
  phase: number;
}
/** A pose a reach holds (`Transient.ik`): the joints and root it names replace the clip's, blended in by `w`, over
 *  the hold it took over from (`from`, while it blends in). */
export interface IkHold {
  pose: BodyPose;
  w: number;
  from?: { pose: BodyPose; w: number };
}
/** The transient fields poseOf reads. */
export interface PoseState {
  clip?: ClipState;
  ik?: IkHold;
  /** Swinging what its hand holds (engine/swing.ts): the way the swing points now from the shoulder (unit, the
   *  figure's own frame); a swung or aimed thing in the hand runs on along it (figure/hold.ts). */
  swing?: Vec3;
}
/** Where an entity lives: the others (what it sits on), their transient state and the figure each is simulated as. */
export interface PoseHost {
  get(id: string): Entity | undefined;
  readonly transient: { get(id: string): PoseState | undefined };
  figureOf(e: Entity): Figure | null;
}
const hosts = new WeakMap<object, PoseHost>();
/** Tie an entity to the world that holds it, so its pose sees its clip, its seat and its reach. The world does
 *  this for everything it adds; an entity nobody bound (a preview, the first-person body) poses from itself. */
export function bindPoseHost(e: object, host: PoseHost): void {
  hosts.set(e, host);
}

/** The world an entity was tied to (bindPoseHost), if any. */
export function poseHostOf(e: object): PoseHost | undefined {
  return hosts.get(e);
}

/** A clip's time in seconds for its phase. */
export function clipTime(fig: Figure, clip: ClipState): number {
  return clip.phase * clipDuration(fig, clip.name);
}

interface SeatMemo {
  parent: Entity;
  word: string;
  look: Entity['look'];
  anchor: string;
  ps: number;
  s: number;
  fig: Figure;
  pose: BodyPose | null;
}
const seatMemo = new WeakMap<object, SeatMemo>();
/** The seated pose of an entity the world has in a seat anchor, else null; memoised while the seat and sizes hold. */
export function seatedPoseOf(e: PosedEntity, fig: Figure): BodyPose | null {
  if (!e.parent || !e.anchor || e.anchor.charCodeAt(0) !== 64 /* @ */) return null;
  const host = hosts.get(e);
  const parent = host?.get(e.parent);
  if (!host || !parent) return null;
  const hit = seatMemo.get(e);
  if (hit && hit.parent === parent && hit.anchor === e.anchor && hit.word === parent.word && hit.look === parent.look && hit.ps === parent.scale && hit.s === e.scale && hit.fig === fig) return hit.pose;
  const pfig = host.figureOf(parent);
  const seat = pfig ? anchorByName(pfig, e.anchor.slice(1)) : undefined;
  const pose = pfig && seat && seat.type === 'seat' ? seatedPose(fig, { fig: pfig, seat, scale: parent.scale, sitterScale: e.scale }) : null;
  seatMemo.set(e, { parent, word: parent.word, look: parent.look, anchor: e.anchor, ps: parent.scale, s: e.scale, fig, pose });
  return pose;
}

/** The transient pose state of an entity the world holds. */
export function poseStateOf(e: PosedEntity): PoseState | undefined {
  const host = hosts.get(e);
  return host && e.id ? host.transient.get(e.id) : undefined;
}

type PoseLike = { j: Record<string, Vec3>; t?: Record<string, Vec3>; sc?: Record<string, number>; root?: Vec3; rootRot?: Vec3 };

/**
 * Add the engine's terms to a clip pose, in place: the seated pose (it replaces the leg joints it names and moves
 * the root), the part overrides (posed parts, movers, pieces taken off; `spin` as in partOverrides) and the pose a
 * reach holds (it replaces what it names, blended by its weight). The client draws its Animator's clip through this,
 * so the engine and every look agree on where a body's parts are.
 */
export function applyEngineTerms(pose: PoseLike, e: PosedEntity, fig: Figure, time: number, spin?: number): void {
  applyBodyTerms(pose, e, fig, time, spin);
  const ik = poseStateOf(e)?.ik;
  if (!ik) return;
  const w = Math.min(1, ik.w);
  // the hold it took over from lets go as this one comes in
  if (ik.from && ik.from.w > 0 && w < 1) blendInto(pose, ik.from.pose, Math.min(1, ik.from.w) * (1 - w));
  if (w > 0) blendInto(pose, ik.pose, w);
}

/** The engine's terms but a reach's: the seated pose and the part overrides (what a reach solves from). */
export function applyBodyTerms(pose: PoseLike, e: PosedEntity, fig: Figure, time: number, spin?: number): void {
  const seat = seatedPoseOf(e, fig);
  if (seat) {
    for (const k in seat.j) pose.j[k] = seat.j[k];
    if (seat.root) pose.root = add3(pose.root, seat.root);
    if (seat.rootRot) pose.rootRot = add3(pose.rootRot, seat.rootRot);
  }
  applyOverrides(pose, partOverrides(e, time, fig, spin));
}

const add3 = (a: Vec3 | undefined, b: Vec3): Vec3 => (a ? [a[0] + b[0], a[1] + b[1], a[2] + b[2]] : [b[0], b[1], b[2]]);
const lerp3 = (a: Vec3 | undefined, b: Vec3, w: number): Vec3 => {
  const x = a ?? ZERO;
  return [x[0] + (b[0] - x[0]) * w, x[1] + (b[1] - x[1]) * w, x[2] + (b[2] - x[2]) * w];
};
const ZERO: Vec3 = [0, 0, 0];

/** Blend a held pose over a pose, in place: what it names moves toward it by w. */
export function blendInto(pose: PoseLike, held: BodyPose, w: number): void {
  for (const k in held.j) pose.j[k] = lerp3(pose.j[k], held.j[k], w);
  if (held.t) {
    pose.t ??= {};
    for (const k in held.t) pose.t[k] = lerp3(pose.t[k], held.t[k], w);
  }
  if (held.root) pose.root = lerp3(pose.root, held.root, w);
  if (held.rootRot) pose.rootRot = lerp3(pose.rootRot, held.rootRot, w);
}

/** The pose the engine gives an entity. */
export interface EnginePose extends BodyPose {
  t: Record<string, Vec3>;
  sc?: Record<string, number>;
}

/**
 * The pose an entity's figure shows at clock `t`, as solve() takes it (design §7.3):
 * `samplePose(fig, clip.name, phase) + seatedPose(e) + partOverrides(e, t, fig) + IK`. Spinning parts stand still
 * (the engine's frames do not turn with the clock); blinking and talking are the client's.
 */
export function poseOf(e: PosedEntity, fig: Figure, t = 0): EnginePose {
  const clip = poseStateOf(e)?.clip;
  const pose: EnginePose = { j: {}, t: {} };
  if (clip) {
    const c = samplePose(fig, clip.name, clipTime(fig, clip));
    pose.j = { ...c.j };
    if (c.t) pose.t = { ...c.t };
    if (c.sc) pose.sc = { ...c.sc };
    pose.root = c.root;
    pose.rootRot = c.rootRot;
  }
  applyEngineTerms(pose, e, fig, t, 0);
  return pose;
}

/* ----- memoised frames ----- */

interface FrameMemo {
  fig: Figure;
  sig: unknown[];
  frames: Map<string, Frame>;
}
const frameMemo = new WeakMap<object, FrameMemo>();

/** Everything an entity's engine pose depends on, as a flat list of values (no allocation once warm). */
function signature(e: PosedEntity, fig: Figure, out: unknown[]): void {
  out.length = 0;
  const pose = e.pose;
  if (pose) {
    for (const name in pose) {
      const p = pose[name];
      out.push(name, p);
      if (p.r) out.push(p.r[0], p.r[1], p.r[2]);
      else out.push(undefined);
      if (p.t) out.push(p.t[0], p.t[1], p.t[2]);
      else out.push(undefined);
      out.push(p.s);
    }
  }
  out.push('|');
  const st = e.state;
  for (const k in st) {
    const c0 = k.charCodeAt(0);
    if (c0 === 111 /* o */ && (k.startsWith('off_') || k.startsWith('op_'))) out.push(k, st[k]);
  }
  out.push('|', seatedPoseOf(e, fig));
  const ps = poseStateOf(e);
  if (ps?.clip) out.push(ps.clip.name, ps.clip.phase);
  else out.push(undefined);
  if (ps?.ik) out.push(ps.ik.pose, ps.ik.w, ps.ik.from?.pose, ps.ik.from?.w);
  else out.push(undefined);
}

/** Whether an entity's pose still has the signature `sig` (signature() without building a new one). */
function unchanged(e: PosedEntity, fig: Figure, sig: unknown[]): boolean {
  let i = 0;
  const pose = e.pose;
  if (pose) {
    for (const name in pose) {
      const p = pose[name];
      if (sig[i++] !== name || sig[i++] !== p) return false;
      const r = p.r;
      if (r) {
        if (sig[i++] !== r[0] || sig[i++] !== r[1] || sig[i++] !== r[2]) return false;
      } else if (sig[i++] !== undefined) return false;
      const t = p.t;
      if (t) {
        if (sig[i++] !== t[0] || sig[i++] !== t[1] || sig[i++] !== t[2]) return false;
      } else if (sig[i++] !== undefined) return false;
      if (sig[i++] !== p.s) return false;
    }
  }
  if (sig[i++] !== '|') return false;
  const st = e.state;
  for (const k in st) {
    if (k.charCodeAt(0) === 111 /* o */ && (k.startsWith('off_') || k.startsWith('op_'))) {
      if (sig[i++] !== k || sig[i++] !== st[k]) return false;
    }
  }
  if (sig[i++] !== '|' || sig[i++] !== seatedPoseOf(e, fig)) return false;
  const ps = poseStateOf(e);
  const clip = ps?.clip;
  if (clip) {
    if (sig[i++] !== clip.name || sig[i++] !== clip.phase) return false;
  } else if (sig[i++] !== undefined) return false;
  const ik = ps?.ik;
  if (ik) {
    if (sig[i++] !== ik.pose || sig[i++] !== ik.w || sig[i++] !== ik.from?.pose || sig[i++] !== ik.from?.w) return false;
  } else if (sig[i++] !== undefined) return false;
  return i === sig.length;
}

/**
 * The figure's posed joint frames for an entity (poseOf at clock 0), memoised per entity until anything its pose
 * depends on changes: a part pose (they tween in place), a piece taken off or a mover operated, its seat, its clip's
 * phase, its reach. worldPos asks for them for every attached thing every frame.
 */
export function framesOf(e: PosedEntity, fig: Figure): Map<string, Frame> {
  const hit = frameMemo.get(e);
  if (hit && hit.fig === fig && unchanged(e, fig, hit.sig)) return hit.frames;
  const sig: unknown[] = hit?.sig ?? [];
  signature(e, fig, sig);
  const frames = solve(fig, poseOf(e, fig, 0));
  if (hit) {
    hit.fig = fig;
    hit.frames = frames;
  } else frameMemo.set(e, { fig, sig, frames });
  return frames;
}

/** A figure-space point (and direction) turned and scaled into the entity's world axes, relative to its feet. */
export function toWorldAxes(e: Pick<Entity, 'yaw' | 'flip' | 'scale'>, fig: Pick<Figure, 'view'>, p: Vec3, scaled = true): Vec3 {
  const a = restFacing(e, fig) * DEG;
  const k = scaled ? e.scale : 1;
  // turning about y by a: +z goes to (sin a, 0, cos a)
  return [(p[0] * Math.cos(a) + p[2] * Math.sin(a)) * k, p[1] * k, (-p[0] * Math.sin(a) + p[2] * Math.cos(a)) * k];
}

/**
 * Where an anchor is relative to the entity's feet point, in world axes (metres), and its normal there: the anchor
 * rides its host part as the entity is posed (re-hosted and merged geometry, design §1.2), the figure is scaled by
 * the entity and turned to its rest facing.
 */
export function anchorWorld(e: PosedEntity, fig: Figure, a: FigAnchor): { at: Vec3; n?: Vec3 } {
  const frames = framesOf(e, fig);
  // the figure-space point, once per pose
  let pts = posedMemo.get(frames);
  if (!pts) posedMemo.set(frames, (pts = new Map()));
  let p = pts.get(a);
  if (!p) pts.set(a, (p = anchorPosed(fig, a, frames)));
  return p.n ? { at: toWorldAxes(e, fig, p.at), n: toWorldAxes(e, fig, p.n, false) } : { at: toWorldAxes(e, fig, p.at) };
}
const posedMemo = new WeakMap<Map<string, Frame>, Map<FigAnchor, { at: Vec3; n?: Vec3 }>>();

/** The parts hanging off `part` (it included), in figure order. */
export function subtree(fig: Figure, part: string): FigPart[] {
  const keep = new Set([part]);
  for (const p of fig.parts) if (p.parent && keep.has(p.parent)) keep.add(p.name);
  return fig.parts.filter((p) => keep.has(p.name));
}

/**
 * A piece taken off a figure as a figure of its own (key `owner#part`), standing on its lowest point, and where
 * that new figure's origin was in the owner's figure space (so the piece appears exactly where it was).
 */
export function pieceFigure(fig: Figure, part: string): { fig: Figure; origin: Vec3 } | null {
  const parts = subtree(fig, part);
  if (!parts.length) return null;
  const frames = solve(fig);
  const root = frames.get(part)!;
  // re-root: the piece keeps its rest orientation; its joint sits over the new origin, its lowest point on y = 0
  const top: FigPart = { ...parts[0], parent: undefined, at: [0, 0, 0], rot: undefined };
  const R = root.R;
  // fold the joint's world rotation into the root part's rotation (degrees, XYZ) so it keeps its tilt
  top.rot = toEuler(R);
  const rest = parts.slice(1);
  const draft = measure({ key: `${fig.key}#${part}`, view: fig.view, rig: 'prop', group: 'things', parts: [top, ...rest], edge: fig.edge });
  // lowest point of the re-rooted piece
  const fr = solve(draft);
  let low = Infinity;
  for (const p of draft.parts) {
    const f = fr.get(p.name)!;
    for (const q of cornerPoints(p)) low = Math.min(low, f.T[1] + apply(f.R, q)[1]);
  }
  if (!Number.isFinite(low)) low = 0;
  top.at = [0, -low, 0];
  const out = measure({ key: `${fig.key}#${part}`, view: fig.view, rig: 'prop', group: 'things', parts: [top, ...rest], edge: fig.edge });
  return { fig: out, origin: [root.T[0], root.T[1] + low, root.T[2]] };
}

function cornerPoints(p: FigPart): Vec3[] {
  const e = p.size.map((v) => v / 2);
  const off = p.off ?? [0, 0, 0];
  const R = euler(p.srot);
  const out: Vec3[] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const c = apply(R, [sx * e[0], sy * e[1], sz * e[2]]);
    out.push([off[0] + c[0], off[1] + c[1], off[2] + c[2]]);
  }
  return out;
}


/** The part a name means: exact, then ignoring case and spaces/underscores, then the first part it starts. */
export function findPart(fig: Figure, name: string): FigPart | undefined {
  const norm = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, '');
  const w = norm(name);
  if (!w) return undefined; // "_" is no part at all (and must not match the root)
  return fig.parts.find((p) => p.name === name) ?? fig.parts.find((p) => norm(p.name) === w) ?? (w.length >= 2 ? fig.parts.find((p) => norm(p.name).startsWith(w)) : undefined);
}
