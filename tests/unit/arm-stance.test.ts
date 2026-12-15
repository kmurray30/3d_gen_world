/**
 * First-person arms, checked as first-person.ts draws them: the arms figure with no animation clip, posed by the
 * stance and its own movers (a laptop's lid open, a spinning part at each point of its sweep), scaled and placed
 * in the camera's space, and swayed to each corner of the walk's sway.
 *
 * - The arms figure is the person's two arms and what hangs off them, nothing else, each part where it is on the
 *   person stood straight.
 * - On a laptop, a phone held upright and a phone held sideways, every person's hands (where not moved aside for
 *   something in the way) sit low on their own side of the view, the forearms coming in from below.
 * - The everyday people's hands land in the same spot, whatever pose or posture their figure was made in.
 * - For every person, nothing of the arms or what they hold reaches the middle of the view, and what they hold
 *   covers no more than an eighth of it, unless the arm has been moved as far as it goes (few are).
 *
 * The middle and the coverage are checked by casting rays from the eye at each drawn solid's 3D convex hull, cut by
 * the near plane, not with the stance's own screen-space outlines.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import '../../src/shared/figure/catalog/index';
import { figureFor, figureKeys, getFigure } from '../../src/shared/figure/items';
import { add, apply, shapePoints, solve, type Frame } from '../../src/shared/figure/math';
import { applyOverrides, partOverrides } from '../../src/shared/figure/pose';
import type { Pose } from '../../src/shared/figure/anim';
import { ARM_SWAY, armStance, armsFigure, hasArms, type ArmStance, type ArmView } from '../../src/client/render/figure/arm-stance';
import type { FigPart, Figure, Vec3 } from '../../src/shared/figure/types';

const LAPTOP: ArmView = { aspect: 16 / 9, fov: 70, near: 0.05 };
const PHONE: ArmView = { aspect: 390 / 844, fov: 80, near: 0.05 };
const SIDEWAYS: ArmView = { aspect: 844 / 390, fov: 70, near: 0.05 };
const VIEWS = { laptop: LAPTOP, phone: PHONE, 'phone held sideways': SIDEWAYS };
const EVERYDAY = ['you', 'boy', 'girl', 'man', 'woman'];
/** The steps an arm can be moved aside (arm-stance.ts MAX_STEPS). */
const MAX_STEPS = 6;
const SIDES = ['L', 'R'] as const;

