/**
 * The first-person arms recorder (universal rule 16: "first-person arms are always sane"). Plays the player's acts
 * in the Phase 1 demo on a fresh engine at the fixed step (every button on every demo thing, empty-handed and
 * carrying things; picking things up, carrying each holdable, looking up and down, sitting, riding, a walk of the
 * body's own) and, each frame, works out the first-person arms exactly as the client draws them
 * (engine/viewmodel.ts) on a phone held upright and on a laptop, and measures what a player would call crazy:
 *
 *  - stretch: an upper arm or forearm longer than it is (more than 3%);
 *  - snap: a hand jumping more than an eighth of the screen's height in one frame (30 fps: across the screen in
 *    under a quarter of a second), or a joint 0.15 m;
 *  - behind: an elbow or a hand at or behind the eye (the arm through or behind the camera);
 *  - sleeve: a shoulder in the view (the upper arm filling it);
 *  - inverted: an elbow above the line from the shoulder to the wrist (a chicken wing, an arm inside out);
 *  - far: a hand more than FAR metres ahead (an arm drawn over everything, reaching across the room);
 *  - big: a hand taller than BIG of the screen's height;
 *  - cover: the arms (and hands) covering more than COVER of the screen;
 *  - idle: a hand on the screen that neither does anything nor holds anything (once it has got where it goes);
 *  - unseen: an act whose busy hand never comes into the view;
 *  - loose: what the hands hold more than 0.08 m from the hand that holds it;
 *  - flipped: what the hands hold the wrong way up (a blade or a nozzle pointing down, a cup tipped more than 45°);
 *  - bulky: what the hands hold covering more than 45% of the screen (its box as drawn; held-audit.ts's limit).
 *
 * Used by tests/unit/first-person-arms.test.ts (the CI gate) and scripts/fp-arms-audit.ts (the report).
 */
import '../../src/shared/figure/catalog/index';
import type { Engine } from '../../src/shared/engine/index';
import { STEP_S } from '../../src/shared/engine/index';
import { PLAYER_BODY, bodySpecFor } from '../../src/shared/engine/body';
import { ArmsViewmodel, actingHands, carryFor, handTip, heldNow, joltOf, type Side } from '../../src/shared/engine/viewmodel';
import { armStance, stanceHold, type ArmStance, type ArmView } from '../../src/shared/figure/arm-stance';
import { anchorByName } from '../../src/shared/figure/anchors';
import { anchorWorld } from '../../src/shared/figure/pose';
import { apply } from '../../src/shared/figure/math';
import { yawM } from '../../src/shared/figure/hold';
import { restGeometry } from '../../src/shared/figure/kinds';
import { getFigure, registerFigure } from '../../src/shared/figure/items';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { planActions, runAction, type ActionSlot } from '../../src/shared/engine/player-actions';
import type { Figure } from '../../src/shared/figure/types';
import type { Entity, Vec3 } from '../../src/shared/types';
import { demoEngine, demoTargets, demoWorldOnce, standBefore } from './animated';
import { buttPoint } from '../../src/shared/program/mischief';
import { labThing } from '../../src/shared/engine/lab';

/** A screen the arms are drawn on: its field of view (vertical, degrees), shape, near plane and height in pixels. */
export interface Lens extends ArmView {
  name: string;
  px: number;
}
export const FP_LENSES: Lens[] = [
  { name: 'phone', fov: 80, aspect: 390 / 664, near: 0.05, px: 664 },
  { name: 'laptop', fov: 70, aspect: 1280 / 800, near: 0.05, px: 800 },
];

export const LIMITS = { stretch: 0.03, snap: 0.125, snapM: 0.15, far: 1.0, big: 0.4, cover: 0.3, loose: 0.08, held: 0.45 };

/** An arm in the camera's space (which looks down -z), and how long its bones are. */
export interface Arm3 {
  shoulder: Vec3;
  elbow: Vec3;
  wrist: Vec3;
  hand: Vec3;
  /** Rest lengths: shoulder to elbow, elbow to wrist (metres). */
  bones: [number, number];
  /** Thickness (radius, metres) of the upper arm, the forearm and the hand. */
  radii: [number, number, number];
  acting: boolean;
  holding: boolean;
  /** Whether the arm is where it is going (not on its way into or out of the view). */
  settled: boolean;
}
export interface ArmsFrame {
  L: Arm3 | null;
  R: Arm3 | null;
  /** How far what the hands hold is from the hand holding it (metres), when they hold something. */
  loose?: number;
  /** The way what the hands hold points (its business end, or its top for a thing held as it stands; camera space,
   *  unit), and whether it is held as it stands. */
  points?: { axis: Vec3; up: boolean };
  /** The corners of the boxes of the parts of what the hands hold, as drawn (camera space). */
  heldBoxes?: Vec3[][];
}

