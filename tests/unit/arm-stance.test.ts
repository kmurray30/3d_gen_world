/**
 * First-person arms, checked as first-person.ts draws them: the arms figure with no animation clip, posed by the
 * stance and its own movers (a laptop's lid open, a spinning part at each point of its sweep), scaled and placed
 * in the camera's space, and swayed to each corner of the walk's sway.
 *
 * - The arms figure is the person's two arms and what hangs off them, nothing else: each arm hung from where its
 *   shoulder is on the person stood straight, hanging as the kit hangs an arm with its elbow straight, and all
 *   below as it is on that arm. Sculpted for the cel look, no point of its skin is bound to both arms (two hands made
 *   together would melt into one skin, stretched across the view once the stance holds them apart).
 * - On a laptop, a phone held upright and a phone held sideways, every person's hands (where not moved aside for
 *   something in the way) sit low on their own side of the view, the forearms coming in from below.
 * - The everyday people's hands land in the same spot, drawn the same size, whatever pose or posture their figure
 *   was made in: stooped or turned, stood on something or seated.
 * - Every person's arms reach that spot with the elbow bent, however broad or short-armed they are.
 * - For every person, on screens from a phone held upright to a 32:9 monitor, nothing of the arms or what they hold
 *   reaches the middle of the view, and what they hold covers no more than an eighth of it, unless nothing the
 *   stance tries keeps it to that (few are so).
 *
 * The middle is checked exactly, each drawn solid's 3D convex hull cut by the near plane and its outline on the
 * screen tested against the middle's rectangle, and the coverage by casting rays from the eye at the same hulls:
 * neither uses the stance's own screen-space outlines. Spinning parts are checked at turns the stance does not
 * sample, and made-up figures give the checks something to find: the man holding a thin rod up into the middle, the
 * man holding a blade whose sweep reaches it only between the stance's samples, and Hector with a shield too big to
 * keep off an eighth of the view.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import '../../src/shared/figure/catalog/index';
import { figureFor, figureKeys, getFigure } from '../../src/shared/figure/items';
import { person } from '../../src/shared/figure/kit';
import { add, apply, shapePoints, solve, transpose, type Frame } from '../../src/shared/figure/math';
import { sculpt } from '../../src/shared/figure/sculpt';
import { applyOverrides, partOverrides, toEuler } from '../../src/shared/figure/pose';
import type { Pose } from '../../src/shared/figure/anim';
import { ARM_SWAY, armStance, armsFigure, hasArms, type ArmStance, type ArmView } from '../../src/client/render/figure/arm-stance';
import type { FigPart, Figure, Vec3 } from '../../src/shared/figure/types';

const LAPTOP: ArmView = { aspect: 16 / 9, fov: 70, near: 0.05 };
const PHONE: ArmView = { aspect: 390 / 844, fov: 80, near: 0.05 };
const SIDEWAYS: ArmView = { aspect: 844 / 390, fov: 70, near: 0.05 };
const ULTRAWIDE: ArmView = { aspect: 21 / 9, fov: 70, near: 0.05 };
const SUPERWIDE: ArmView = { aspect: 32 / 9, fov: 70, near: 0.05 };
const VIEWS = { laptop: LAPTOP, phone: PHONE, 'phone held sideways': SIDEWAYS };
/** And monitors wider still, whose corners are far round from the middle of the view. */
const SCREENS = { ...VIEWS, '21:9 monitor': ULTRAWIDE, '32:9 monitor': SUPERWIDE };
const EVERYDAY = ['you', 'boy', 'girl', 'man', 'woman'];
const SIDES = ['L', 'R'] as const;
/** A spinning part is checked every 5 degrees round, never at a turn the stance itself checks (every 45). */
const SPIN_TURNS = Array.from({ length: 72 }, (_, k) => 2.5 + 5 * k);
/** Hull points are nudged this far (metres as drawn, far less than a pixel), so a flat board still has a hull. */
const NUDGE = 0.00001;

function people(): Figure[] {
  return figureKeys()
    .map((k) => getFigure(k))
    .filter((f): f is Figure => !!f && hasArms(f));
}

/** A turn for the test worker now and then: kept from one for a minute (the checks here take that long on a busy
 *  machine), it cannot read the runner's answer to its last progress report, times out and fails the run. */