function people(): Figure[] {
  return figureKeys()
    .map((k) => getFigure(k))
    .filter((f): f is Figure => !!f && hasArms(f));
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

/** The faces of a part's solid as a convex hull in its own frame: each plane's outward normal and a point on it.
 *  Each point is also nudged `nudge` along each axis (a millimetre as drawn), so a flat board still has a hull. */
const hullCache = new WeakMap<FigPart, Map<number, Array<{ n: Vec3; m: Vec3 }>>>();
function hullOf(p: FigPart, nudge: number): Array<{ n: Vec3; m: Vec3 }> {
  const byNudge = hullCache.get(p) ?? new Map<number, Array<{ n: Vec3; m: Vec3 }>>();
  hullCache.set(p, byNudge);
  let faces = byNudge.get(nudge);
  if (faces) return faces;
  const pts = shapePoints(p).flatMap((q) => [[0, 0, 0], [nudge, 0, 0], [0, nudge, 0], [0, 0, nudge]].map((d) => new THREE.Vector3(q[0] + d[0], q[1] + d[1], q[2] + d[2])));
  const hull = new ConvexHull().setFromPoints(pts);
  faces = hull.faces.map((f) => ({ n: [f.normal.x, f.normal.y, f.normal.z] as Vec3, m: [f.midpoint.x, f.midpoint.y, f.midpoint.z] as Vec3 }));
  byNudge.set(nudge, faces);
  return faces;
}

/** A drawn solid in the camera's space: its planes (n . p <= c inside) and a ball round it. */
interface Solid {
  planes: Array<{ n: Vec3; c: number }>;
  centre: Vec3;
  radius: number;
}
function solidOf(stance: ArmStance, p: FigPart, f: Frame, shift: Vec3): Solid {
  const planes = hullOf(p, 0.001 / stance.scale).map(({ n, m }) => {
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

/** The corners of the walk's sway (first-person.ts sways the arms within them). */
const CORNERS: Vec3[] = [];
for (const dx of [-ARM_SWAY.step, ARM_SWAY.step]) for (const dy of [-(ARM_SWAY.dip + ARM_SWAY.breath), ARM_SWAY.breath]) CORNERS.push([dx, dy, 0]);

describe('first-person arms', () => {
  it('are the arms alone, each part where it is on the person stood straight', () => {
    for (const word of ['man', 'knight', 'hunchback', 'pianist']) {
      const fig = getFigure(word)!;
      const arms = armsFigure(fig);
      expect(arms.key).toBe(`${fig.key}~arms`);
      expect(arms.heightM).toBe(fig.heightM);
      expect(armsFigure(fig)).toBe(arms);
      // exactly the parts below the two arms
      const below = new Set(['armL', 'armR']);
      for (const p of fig.parts) if (p.parent && below.has(p.parent)) below.add(p.name);
      expect(new Set(arms.parts.map((p) => p.name))).toEqual(below);
      // where they are on the person with every part but the arms turned back to no turn
      const straight: Record<string, Vec3> = {};
      for (const p of fig.parts) if (p.rot && !below.has(p.name)) straight[p.name] = [-p.rot[0], -p.rot[1], -p.rot[2]];
      const on = solve(fig, { j: straight });
      const own = solve(arms);
      for (const name of below)
        for (let i = 0; i < 3; i++) {
          expect(own.get(name)!.T[i]).toBeCloseTo(on.get(name)!.T[i], 9);
          for (let k = 0; k < 3; k++) expect(own.get(name)!.R[i * 3 + k]).toBeCloseTo(on.get(name)!.R[i * 3 + k], 9);
        }
    }
  });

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
        const stance = armStance(fig, view);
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

  it("put the everyday people's hands in the same spot, whatever pose or posture their figure was made in", () => {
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
    for (const view of Object.values(VIEWS)) {
      const spot = (fig: Figure, side: 'L' | 'R') => handAndElbow(armStance(fig, view), side, view).camera;
      for (const side of SIDES) {
        const want = spot(man, side);
        for (const fig of [guarded, stooped, ...EVERYDAY.map((w) => figureFor(w)!)]) {
          const got = spot(fig, side);
          // within a centimetre
          expect(Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]), `${fig.key} hand${side}`).toBeLessThan(0.01);
        }
      }
    }
  });

  it("keep the knight's sword up and his shield out of the way", () => {
    const knight = figureFor('knight')!;
    for (const view of Object.values(VIEWS)) {
      const s = armStance(knight, view);
      // the sword hand stays in its spot (its blade turned away from the middle)
      expect(s.lowered.R).toBe(0);
      // the shield is turned or moved aside
      expect(s.lowered.L + Math.abs(s.rolled.L)).toBeGreaterThan(0);
    }
    // nothing held, nothing moved
    const boy = armStance(figureFor('boy')!, LAPTOP);
    expect([boy.lowered, boy.rolled]).toEqual([
      { L: 0, R: 0 },
      { L: 0, R: 0 },
    ]);
  });

  it('move no more arms aside on a wide screen than on a laptop', () => {
    let laptop = 0;
    let wider = 0;
    for (const fig of people())
      for (const side of SIDES) {
        if (armStance(fig, LAPTOP).lowered[side]) laptop++;
        if (armStance(fig, { aspect: 21 / 9, fov: 70, near: 0.05 }).lowered[side]) wider++;
        if (armStance(fig, SIDEWAYS).lowered[side]) wider++;
      }
    expect(wider / 2).toBeLessThanOrEqual(laptop * 1.05);
  });

  it(
    'keep every arm and what it holds out of the middle of the view, and what it holds off most of it',
    () => {
      const blocked: string[] = [];
      const covering: string[] = [];
      let holding = 0;
      let gaveUp = 0;
      for (const fig of people())
        for (const [name, view] of Object.entries(VIEWS)) {
          const stance = armStance(fig, view);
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
            const held = solids.filter((p) => !own.has(p.name));
            if (held.length) holding++;
            if (stance.lowered[side] >= MAX_STEPS) {
              gaveUp++;
              continue;
            }
            const spins = solids.some((p) => p.mover?.on && p.mover.kind === 'spin');
            for (const spin of spins ? [0, 45, 90, 135, 180, 225, 270, 315] : [undefined]) {
              const { frames, shown } = drawnFrames(stance, spin);
              for (const shift of CORNERS) {
                const drawn = solids.filter(shown).map((p) => ({ p, s: solidOf(stance, p, frames.get(p.name)!, shift) }));
                // the middle: a fifth of the half-width either side (no wider than on a 16:9 screen) and a quarter of
                // the half-height up and down, on a 9 by 9 grid reaching its edges
                middle: for (let i = 0; i <= 8; i++)
                  for (let k = 0; k <= 8; k++) {
                    const x = midX * 0.98 * (i / 4 - 1);
                    const y = 0.25 * 0.98 * (k / 4 - 1);
                    const hit = drawn.find((d) => hits(d.s, x, y, view));
                    if (hit) {
                      blocked.push(`${fig.key} ${hit.p.name} on a ${name}`);
                      break middle;
                    }
                  }
                // what it holds covers at most an eighth of the view (sampled at the middles of a 32 by 18 grid)
                const heldSolids = drawn.filter((d) => !own.has(d.p.name));
                if (!heldSolids.length) continue;
                let covered = 0;
                for (let i = 0; i < 32; i++)
                  for (let k = 0; k < 18; k++) {
                    const x = -1 + (2 * i + 1) / 32;
                    const y = -1 + (2 * k + 1) / 18;
                    if (heldSolids.some((d) => hits(d.s, x, y, view))) covered++;
                  }
                if (covered > 0.12 * 32 * 18) covering.push(`${fig.key} ${side} on a ${name}: ${((covered / 576) * 100).toFixed(0)}%`);
              }
            }
          }
        }
      expect([...new Set(blocked)]).toEqual([]);
      expect([...new Set(covering)]).toEqual([]);
      // the arms moved as far as they go are few
      expect(holding).toBeGreaterThan(1000);
      expect(gaveUp / holding).toBeLessThan(0.01);
    },
    300_000,
  );
});
