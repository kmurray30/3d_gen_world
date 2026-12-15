/**
 * First-person arms: on a laptop and on a phone held upright, the everyday people's hands sit a little below and
 * either side of the middle of the view, the forearms coming in from below, with the rest of the body (shoulders,
 * a knight's pauldrons) out of sight; a person made with raised arms (a boxer's guard) stands the same way; and for
 * every person in the catalog, nothing their hands hold covers the middle of the view unless the arm holding it has
 * been lowered as far as it goes.
 *
 * The placement is checked by projecting the posed figure here, and the held things by casting rays through the
 * middle of the view at each held solid's 3D convex hull, not with the stance's own screen-space measure.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import '../../src/shared/figure/catalog/index';
import { catalog } from '../../src/shared/figure/catalog/registry';
import { FIGURE_KEYS, figureFor, getFigure } from '../../src/shared/figure/items';
import { add, apply, shapePoints, solve } from '../../src/shared/figure/math';
import { armStance, hasArms, type ArmStance, type ArmView } from '../../src/client/render/figure/arm-stance';
import type { FigPart, Figure, Vec3 } from '../../src/shared/figure/types';

const LAPTOP: ArmView = { aspect: 16 / 9, fov: 70, near: 0.05 };
const PHONE: ArmView = { aspect: 390 / 844, fov: 80, near: 0.05 };
const VIEWS = { laptop: LAPTOP, phone: PHONE };
const EVERYDAY = ['boy', 'girl', 'man', 'woman', 'knight'];

/** The posed figure's points in the camera's space (looking down -z), as the first-person view draws it. */
function posed(fig: Figure, stance: ArmStance) {
  const j: Record<string, Vec3> = {};
  for (const [name, p] of Object.entries(stance.pose)) if (p.r) j[name] = p.r;
  const frames = solve(fig, { j });
  return (part: string, local: Vec3): Vec3 => {
    const f = frames.get(part)!;
    const p = add(f.T, apply(f.R, local));
    return [-p[0] * stance.scale + stance.at[0], p[1] * stance.scale + stance.at[1], -p[2] * stance.scale + stance.at[2]];
  };
}

/** A camera-space point on the screen: -1 to 1 across and up, and how far out. */
function screen(c: Vec3, view: ArmView) {
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  return { x: c[0] / -c[2] / (tanY * view.aspect), y: c[1] / -c[2] / tanY, depth: -c[2] };
}

const ARM = new Set(['armL', 'armR', 'foreL', 'foreR', 'handL', 'handR']);
/** 'arm' for an arm and what hangs off it, 'head' for the head and what is on it, else 'body'. */
function groupOf(fig: Figure, name: string): 'arm' | 'head' | 'body' {
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  for (let n: string | undefined = name; n; n = byName.get(n)?.parent) {
    if (ARM.has(n)) return 'arm';
    if (n === 'head') return 'head';
  }
  return 'body';
}

function people(): Figure[] {
  return [...new Set([...catalog().keys(), ...FIGURE_KEYS])].map((k) => getFigure(k)).filter((f): f is Figure => !!f && hasArms(f));
}