/** What draws the arms: a frame of them for the engine as it is now, on this screen. */
export interface ArmsModel {
  frame(e: Engine, lens: Lens, dt: number): ArmsFrame | null;
}

/** The person the player is (their avatar, and so their body): set by recordActs' `avatar`. */
let avatar = 'man';
export function avatarFigure(): Figure {
  return getFigure(avatar)!;
}

const stances = new Map<string, ArmStance>();
export function stanceFor(person: Figure, lens: ArmView): ArmStance {
  const k = `${person.key}|${lens.aspect}|${lens.fov}`;
  let s = stances.get(k);
  if (!s) stances.set(k, (s = armStance(person, lens)));
  return s;
}

/** The bone lengths and thicknesses of an arms figure's arm (figure units). */
function boneOf(fig: Figure, side: Side): { bones: [number, number]; radii: [number, number, number] } {
  const part = (n: string) => fig.parts.find((p) => p.name === `${n}${side}`)!;
  const arm = part('arm');
  const fore = part('fore');
  const hand = part('hand');
  const l = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
  const thick = (p: typeof arm) => Math.min(p.size[0], p.size[2]) / 2;
  return { bones: [l(fore.at), l(hand.at)], radii: [thick(arm), thick(fore), Math.max(...hand.size) / 2] };
}

/** The client's arms (engine/viewmodel.ts), as first-person.ts draws them. */
export function viewmodelArms(person = avatarFigure()): ArmsModel {
  const vms = new Map<string, ArmsViewmodel>();
  let step = -1;
  let acting: ReturnType<typeof actingHands> = {};
  let tip = 0;
  // what is done to the player themselves jolts their hands, as the client does (app.ts)
  const heard = new WeakSet<Engine>();
  return {
    frame(e, lens, dt) {
      if (!heard.has(e)) {
        heard.add(e);
        e.on((ev) => {
          for (const v of vms.values()) v.jolt(joltOf(ev));
        });
      }
      let vm = vms.get(lens.name);
      if (!vm) vms.set(lens.name, (vm = new ArmsViewmodel()));
      const stance = stanceFor(person, lens);
      // looked up by its key, as the client registers it (a thing held at its hand is placed by its anchors)
      registerFigure(stance.fig);
      // what the body's hands do, once a step for both screens
      if (step !== e.time) {
        step = e.time;
        const body = e.world.get(PLAYER_BODY);
        acting = body ? actingHands(body) : {};
        tip = body ? handTip(body) : 0;
      }
      const item = heldNow(e.world);
      const carry = item ? carryFor(person, person.heightM, item) : null;
      const both = !!carry?.both;
      const now = vm.step(stance, lens, acting, { R: !!item, L: !!item && both }, dt);
      const out: ArmsFrame = { L: null, R: null };
      for (const side of ['L', 'R'] as const) {
        const b = boneOf(stance.fig, side);
        const j = now.joints[side];
        out[side] = { ...j, bones: [b.bones[0] * stance.scale, b.bones[1] * stance.scale], radii: b.radii.map((r) => r * stance.scale) as [number, number, number], acting: now.hands[side].acting, holding: now.hands[side].holding, settled: now.hands[side].q.every((v, k) => Math.abs(v - now.hands[side].qGoal[k]) < 3) };
      }
      const ifig = item ? figureOfEntity(item) : null;
      if (item && ifig) {
        const arms: Entity = { ...item, id: 'player-arms', word: stance.fig.key, pose: now.pose, state: {}, scale: 1, yaw: 0, flip: false, parent: undefined, anchor: undefined };
        const k = (item.scale || 1) / stance.scale;
        const it: Entity = { ...item, id: 'player-held', parent: undefined, anchor: undefined, yaw: 0, flip: false, scale: k, tilt: 0, rot: undefined };
        const h = stanceHold(arms, stance.fig, it, ifig, both, stance.scale, tip);
        const hand = anchorByName(stance.fig, 'handR');
        const toCamera = (p: Vec3): Vec3 => [-p[0] * stance.scale + stance.at[0], p[1] * stance.scale + stance.at[1], -p[2] * stance.scale + stance.at[2]];
        const F = yawM(h.facing);
        const g = restGeometry(ifig);
        out.heldBoxes = [];
        for (const part of ifig.parts) {
          const box = g.world.get(part.name);
          if (!box || part.scale === 0) continue;
          const corners: Vec3[] = [];
          for (const x of [box.min[0], box.max[0]])
            for (const y of [box.min[1], box.max[1]])
              for (const z of [box.min[2], box.max[2]]) {
                const c = h.turn ? apply(h.turn.R, [x - h.turn.pivot[0], y - h.turn.pivot[1], z - h.turn.pivot[2]]) : apply(F, [x, y, z]);
                corners.push(toCamera([h.at[0] + c[0] * k, h.at[1] + c[1] * k, h.at[2] + c[2] * k]));
              }
          out.heldBoxes.push(corners);
        }
        if (h.held && hand) {
          const grip = anchorWorld(arms, stance.fig, hand).at;
          const toCam = (p: Vec3): Vec3 => [-p[0] * stance.scale + stance.at[0], p[1] * stance.scale + stance.at[1], -p[2] * stance.scale + stance.at[2]];
          const g = toCam(h.held.at);
          const a = toCam(grip);
          out.loose = Math.hypot(g[0] - a[0], g[1] - a[1], g[2] - a[2]);
          const ax = apply(h.held.R, h.held.spec.axis);
          // tipped on purpose (a pour) it is meant to point away from up
          if (tip < 1) out.points = { axis: [-ax[0], ax[1], -ax[2]], up: h.held.spec.style === 'up' };
        }
      }
      return out;
    },
  };
}