const breathe = () => new Promise((r) => setImmediate(r));

/** Each figure's stance on each view, worked out once for all the checks. */
const stances = new Map<ArmView, WeakMap<Figure, ArmStance>>();
function stanceOf(fig: Figure, view: ArmView): ArmStance {
  const byFig = stances.get(view) ?? new WeakMap<Figure, ArmStance>();
  stances.set(view, byFig);
  let stance = byFig.get(fig);
  if (!stance) byFig.set(fig, (stance = armStance(fig, view)));
  return stance;
}

/** Every part's frame as drawn: no clip, then the stance and the figure's own movers (spinning parts `spin` degrees
 *  round), and which parts are drawn at all (none sized to nothing, nor hanging off one). */
function drawnFrames(stance: ArmStance, spin?: number) {
  const pose: Pose = { j: {}, root: [0, 0, 0], rootRot: [0, 0, 0] };
  applyOverrides(pose, partOverrides({ pose: stance.pose, state: {} }, 0, stance.fig, spin));
  const frames = solve(stance.fig, { j: pose.j, t: pose.t });
  const byName = new Map(stance.fig.parts.map((p) => [p.name, p]));
  const shown = (p: FigPart | undefined): boolean => !p || ((pose.sc?.[p.name] ?? p.scale ?? 1) > 0.001 && shown(p.parent ? byName.get(p.parent) : undefined));
  return { frames, shown: (p: FigPart) => shown(p) };
}

/** A point of a part (in its own frame) in the camera's space (looking down -z), as drawn. */
function toCamera(stance: ArmStance, f: Frame, q: Vec3, shift: Vec3 = [0, 0, 0]): Vec3 {
  const p = add(f.T, apply(f.R, q));
  return [-p[0] * stance.scale + stance.at[0] + shift[0], p[1] * stance.scale + stance.at[1] + shift[1], -p[2] * stance.scale + stance.at[2]];
}

/** A camera-space point on the screen: -1 to 1 across and up, and how far out. */
function screen(c: Vec3, view: ArmView) {
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  return { x: c[0] / -c[2] / (tanY * view.aspect), y: c[1] / -c[2] / tanY, depth: -c[2] };
}

/** The hand's middle and the elbow, on the screen. */
function handAndElbow(stance: ArmStance, side: 'L' | 'R', view: ArmView) {
  const { frames } = drawnFrames(stance);
  const hand = stance.fig.parts.find((p) => p.name === `hand${side}`)!;
  return {
    hand: screen(toCamera(stance, frames.get(hand.name)!, hand.off ?? [0, 0, 0]), view),
    elbow: screen(toCamera(stance, frames.get(`fore${side}`)!, [0, 0, 0]), view),
    camera: toCamera(stance, frames.get(hand.name)!, hand.off ?? [0, 0, 0]),
  };
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How far an elbow is bent as drawn (degrees): the turn from the upper arm (shoulder to elbow) to the forearm
 *  (elbow to wrist). */
function elbowBend(stance: ArmStance, side: 'L' | 'R'): number {
  const { frames } = drawnFrames(stance);
  const [s, e, w] = [`arm${side}`, `fore${side}`, `hand${side}`].map((n) => frames.get(n)!.T);
  const u = [e[0] - s[0], e[1] - s[1], e[2] - s[2]];
  const v = [w[0] - e[0], w[1] - e[1], w[2] - e[2]];
  return (Math.acos(Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / Math.hypot(...u) / Math.hypot(...v))) * 180) / Math.PI;
}

/** A part's solid as a convex hull in its own frame: its faces (each plane's outward normal and a point on it), its
 *  corners, and its edges as pairs of corners. Each point is also nudged `nudge` along each axis. */