describe('first-person arms', () => {
  for (const [name, view] of Object.entries(VIEWS))
    it(`sit low either side of the middle of a ${name}'s view, the body out of sight`, () => {
      for (const word of EVERYDAY) {
        const fig = figureFor(word)!;
        const stance = armStance(fig, view);
        const at = posed(fig, stance);
        for (const side of ['L', 'R'] as const) {
          // an arm lowered to keep what it holds out of the way (the knight's shield arm) sits lower and wider
          if (stance.lowered[side]) continue;
          const hand = fig.parts.find((p) => p.name === `hand${side}`)!;
          const h = screen(at(hand.name, hand.off ?? [0, 0, 0]), view);
          // the left hand on the left, the right on the right, both inside the view and below its middle
          expect(side === 'L' ? h.x : -h.x, `${word} hand${side} across`).toBeLessThan(-0.2);
          expect(Math.abs(h.x), `${word} hand${side} across`).toBeLessThan(0.75);
          expect(h.y, `${word} hand${side} up`).toBeLessThan(-0.25);
          expect(h.y, `${word} hand${side} up`).toBeGreaterThan(-0.75);
          expect(h.depth, `${word} hand${side} out`).toBeGreaterThan(0.35);
          expect(h.depth, `${word} hand${side} out`).toBeLessThan(0.65);
          // the elbow below the bottom of the view: the forearm comes in from below
          expect(screen(at(`fore${side}`, [0, 0, 0]), view).y, `${word} elbow${side}`).toBeLessThan(-1);
        }
        // nothing of the body (torso, hips, legs, pauldrons, a tabard) shows
        for (const p of fig.parts) {
          if (groupOf(fig, p.name) !== 'body') continue;
          for (const q of shapePoints(p)) {
            const s = screen(at(p.name, q), view);
            const seen = s.depth > view.near && Math.abs(s.x) < 1 && Math.abs(s.y) < 1;
            expect(seen, `${word} ${p.name} in view`).toBe(false);
          }
        }
        expect(stance.pose.head?.s).toBe(0);
      }
    });

  it('stand the same whatever pose the figure was made in', () => {
    // a man made with his fists up in a guard (as the boxer is) holds his arms in first person just as a man made
    // with them hanging does
    const man = figureFor('man')!;
    const guard: Record<string, Vec3> = { armL: [-40, 10, 30], armR: [-40, -10, -30], foreL: [-110, 0, -20], foreR: [-110, 0, 20] };
    const guarded: Figure = { ...man, parts: man.parts.map((p) => (guard[p.name] ? { ...p, rot: guard[p.name] } : p)) };
    for (const view of [LAPTOP, PHONE]) {
      const plain = posed(man, armStance(man, view));
      const raised = posed(guarded, armStance(guarded, view));
      for (const side of ['L', 'R'])
        for (const part of [`fore${side}`, `hand${side}`]) {
          const a = plain(part, [0, 0, 0]);
          const b = raised(part, [0, 0, 0]);
          for (let i = 0; i < 3; i++) expect(b[i]).toBeCloseTo(a[i], 6);
        }
    }
  });

  it('lower the knight\'s shield arm out of the way, not his sword arm', () => {
    const knight = figureFor('knight')!;
    for (const view of [LAPTOP, PHONE]) {
      const s = armStance(knight, view);
      expect(s.lowered.L).toBeGreaterThan(0);
      expect(s.lowered.L).toBeGreaterThan(s.lowered.R);
    }
    // nothing held, nothing lowered
    expect(armStance(figureFor('boy')!, LAPTOP).lowered).toEqual({ L: 0, R: 0 });
  });

  it('keep what every person holds out of the middle of the view', () => {
    // rays through the middle of the view (a fifth of the half-width either side, a quarter of the half-height up
    // and down) against the 3D hull of each held solid
    const rays: Array<[number, number]> = [];
    for (const x of [-0.18, -0.09, 0, 0.09, 0.18]) for (const y of [-0.23, -0.11, 0, 0.11, 0.23]) rays.push([x, y]);
    const caster = new THREE.Raycaster();
    const blocked: string[] = [];
    let arms = 0;
    let gaveUp = 0;
    for (const fig of people()) {
      const byName = new Map(fig.parts.map((p) => [p.name, p]));
      for (const [name, view] of Object.entries(VIEWS)) {
        const stance = armStance(fig, view);
        const at = posed(fig, stance);
        const tanY = Math.tan((view.fov * Math.PI) / 360);
        for (const side of ['L', 'R'] as const) {
          const held = fig.parts.filter((p: FigPart) => {
            if (ARM.has(p.name) || p.scale === 0 || p.only === 'paper') return false;
            for (let n = p.parent; n; n = byName.get(n)?.parent) if (n === `fore${side}` || n === `hand${side}`) return true;
            return false;
          });
          if (!held.length) continue;
          arms++;
          if (stance.lowered[side] >= 6) {
            gaveUp++;
            continue;
          }
          const meshes = held.map((p) => {
            const s = p.scale ?? 1;
            const o = p.off ?? [0, 0, 0];
            // each point also nudged a millimetre along each axis, so a flat board still has a hull
            const pts = shapePoints(p).flatMap((q) => {
              const c = at(p.name, [o[0] + (q[0] - o[0]) * s, o[1] + (q[1] - o[1]) * s, o[2] + (q[2] - o[2]) * s]);
              return [[0, 0, 0], [0.001, 0, 0], [0, 0.001, 0], [0, 0, 0.001]].map((d) => new THREE.Vector3(c[0] + d[0], c[1] + d[1], c[2] + d[2]));
            });
            return new THREE.Mesh(new ConvexGeometry(pts), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
          });
          caster.near = view.near;
          for (const [x, y] of rays) {
            caster.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(x * tanY * view.aspect, y * tanY, -1).normalize());
            if (caster.intersectObjects(meshes, false).length) {
              blocked.push(`${fig.key} ${side} on a ${name}`);
              break;
            }
          }
          for (const m of meshes) m.geometry.dispose();
        }
      }
    }
    expect(blocked).toEqual([]);
    // the arms that hold something and are lowered as far as they go are few
    expect(arms).toBeGreaterThan(600);
    expect(gaveUp / arms).toBeLessThan(0.03);
  });
});