/** The share of the screen boxes (each its corners, camera space) cover together: the outlines their corners make
 *  on the screen (each box's hull), sampled on a grid; a box reaching behind the eye covers it all. */
export function boxesCover(boxes: Vec3[][], lens: Lens): number {
  const hulls: number[][][] = [];
  for (const corners of boxes) {
    const q = corners.map((c) => ndc(c, lens));
    if (q.some((x) => !x)) {
      if (corners.some((c) => -c[2] > lens.near)) return 1;
      continue;
    }
    const pts = q.map((x) => x!).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (list: number[][]) => {
      const h: number[][] = [];
      for (const p of list) {
        while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
        h.push(p);
      }
      return h.slice(0, -1);
    };
    hulls.push([...half(pts), ...half([...pts].reverse())]);
  }
  const inHull = (h: number[][], x: number, y: number) => h.length >= 3 && h.every((a, i) => {
    const b = h[(i + 1) % h.length];
    return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) >= 0;
  });
  const N = 40;
  let n = 0;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const x = -1 + (2 * i + 1) / N, y = -1 + (2 * j + 1) / N;
      if (hulls.some((h) => inHull(h, x, y))) n++;
    }
  return n / (N * N);
}

/** A point in the camera's space on the screen (normalised device coords), or null behind the near plane. */
export function ndc(p: Vec3, lens: Lens): [number, number] | null {
  if (-p[2] < lens.near) return null;
  const t = Math.tan((lens.fov * Math.PI) / 360);
  return [p[0] / -p[2] / (t * lens.aspect), p[1] / -p[2] / t];
}

const GX = 24;
const GY = 16;
/** The share of the screen the arms cover: a grid of points against their bones as capsules drawn on the screen
 *  (each end's thickness by its depth), cut off at the near plane. */