interface Hull {
  faces: Array<{ n: Vec3; m: Vec3 }>;
  corners: Vec3[];
  edges: Array<[number, number]>;
}
const hullCache = new WeakMap<FigPart, Map<number, Hull>>();
function hullOf(p: FigPart, nudge: number): Hull {
  const byNudge = hullCache.get(p) ?? new Map<number, Hull>();
  hullCache.set(p, byNudge);
  let found = byNudge.get(nudge);
  if (found) return found;
  const pts = shapePoints(p).flatMap((q) => [[0, 0, 0], [nudge, 0, 0], [0, nudge, 0], [0, 0, nudge]].map((d) => new THREE.Vector3(q[0] + d[0], q[1] + d[1], q[2] + d[2])));
  const hull = new ConvexHull().setFromPoints(pts);
  const index = new Map<object, number>();
  const corners: Vec3[] = [];
  const corner = (v: { point: THREE.Vector3 }): number => {
    let i = index.get(v);
    if (i === undefined) {
      index.set(v, (i = corners.length));
      corners.push([v.point.x, v.point.y, v.point.z]);
    }
    return i;
  };
  // each face's edges in turn round it: an edge between two faces is met once from each, and kept once
  const edges: Array<[number, number]> = [];
  for (const f of hull.faces) {
    let e = f.edge;
    do {
      const [a, b] = [corner(e.tail()), corner(e.head())];
      if (a < b) edges.push([a, b]);
      e = e.next;
    } while (e !== f.edge);
  }
  found = { faces: hull.faces.map((f) => ({ n: [f.normal.x, f.normal.y, f.normal.z] as Vec3, m: [f.midpoint.x, f.midpoint.y, f.midpoint.z] as Vec3 })), corners, edges };
  byNudge.set(nudge, found);
  return found;
}

/** A drawn solid in the camera's space: its planes (n . p <= c inside) and a ball round it. */
interface Solid {
  planes: Array<{ n: Vec3; c: number }>;
  centre: Vec3;
  radius: number;
}
function solidOf(stance: ArmStance, p: FigPart, f: Frame, shift: Vec3): Solid {
  const planes = hullOf(p, NUDGE / stance.scale).faces.map(({ n, m }) => {
    const r = apply(f.R, n);
    // the figure is turned half round in the camera's space (x and z flipped), which keeps normals unit length
    const nc: Vec3 = [-r[0], r[1], -r[2]];
    const mc = toCamera(stance, f, m, shift);
    return { n: nc, c: nc[0] * mc[0] + nc[1] * mc[1] + nc[2] * mc[2] };
  });
  const pts = shapePoints(p).map((q) => toCamera(stance, f, q, shift));
  const centre: Vec3 = [0, 1, 2].map((i) => pts.reduce((a, q) => a + q[i], 0) / pts.length) as Vec3;
  const radius = Math.max(...pts.map((q) => Math.hypot(q[0] - centre[0], q[1] - centre[1], q[2] - centre[2]))) + 0.01;
  return { planes, centre, radius };
}

/** Whether the ray from the eye through the screen point (x, y) meets a solid in front of the near plane. */
function hits(s: Solid, x: number, y: number, view: ArmView): boolean {
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  const d: Vec3 = [x * tanY * view.aspect, y * tanY, -1];
  // the ball first: how near the ray's line passes its middle
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const t0 = (s.centre[0] * d[0] + s.centre[1] * d[1] + s.centre[2] * d[2]) / dd;
  const off = Math.hypot(s.centre[0] - d[0] * t0, s.centre[1] - d[1] * t0, s.centre[2] - d[2] * t0);
  if (off > s.radius) return false;
  // then the planes: points t d (t >= near, -z = t) inside every one
  let lo = view.near;
  let hi = Infinity;
  for (const { n, c } of s.planes) {
    const nd = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
    if (Math.abs(nd) < 1e-12) {
      if (c < 0) return false;
      continue;
    }
    if (nd > 0) hi = Math.min(hi, c / nd);
    else lo = Math.max(lo, c / nd);
    if (lo > hi) return false;
  }
  return true;
}

type P2 = [number, number];