export function coverage(f: ArmsFrame, lens: Lens): number {
  const t = Math.tan((lens.fov * Math.PI) / 360);
  // screen space in half-heights: x across (aspect wide), y up
  const caps: Array<[number, number, number, number, number, number]> = [];
  for (const s of ['L', 'R'] as const) {
    const a = f[s];
    if (!a) continue;
    const segs: Array<[Vec3, Vec3, number]> = [[a.shoulder, a.elbow, a.radii[0]], [a.elbow, a.wrist, a.radii[1]], [a.wrist, a.hand, a.radii[2]]];
    for (let [p, q, r] of segs) {
      const n = lens.near;
      if (-p[2] < n && -q[2] < n) continue;
      const cut = (x: Vec3, y: Vec3): Vec3 => {
        const k = (-n - x[2]) / (y[2] - x[2]);
        return [x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, -n];
      };
      if (-p[2] < n) p = cut(p, q);
      if (-q[2] < n) q = cut(q, p);
      caps.push([p[0] / -p[2] / t, p[1] / -p[2] / t, r / -p[2] / t, q[0] / -q[2] / t, q[1] / -q[2] / t, r / -q[2] / t]);
    }
  }
  if (!caps.length) return 0;
  let hit = 0;
  for (let i = 0; i < GX; i++)
    for (let k = 0; k < GY; k++) {
      const x = (-1 + (2 * i + 1) / GX) * lens.aspect;
      const y = -1 + (2 * k + 1) / GY;
      for (const [ax, ay, ar, bx, by, br] of caps) {
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        const d = Math.hypot(x - ax - dx * u, y - ay - dy * u);
        if (d <= ar + (br - ar) * u) {
          hit++;
          break;
        }
      }
    }
  return hit / (GX * GY);
}

/** Counts of each crazy thing over the frames of an act, and the worst values. */
export interface Tally {
  frames: number;
  stretch: number;
  snap: number;
  behind: number;
  sleeve: number;
  inverted: number;
  far: number;
  big: number;
  cover: number;
  idle: number;
  loose: number;
  flipped: number;
  /** Whether the act had a busy hand, and whether one was ever seen. */
  busy: boolean;
  seen: boolean;
  bulky: number;
  worst: { snap: number; cover: number; big: number; stretch: number; far: number; held: number };
}
export const CRAZY = ['stretch', 'snap', 'behind', 'sleeve', 'inverted', 'far', 'big', 'cover', 'idle', 'loose', 'flipped', 'bulky'] as const;
export type Crazy = (typeof CRAZY)[number] | 'unseen';

export function emptyTally(): Tally {
  return { frames: 0, stretch: 0, snap: 0, behind: 0, sleeve: 0, inverted: 0, far: 0, big: 0, cover: 0, idle: 0, loose: 0, flipped: 0, bulky: 0, busy: false, seen: false, worst: { snap: 0, cover: 0, big: 0, stretch: 0, far: 0, held: 0 } };
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const inView = (q: [number, number] | null, m = 1) => !!q && Math.abs(q[0]) <= m && Math.abs(q[1]) <= m;

/** Add one frame (after `prev`, the frame before on the same screen) to a tally. */
export function tallyFrame(t: Tally, f: ArmsFrame, prev: ArmsFrame | null, lens: Lens): void {
  t.frames++;
  const tY = Math.tan((lens.fov * Math.PI) / 360);
  const flags = new Set<string>();
  for (const s of ['L', 'R'] as const) {
    const a = f[s];
    if (!a) continue;
    const up = dist(a.shoulder, a.elbow) / a.bones[0] - 1;
    const fore = dist(a.elbow, a.wrist) / a.bones[1] - 1;
    const st = Math.max(up, fore);
    t.worst.stretch = Math.max(t.worst.stretch, st);
    if (st > LIMITS.stretch) flags.add('stretch');
    const qh = ndc(a.hand, lens);
    // a hand is seen when some of it is on the screen
    const r = a.radii[2] / Math.max(lens.near, -a.hand[2]);
    const seen = !!qh && Math.abs(qh[0]) <= 1 + r / (tY * lens.aspect) && Math.abs(qh[1]) <= 1 + r / tY;
    if (a.acting) {
      t.busy = true;
      if (inView(qh, 0.95)) t.seen = true;
    }
    if (seen && !a.acting && !a.holding && a.settled) flags.add('idle');
    if (-a.elbow[2] < lens.near * 0.5 || -a.hand[2] < lens.near) flags.add('behind');
    if (inView(ndc(a.shoulder, lens))) flags.add('sleeve');
    // the elbow above the shoulder-wrist line
    const sw: Vec3 = [a.wrist[0] - a.shoulder[0], a.wrist[1] - a.shoulder[1], a.wrist[2] - a.shoulder[2]];
    const se: Vec3 = [a.elbow[0] - a.shoulder[0], a.elbow[1] - a.shoulder[1], a.elbow[2] - a.shoulder[2]];
    const ll = Math.max(1e-6, sw[0] * sw[0] + sw[1] * sw[1] + sw[2] * sw[2]);
    const k = (se[0] * sw[0] + se[1] * sw[1] + se[2] * sw[2]) / ll;
    const off = se[1] - sw[1] * k;
    if (off > 0.03) flags.add('inverted');
    if (-a.hand[2] > LIMITS.far) flags.add('far');
    t.worst.far = Math.max(t.worst.far, -a.hand[2]);
    if (seen) {
      const size = (a.radii[2] * 2) / Math.max(lens.near, -a.hand[2]) / (2 * tY);
      t.worst.big = Math.max(t.worst.big, size);
      if (size > LIMITS.big) flags.add('big');
    }
    const p = prev?.[s];
    if (p) {
      const q0 = ndc(p.hand, lens);
      const jump = q0 && qh ? Math.hypot(qh[0] - q0[0], (qh[1] - q0[1])) / 2 : 0;
      const shown = inView(q0, 1.1) || inView(qh, 1.1);
      const moved = Math.max(dist(a.hand, p.hand), dist(a.elbow, p.elbow));
      if (shown) t.worst.snap = Math.max(t.worst.snap, jump);
      if ((shown && jump > LIMITS.snap) || moved > LIMITS.snapM) flags.add('snap');
    }
  }
  const c = coverage(f, lens);
  t.worst.cover = Math.max(t.worst.cover, c);
  if (c > LIMITS.cover) flags.add('cover');
  if (f.loose !== undefined && f.loose > LIMITS.loose) flags.add('loose');
  if (f.points && f.points.axis[1] < (f.points.up ? Math.SQRT1_2 : -0.3)) flags.add('flipped');
  if (f.heldBoxes) {
    const h = boxesCover(f.heldBoxes, lens);
    t.worst.held = Math.max(t.worst.held, h);
    if (h > LIMITS.held) flags.add('bulky');
  }
  for (const k of flags) (t as unknown as Record<string, number>)[k]++;
}

/** Which crazy things a tally has (frame counts), 'unseen' when its busy hand was never in the view. */
export function crazies(t: Tally): Partial<Record<Crazy, number>> {
  const out: Partial<Record<Crazy, number>> = {};
  for (const k of CRAZY) if (t[k]) out[k] = t[k];
  if (t.busy && !t.seen) out.unseen = 1;
  return out;
}

/** One act played and measured on every screen. */
export interface ActRow {
  kind: string;
  what: string;
  held?: string;
  tallies: Record<string, Tally>;
}

/** Play `start` on the engine (after `settle` frames) and step it until nothing plays and a moment more (or for
 *  `frames` frames), measuring every frame with `model` on every lens; `each` runs before every step. */
export function record(e: Engine, model: ArmsModel, start: (e: Engine) => void, o: { frames?: number; limit?: number; each?: (e: Engine, i: number) => void; lenses?: Lens[] } = {}): Record<string, Tally> {
  const lenses = o.lenses ?? FP_LENSES;
  const tallies: Record<string, Tally> = {};
  const prev: Record<string, ArmsFrame | null> = {};
  for (const l of lenses) {
    tallies[l.name] = emptyTally();
    prev[l.name] = null;
  }
  const measure = () => {
    for (const l of lenses) {
      const f = model.frame(e, l, STEP_S);
      if (f) tallyFrame(tallies[l.name], f, prev[l.name], l);
      prev[l.name] = f;
    }
  };
  // the arms as they are before: their first frame is where they start, not a jump
  measure();
  for (const l of lenses) tallies[l.name] = emptyTally();
  start(e);
  const limit = Math.round((o.limit ?? 12) / STEP_S);
  let i = 0;
  if (o.frames !== undefined) {
    for (; i < o.frames; i++) {
      o.each?.(e, i);
      e.step();
      measure();
    }
  } else {
    while (e.busy && i < limit) {
      o.each?.(e, i++);
      e.step();
      measure();
    }
    for (let k = 0; k < 20; k++) {
      e.step();
      measure();
    }
  }
  return tallies;
}

const SLOTS: ActionSlot[] = ['interact', 'hold', 'use', 'extra', 'evil'];

/** The demo's things the player can pick up (the hold button offers it). */
export function holdables(): Array<{ id: string; word: string }> {
  return demoTargets().filter((t) => {
    const e = demoEngine();
    standBefore(e, t.id);
    return planActions(e, t.id).hold?.run?.kind === 'hold';
  });
}

/** A fresh demo engine with the player before `target` (from behind, for a behind), carrying `held`. */
export function prepped(target: string | undefined, held?: string, behind = false): Engine {
  const e = demoEngine();
  e.bodySpec = bodySpecFor(avatar, avatarFigure().heightM);
  if (target) standBefore(e, target, behind);
  if (held) {
    e.hold(held);
    for (let i = 0; i < 15; i++) e.step();
  }
  return e;
}

/**
 * Every act the recorder plays: idling (looking ahead, up and down), carrying each holdable, a walk of the body's
 * own and its sitting and riding, and every button on every demo thing, empty-handed and carrying each of `probes`
 * (`targets` to narrow it).
 */
export function recordActs(model: () => ArmsModel, o: { probes?: string[]; empty?: boolean; targets?: Array<{ id: string; word: string }>; carry?: boolean; basics?: boolean; slots?: ActionSlot[]; avatar?: string } = {}): ActRow[] {
  const was = avatar;
  avatar = o.avatar ?? avatar;
  try {
    return playActs(model, o);
  } finally {
    avatar = was;
  }
}

function playActs(model: () => ArmsModel, o: Parameters<typeof recordActs>[1] & object): ActRow[] {
  const rows: ActRow[] = [];
  const base = demoWorldOnce();
  const idOf = (word: string) => base.entities.find((x) => x.word === word && !x.parent)?.id ?? base.entities.find((x) => x.word === word)?.id;
  const woman = idOf('woman')!;
  if (o.basics !== false) {
    for (const [what, pitch] of [['idle', 0], ['look up', 0.7], ['look down', -0.9]] as const)
      rows.push({ kind: 'idle', what, tallies: record(prepped(woman), model(), (e) => (e.world.player.pitch = pitch), { frames: 45 }) });
    // looking round: the player turns all the while
    rows.push({ kind: 'idle', what: 'turning', tallies: record(prepped(woman), model(), () => {}, { frames: 60, each: (e) => (e.world.player.yaw += 0.08) }) });
    // a walk of the body's own, and back
    const walk = (held?: string) =>
      record(prepped(woman, held && idOf(held)), model(), (e) => {
        const s = e.open(undefined, 'i walk to the tree', { actor: 'player', verb: 'command' });
        e.append(s, { op: 'move', id: 'player', to: { rel: 'near', of: idOf('tree')! }, style: 'walk' });
        e.seal(s);
      }, { limit: 6 });
    rows.push({ kind: 'body', what: 'walk to the tree', tallies: walk() });
    rows.push({ kind: 'body', what: 'walk to the tree', held: 'sword', tallies: walk('sword') });
    // seated: picking a thing up while the body sits, and swinging it there
    const chair = idOf('chair')!;
    rows.push({
      kind: 'body',
      what: 'sit, pick up the sword, swing it',
      tallies: record(prepped(chair), model(), (e) => {
        planAndRun(e, chair, 'use');
        for (let i = 0; i < 60; i++) e.step();
        e.hold(idOf('sword')!);
        for (let i = 0; i < 20; i++) e.step();
        planAndRun(e, undefined, 'use');
      }),
    });
    // fire, water and appliances: a lit candle held to the newspaper, the watering can filled at the well, poured on
    // someone and out, tipped when empty, and a fork pushed into the toaster (the zap jolts the player)
    for (const row of newActs(idOf)) rows.push({ kind: 'body', ...row, tallies: record(prepped(row.target, row.holdId), model(), (e) => row.start(e), row.frames ? { frames: row.frames } : {}) });
    // turning while an act plays: the player looks round as their hand does it
    rows.push({ kind: 'body', what: 'wave at woman, turning', tallies: record(prepped(woman), model(), (e) => planAndRun(e, woman, 'interact'), { each: (e) => (e.world.player.yaw += 0.05) }) });
  }
  if (o.carry !== false)
    for (const h of holdables()) {
      rows.push({ kind: 'carry', what: `pick up ${h.word}`, tallies: record(prepped(h.id), model(), (e) => planAndRun(e, h.id, 'hold')) });
      rows.push({ kind: 'carry', what: 'carry, looking down and turning', held: h.word, tallies: record(prepped(woman, h.id), model(), (e) => (e.world.player.pitch = -0.6), { frames: 30, each: (e) => (e.world.player.yaw += 0.05) }) });
    }
  for (const held of [...(o.empty === false ? [] : [undefined]), ...(o.probes ?? [])]) {
    const hid = held ? idOf(held) : undefined;
    if (held && !hid) continue;
    // looking at nothing: what the hands hold has buttons of its own (swing it round, throw it)
    if (o.basics !== false) {
      const plan = planActions(prepped(woman, hid), undefined);
      for (const slot of o.slots ?? SLOTS) {
        const a = plan[slot];
        if (!a?.run || a.disabled) continue;
        rows.push({ kind: 'button', what: `nothing / ${slot}: ${a.label}`, ...(held ? { held } : {}), tallies: record(prepped(woman, hid), model(), (e) => planAndRun(e, undefined, slot)) });
      }
    }
    for (const t of o.targets ?? demoTargets()) {
      if (t.id === hid) continue;
      const plan = planActions(prepped(t.id, hid), t.id);
      for (const slot of o.slots ?? SLOTS) {
        const a = plan[slot];
        if (!a?.run || a.disabled) continue;
        rows.push({ kind: 'button', what: `${t.word} / ${slot}: ${a.label}`, ...(held ? { held } : {}), tallies: record(prepped(t.id, hid), model(), (e) => planAndRun(e, t.id, slot)) });
      }
      // someone's behind, looked at from behind them
      if (!(o.slots ?? SLOTS).includes('evil')) continue;
      const e0 = prepped(t.id, hid, true);
      const butt = buttPoint(e0, e0.world.get(t.id)!);
      if (!butt) continue;
      const a = planActions(e0, t.id, butt).evil;
      if (!a?.run || a.disabled || a.label === plan.evil?.label) continue;
      rows.push({ kind: 'button', what: `${t.word} / evil (behind): ${a.label}`, ...(held ? { held } : {}), tallies: record(prepped(t.id, hid, true), model(), (e) => planAndRun(e, t.id, 'evil', buttPoint(e, e.world.get(t.id)!) ?? undefined)) });
    }
  }
  return rows;
}

/** Acts with things that do something by what they are (fire, water, a live slot), each started on a fresh engine
 *  before `target` carrying `holdId`. */
function newActs(idOf: (word: string) => string | undefined): Array<{ what: string; held?: string; holdId?: string; target?: string; frames?: number; start: (e: Engine) => void }> {
  const out: ReturnType<typeof newActs> = [];
  const candle = idOf('candle'), paper = idOf('newspaper'), can = idOf('watering can'), well = idOf('well'), woman = idOf('woman'), toaster = idOf('toaster');
  if (candle && paper)
    out.push({
      what: 'light the newspaper',
      held: 'candle',
      holdId: candle,
      target: paper,
      start: (e) => {
        // Light is offered within arm's reach: step up to it until it is
        const p = e.world.worldPos(e.world.get(paper)!);
        for (let i = 0; i < 10; i++) {
          const plan = planActions(e, paper);
          const slot = SLOTS.find((k) => plan[k]?.label?.startsWith('Light ') && !plan[k]?.disabled);
          if (slot) return planAndRun(e, paper, slot);
          const q = e.world.player.pos;
          e.world.player.pos = [q[0] + (p[0] - q[0]) * 0.15, q[1], q[2] + (p[2] - q[2]) * 0.15];
        }
        throw new Error('no Light button by the newspaper');
      },
    });
  if (can && well) out.push({ what: 'fill the watering can at the well', held: 'watering can', holdId: can, target: well, start: (e) => planAndRun(e, well, 'use') });
  if (can && woman) {
    const full = (e: Engine) => (e.world.get(can)!.state.fill = 1);
    // (on a thing: someone looked at is given a drink from it, and sloshing it over them is the evil button's)
    const chair = idOf('chair');
    if (chair) out.push({ what: 'pour water on the chair', held: 'watering can', holdId: can, target: chair, start: (e) => (full(e), pressLabel(e, chair, 'Pour water on')) });
    for (const slot of SLOTS) {
      out.push({ what: `full, nothing / ${slot}`, held: 'watering can', holdId: can, target: woman, start: (e) => (full(e), planAndRun(e, undefined, slot)) });
      out.push({ what: `empty, nothing / ${slot}`, held: 'watering can', holdId: can, target: woman, start: (e) => planAndRun(e, undefined, slot) });
    }
  }
  if (toaster) {
    out.push({
      what: 'push a fork into the toaster (zapped)',
      held: 'fork',
      target: toaster,
      frames: 150,
      start: (e) => {
        const t = e.world.get(toaster)!;
        const p = e.world.worldPos(t);
        const fork = labThing('fork_rec', 'fork', [p[0] + 0.3, 0, p[2] + 0.3]);
        e.world.add(fork);
        e.hold(fork.id);
        for (let i = 0; i < 10; i++) e.step();
        planAndRun(e, toaster, 'use');
      },
    });
  }
  return out;
}

/** Press the button whose label starts with `label` (throws when there is none: the act is not offered). */
function pressLabel(e: Engine, target: string | undefined, label: string): void {
  const a = Object.values(planActions(e, target)).find((b) => b?.label.startsWith(label) && b.run && !b.disabled);
  if (!a?.run) throw new Error(`no "${label}" button`);
  runAction(e, a.run);
}

function planAndRun(e: Engine, target: string | undefined, slot: ActionSlot, at?: Vec3): void {
  const a = planActions(e, target, at)[slot];
  if (a?.run && !a.disabled) runAction(e, a.run);
}

/** Every crazy thing over the rows: how many acts have it, and in how many frames. */
export function summary(rows: ActRow[]): Record<string, { acts: number; frames: number; examples: string[] }> {
  const out: Record<string, { acts: number; frames: number; examples: string[] }> = {};
  for (const r of rows)
    for (const [lens, t] of Object.entries(r.tallies))
      for (const [k, n] of Object.entries(crazies(t))) {
        const key = `${k} (${lens})`;
        const s = (out[key] ??= { acts: 0, frames: 0, examples: [] });
        s.acts++;
        s.frames += n!;
        if (s.examples.length < 6) s.examples.push(`${r.what}${r.held ? ` [carrying ${r.held}]` : ''}`);
      }
  return out;
}

/** The worst values over the rows on each screen. */
export function worst(rows: ActRow[]): Record<string, Tally['worst']> {
  const out: Record<string, Tally['worst']> = {};
  for (const r of rows)
    for (const [lens, t] of Object.entries(r.tallies)) {
      const w = (out[lens] ??= { snap: 0, cover: 0, big: 0, stretch: 0, far: 0, held: 0 });
      for (const k of Object.keys(w) as Array<keyof Tally['worst']>) w[k] = Math.max(w[k], t.worst[k]);
    }
  return out;
}

/** The rows as a markdown report: each crazy thing with counts and examples, the worst values, then every act that
 *  has any. */
export function reportMd(title: string, rows: ActRow[]): string {
  const s = summary(rows);
  const w = worst(rows);
  const frames = rows.reduce((n, r) => n + Object.values(r.tallies).reduce((m, t) => m + t.frames, 0), 0);
  const out = [`# ${title}`, '', `${rows.length} acts, ${frames} frames measured (phone and laptop together).`, '', '| crazy thing (screen) | acts | frames | e.g. |', '|---|---|---|---|'];
  for (const [k, v] of Object.entries(s).sort((a, b) => b[1].acts - a[1].acts)) out.push(`| ${k} | ${v.acts} | ${v.frames} | ${v.examples.slice(0, 3).join('; ').replace(/\|/g, '/')} |`);
  out.push('', '| screen | worst jump (share of screen height a frame) | most covered | biggest hand (share of height) | most stretch | furthest hand (m) | most covered by what is held |', '|---|---|---|---|---|---|---|');
  for (const [lens, x] of Object.entries(w)) out.push(`| ${lens} | ${x.snap.toFixed(3)} | ${x.cover.toFixed(2)} | ${x.big.toFixed(2)} | ${x.stretch.toFixed(3)} | ${x.far.toFixed(2)} | ${x.held.toFixed(2)} |`);
  out.push('', '## Acts with anything crazy', '', '| act | carrying | phone | laptop |', '|---|---|---|---|');
  const fmt = (t?: Tally) => (t ? Object.entries(crazies(t)).map(([k, n]) => `${k} ${n}`).join(', ') : '');
  for (const r of rows) {
    const p = fmt(r.tallies.phone);
    const l = fmt(r.tallies.laptop);
    if (p || l) out.push(`| ${r.kind}: ${r.what.replace(/\|/g, '/')} | ${r.held ?? ''} | ${p} | ${l} |`);
  }
  return out.join('\n') + '\n';
}