/** The convex hull of points on the screen, anticlockwise. */
function outline(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const chain = (list: P2[]): P2[] => {
    const out: P2[] = [];
    for (const q of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return p.length < 3 ? p : chain(p).concat(chain([...p].reverse()));
}

/** Whether a convex outline (anticlockwise) shares any point with the open rectangle |x| < w, |y| < h: a corner of
 *  the outline inside the rectangle, a corner of the rectangle inside the outline, or an edge of each crossing. */
function overlaps(o: P2[], w: number, h: number): boolean {
  const side = (a: P2, b: P2, c: P2) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const rect: P2[] = [[-w, -h], [w, -h], [w, h], [-w, h]];
  const next = (list: P2[], i: number) => list[(i + 1) % list.length];
  if (o.some((q) => Math.abs(q[0]) < w && Math.abs(q[1]) < h)) return true;
  if (o.length >= 3 && rect.some((r) => o.every((a, i) => side(a, next(o, i), r) > 0))) return true;
  for (let i = 0; i < o.length; i++)
    for (let k = 0; k < 4; k++) {
      const [a, b, c, d] = [o[i], next(o, i), rect[k], next(rect, k)];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  return false;
}

/** Whether a drawn solid, swayed by `shift`, is seen anywhere in the open rectangle |x| < w, |y| < h of the screen:
 *  what is seen of it is outlined by its hull's corners in front of the near plane and where its edges cross it. */
function inMiddle(stance: ArmStance, p: FigPart, f: Frame, shift: Vec3, view: ArmView, w: number, h: number): boolean {
  const { corners, edges } = hullOf(p, NUDGE / stance.scale);
  const c = corners.map((q) => toCamera(stance, f, q, shift));
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  const tanX = tanY * view.aspect;
  const front = (q: Vec3) => -q[2] >= view.near;
  const seen = c.filter(front);
  for (const [i, k] of edges)
    if (front(c[i]) !== front(c[k])) {
      const t = (-view.near - c[i][2]) / (c[k][2] - c[i][2]);
      seen.push([c[i][0] + (c[k][0] - c[i][0]) * t, c[i][1] + (c[k][1] - c[i][1]) * t, -view.near]);
    }
  return seen.length > 0 && overlaps(outline(seen.map((q): P2 => [q[0] / -q[2] / tanX, q[1] / -q[2] / tanY])), w, h);
}

/** A person with their arms bare (nothing held, worn or strapped on them) and their hands a third the size. */
function bareArms(fig: Figure): Figure {
  const own = new Set(['armL', 'armR', 'foreL', 'foreR', 'handL', 'handR']);
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const onArm = (p: FigPart): boolean => !!p.parent && (own.has(p.parent) || onArm(byName.get(p.parent)!));
  const parts = fig.parts.filter((p) => own.has(p.name) || !onArm(p));
  return { ...fig, key: `${fig.key} bare-armed`, parts: parts.map((p) => (p.name === 'handL' || p.name === 'handR' ? { ...p, size: [p.size[0] * 0.3, p.size[1] * 0.3, p.size[2] * 0.3] as Vec3 } : p)) };
}

/**
 * Made-up figures for the checks to find something in: the man holding a thin rod up into the middle of a laptop's
 * view, the man holding a blade that spins across the view by the middle's corner, and Hector with his round
 * shield made bigger (1.05 m across) than anything can keep off an eighth of the view.
 */
function madeUp(): Figure[] {
  const man = figureFor('man')!;
  const ready = stanceOf(man, LAPTOP);
  const hand = drawnFrames(ready).frames.get('handR')!;
  const back = transpose(hand.R);
  const tanY = Math.tan((LAPTOP.fov * Math.PI) / 360);
  const tanX = tanY * LAPTOP.aspect;
  // a part in his right hand, square to the view, its joint at `c` in the camera's space with him in his laptop
  // stance (sizes and offset in metres as drawn)
  const inHand = (name: string, c: Vec3, part: Pick<FigPart, 'shape' | 'size'> & Partial<FigPart>): FigPart => {
    const k = 1 / ready.scale;
    const d: Vec3 = [-(c[0] - ready.at[0]) * k - hand.T[0], (c[1] - ready.at[1]) * k - hand.T[1], -(c[2] - ready.at[2]) * k - hand.T[2]];
    const off: Vec3 | undefined = part.off && [part.off[0] * k, part.off[1] * k, part.off[2] * k];
    return { color: '#ff00ff', ...part, name, parent: 'handR', at: apply(back, d), rot: toEuler(back), size: [part.size[0] * k, part.size[1] * k, part.size[2] * k], off };
  };
  // where (x, y) on the screen is, 0.45 m out
  const out = 0.45;
  const at = (x: number, y: number): Vec3 => [x * tanX * out, y * tanY * out, -out];
  // the rod: 8 mm thick, up from below into the middle (from y -0.55 to -0.15); swayed left, it is between the
  // rays of a 9 by 9 grid over the middle
  const rod = inHand('rod', at(0.1715 + ARM_SWAY.step / (tanX * out), -0.35), { shape: 'cyl', size: [0.008, 0.4 * tanY * out, 0.008] });
  // the blade: 0.1 m long on a hub 0.108 m beyond the middle's lower right corner, toward 22.5 degrees below the
  // right (half-way between two of the turns the stance checks a spinning part at), so its tip reaches the middle
  // only between those turns
  const corner = at(0.2, -0.25);
  const hub: Vec3 = [corner[0] + 0.108 * Math.cos(Math.PI / 8), corner[1] - 0.108 * Math.sin(Math.PI / 8), -out];
  const blade = inHand('blade', hub, { shape: 'box', size: [0.1, 0.004, 0.004], off: [0.05, 0, 0], mover: { kind: 'spin', on: true } });
  const hector = getFigure('hector')!;
  const shield = (p: FigPart): FigPart => (p.name === 'x39' ? { ...p, size: [p.size[0] * 1.4, p.size[1], p.size[2] * 1.4] } : p);
  return [
    { ...man, key: 'man with a rod', parts: [...man.parts, rod] },
    { ...man, key: 'man with a blade', parts: [...man.parts, blade] },
    { ...hector, key: 'hector with a great shield', parts: hector.parts.map(shield) },
  ];
}

/** The corners of the walk's sway (first-person.ts sways the arms within them). */
const CORNERS: Vec3[] = [];
for (const dx of [-ARM_SWAY.step, ARM_SWAY.step]) for (const dy of [-(ARM_SWAY.dip + ARM_SWAY.breath), ARM_SWAY.breath]) CORNERS.push([dx, dy, 0]);

describe('first-person arms', () => {
  it('are the arms alone, hung as the kit hangs them from where the shoulders are on the person stood straight', () => {
    // the actress is made with her hands on her hips, the cheerleader with her arms up
    for (const word of ['man', 'knight', 'hunchback', 'pianist', 'actress', 'cheerleader outfit']) {
      const fig = getFigure(word)!;
      const arms = armsFigure(fig);
      expect(arms.key).toBe(`${fig.key}~arms`);
      expect(arms.heightM).toBe(fig.heightM);
      expect(armsFigure(fig)).toBe(arms);
      // exactly the parts below the two arms
      const below = new Set(['armL', 'armR']);
      for (const p of fig.parts) if (p.parent && below.has(p.parent)) below.add(p.name);
      expect(new Set(arms.parts.map((p) => p.name))).toEqual(below);
      // where they are on the person with every part but the arms turned back to no turn, and each arm hanging 6
      // degrees out from straight down with its elbow straight
      const turn: Record<string, Vec3> = {};
      const hang: Record<string, Vec3> = { armL: [0, 0, 6], armR: [0, 0, -6], foreL: [0, 0, 0], foreR: [0, 0, 0] };
      for (const p of fig.parts) {
        const r = p.rot ?? [0, 0, 0];
        const want = hang[p.name] ?? (below.has(p.name) ? r : [0, 0, 0]);
        turn[p.name] = [want[0] - r[0], want[1] - r[1], want[2] - r[2]];
      }
      const on = solve(fig, { j: turn });
      const own = solve(arms);
      for (const name of below)
        for (let i = 0; i < 3; i++) {
          expect(own.get(name)!.T[i]).toBeCloseTo(on.get(name)!.T[i], 9);
          for (let k = 0; k < 3; k++) expect(own.get(name)!.R[i * 3 + k]).toBeCloseTo(on.get(name)!.R[i * 3 + k], 9);
        }
    }
  });

  it('are sculpted for the cel look with no point of their skin bound to both arms', async () => {
    const both: string[] = [];
    for (const fig of people()) {
      await breathe();
      const arms = armsFigure(fig);
      const byName = new Map(arms.parts.map((p) => [p.name, p]));
      const sideOf = (name: string): 'L' | 'R' | undefined => {
        for (let n: string | undefined = name; n; n = byName.get(n)?.parent) if (n === 'armL' || n === 'armR') return n === 'armL' ? 'L' : 'R';
      };
      // as a laptop sculpts it, and a phone (coarser, so more of what is near melts together)
      for (const detail of [1, 0.7]) {
        const s = sculpt(arms, { detail });
        let n = 0;
        for (let i = 0; i < s.positions.length / 3; i++) {
          const on = new Set<string | undefined>();
          for (let k = 0; k < 4; k++) if (s.skinWeight[i * 4 + k] > 0) on.add(sideOf(s.bones[s.skinIndex[i * 4 + k]]));
          if (on.has('L') && on.has('R')) n++;
        }
        if (n) both.push(`${fig.key} at detail ${detail}: ${n} points`);
      }
    }
    expect(both).toEqual([]);
  }, 120_000);

  for (const [name, view] of Object.entries(VIEWS))
    it(`hold every person's hands low on their own side of a ${name}'s view`, () => {
      // how far across (on the hand's own side, so negative) and up the hand's middle may be, how far out (metres),
      // and how high the elbow may come
      const bounds =
        name === 'phone'
          ? { x: [-0.85, -0.4], y: [-0.7, -0.3], depth: [0.4, 0.75], elbow: -0.65 }
          : name === 'laptop'
            ? { x: [-0.6, -0.25], y: [-0.7, -0.3], depth: [0.3, 0.6], elbow: -0.75 }
            : { x: [-0.5, -0.2], y: [-0.7, -0.3], depth: [0.3, 0.6], elbow: -0.75 };
      const odd: string[] = [];
      let hands = 0;
      for (const fig of people()) {
        const stance = stanceOf(fig, view);
        for (const side of SIDES) {
          // a hand moved aside for something in the way sits lower and wider, by design
          if (stance.lowered[side]) continue;
          hands++;
          const { hand, elbow } = handAndElbow(stance, side, view);
          const x = side === 'L' ? hand.x : -hand.x;
          const ok = x > bounds.x[0] && x < bounds.x[1] && hand.y > bounds.y[0] && hand.y < bounds.y[1] && hand.depth > bounds.depth[0] && hand.depth < bounds.depth[1] && elbow.y < bounds.elbow;
          if (!ok) odd.push(`${fig.key} hand${side} at ${x.toFixed(2)}, ${hand.y.toFixed(2)}, ${hand.depth.toFixed(2)} m, elbow ${elbow.y.toFixed(2)}`);
        }
      }
      expect(odd).toEqual([]);
      expect(hands).toBeGreaterThan(800);
    });

  it("put the everyday people's hands in the same spot, drawn the same size, whatever pose or posture their figure was made in", () => {
    const man = figureFor('man')!;
    // a man made with his fists up in a guard (as the boxer is), and one made stooped and turned (a hunchback's
    // lean, a pianist's hips turned to the keys)
    const guard: Record<string, Vec3> = { armL: [-40, 10, 30], armR: [-40, -10, -30], foreL: [-110, 0, -20], foreR: [-110, 0, 20] };
    const guarded: Figure = { ...man, key: 'man-guarded', parts: man.parts.map((p) => (guard[p.name] ? { ...p, rot: guard[p.name] } : p)) };
    const stooped: Figure = {
      ...man,
      key: 'man-stooped',
      parts: man.parts.map((p) => (p.name === 'torso' ? { ...p, rot: [28, 0, 0] as Vec3 } : !p.parent ? { ...p, rot: [0, 90, 0] as Vec3 } : p)),
    };
    // the man stood on a step and on a box (as the catalog stands people on plinths, balls and bars), and seated as
    // the catalog seats people: the hips down to knee height, the thighs forward and the shins down
    const hips = man.parts.find((p) => p.name === 'hips')!;
    const foot = man.parts.find((p) => p.name === 'footL')!;
    const lifted = (dy: number): Figure => ({ ...man, key: `man-lifted-${dy}`, parts: man.parts.map((p) => (p === hips ? { ...p, at: [p.at[0], p.at[1] + dy, p.at[2]] as Vec3 } : p)) });
    const legs: Record<string, Vec3> = { legL: [-88, 0, 4], legR: [-88, 0, -4], shinL: [88, 0, 0], shinR: [88, 0, 0] };
    const seated: Figure = {
      ...man,
      key: 'man-seated',
      parts: man.parts.map((p) => (p === hips ? { ...p, at: [p.at[0], (hips.at[1] + foot.size[1]) / 2, p.at[2]] as Vec3 } : legs[p.name] ? { ...p, rot: legs[p.name] } : p)),
    };
    const variants = [guarded, stooped, lifted(0.2), lifted(0.5), seated];
    for (const view of Object.values(VIEWS)) {
      const want = stanceOf(man, view);
      for (const fig of [...variants, ...EVERYDAY.map((w) => figureFor(w)!)]) {
        const got = stanceOf(fig, view);
        // within a centimetre
        for (const side of SIDES) expect(dist(handAndElbow(got, side, view).camera, handAndElbow(want, side, view).camera), `${fig.key} hand${side}`).toBeLessThan(0.01);
        // and the man's size: his eyes as high above his feet whatever his figure's feet are on
        if (variants.includes(fig)) expect(Math.abs(got.scale / want.scale - 1), `${fig.key} scale`).toBeLessThan(0.01);
      }
    }
  });

  it("reach their hands' spot with the elbow bent, however broad or short-armed they are", () => {
    // the kit's man built ever broader (his shoulders wider, his reach shorter), the broadest of the catalog, and all
    // the rest
    const built = [1, 1.1, 1.2, 1.3, 1.4, 1.55].map((build) => person(`man built ${build}`, { height: 1.75, skin: '#f0c39f', hair: '#5a3a22', hairStyle: 'short', shirt: '#4f8fd6', pants: '#3d4f7a', shoes: '#5a3a22', build }));
    const broad = ['sumo', 'hunk', 'orc', 'minotaur', 'king henry'].map((w) => getFigure(w)!);
    expect(broad.every((f) => f && hasArms(f))).toBe(true);
    const all = [...new Set([...broad, ...built, ...people()])];
    // each also with its arms bare and its hands small, so nothing in the middle of the view moves a hand from its
    // spot (a broad person's great hands are moved): where an arm reaches does not depend on the hand's size
    const bare = new Map(all.map((fig) => [fig, bareArms(fig)]));
    const short: string[] = [];
    for (const [name, view] of Object.entries({ laptop: LAPTOP, 'phone held sideways': SIDEWAYS, '32:9 monitor': SUPERWIDE })) {
      const man = stanceOf(figureFor('man')!, view);
      // within 5 mm of the man's hand (his is on its spot), the elbow bent at least 10 degrees, not locked straight
      const check = (fig: Figure, side: 'L' | 'R') => {
        const stance = stanceOf(fig, view);
        const miss = dist(handAndElbow(stance, side, view).camera, handAndElbow(man, side, view).camera);
        const bend = elbowBend(stance, side);
        if (miss > 0.005 || bend < 10) short.push(`${fig.key} hand${side} on a ${name}: ${(miss * 1000).toFixed(0)} mm off, elbow bent ${bend.toFixed(0)} degrees`);
      };
      for (const fig of all) {
        const bared = bare.get(fig)!;
        for (const side of SIDES) {
          if (!stanceOf(fig, view).lowered[side]) check(fig, side);
          const { lowered, rolled } = stanceOf(bared, view);
          if (lowered[side] || rolled[side]) short.push(`${bared.key} hand${side} on a ${name}: moved aside`);
          else check(bared, side);
        }
      }
    }
    expect(short).toEqual([]);
  });

  it("keep the knight's sword up and his shield out of the way", () => {
    const knight = figureFor('knight')!;
    for (const view of Object.values(VIEWS)) {
      const s = stanceOf(knight, view);
      // the sword hand stays in its spot (its blade turned away from the middle)
      expect(s.lowered.R).toBe(0);
      // the shield is turned or moved aside
      expect(s.lowered.L + Math.abs(s.rolled.L)).toBeGreaterThan(0);
    }
    // nothing held, nothing moved
    const boy = stanceOf(figureFor('boy')!, LAPTOP);
    expect([boy.lowered, boy.rolled, boy.stuck]).toEqual([
      { L: 0, R: 0 },
      { L: 0, R: 0 },
      { L: false, R: false },
    ]);
  });

  it('move no more arms aside on a wide screen than on a laptop', () => {
    let laptop = 0;
    let wider = 0;
    for (const fig of people())
      for (const side of SIDES) {
        if (stanceOf(fig, LAPTOP).lowered[side]) laptop++;
        if (stanceOf(fig, ULTRAWIDE).lowered[side]) wider++;
        if (stanceOf(fig, SIDEWAYS).lowered[side]) wider++;
      }
    expect(wider / 2).toBeLessThanOrEqual(laptop * 1.05);
  });

  it(
    'keep every arm and what it holds out of the middle of the view, and what it holds off most of it',
    async () => {
      const blocked: string[] = [];
      const covering: string[] = [];
      let holding = 0;
      const stuck: string[] = [];
      const odd = madeUp();
      for (const fig of [...people(), ...odd])
        for (const [name, view] of Object.entries(SCREENS)) {
          await breathe();
          const stance = stanceOf(fig, view);
          const byName = new Map(stance.fig.parts.map((p) => [p.name, p]));
          const midX = (0.2 * Math.min(view.aspect, 16 / 9)) / view.aspect;
          for (const side of SIDES) {
            // the side's solids, and which of them it holds
            const own = new Set([`arm${side}`, `fore${side}`, `hand${side}`]);
            const solids = stance.fig.parts.filter((p) => {
              if (p.only === 'paper') return false;
              for (let n: string | undefined = p.name; n; n = byName.get(n)?.parent) if (n === `arm${side}`) return true;
              return false;
            });
            if (solids.some((p) => !own.has(p.name))) holding++;
            if (stance.stuck[side] && !odd.includes(fig)) stuck.push(`${fig.key} ${side} on a ${name}`);
            const spins = solids.some((p) => p.mover?.on && p.mover.kind === 'spin');
            for (const spin of spins ? SPIN_TURNS : [undefined]) {
              const { frames, shown } = drawnFrames(stance, spin);
              for (const shift of CORNERS) {
                const drawn = solids.filter(shown);
                // the middle, exactly: a fifth of the half-width either side (no wider than on a 16:9 screen) and a
                // quarter of the half-height up and down, wherever the arm is (however stuck)
                const hit = drawn.find((p) => inMiddle(stance, p, frames.get(p.name)!, shift, view, midX, 0.25));
                if (hit) blocked.push(`${fig.key} ${hit.name} on a ${name}`);
                // what it holds covers at most an eighth of the view (sampled at the middles of a 32 by 18 grid),
                // unless nothing the stance tried keeps it to that
                if (stance.stuck[side]) continue;
                const held = drawn.filter((p) => !own.has(p.name)).map((p) => solidOf(stance, p, frames.get(p.name)!, shift));
                if (!held.length) continue;
                let covered = 0;
                for (let i = 0; i < 32; i++)
                  for (let k = 0; k < 18; k++) {
                    const x = -1 + (2 * i + 1) / 32;
                    const y = -1 + (2 * k + 1) / 18;
                    if (held.some((s) => hits(s, x, y, view))) covered++;
                  }
                if (covered > 0.12 * 32 * 18) covering.push(`${fig.key} ${side} on a ${name}: ${((covered / 576) * 100).toFixed(0)}%`);
              }
            }
          }
        }
      expect([...new Set(blocked)]).toEqual([]);
      expect([...new Set(covering)]).toEqual([]);
      // everyone in the catalog holding something has it cleared on every screen: no arm left where nothing tried did
      expect(holding).toBeGreaterThan(1000);
      expect(stuck).toEqual([]);
      // and the made-up ones were in the way where they were made to be: the rod and the blade turned or moved out of
      // the middle of a laptop's view, the great shield left where it covers least
      const [rod, blade, shield] = odd.map((f) => stanceOf(f, LAPTOP));
      expect(rod.lowered.R + Math.abs(rod.rolled.R)).toBeGreaterThan(0);
      expect(blade.lowered.R + Math.abs(blade.rolled.R)).toBeGreaterThan(0);
      expect(shield.stuck.L).toBe(true);
    },
    300_000,
  );
});
