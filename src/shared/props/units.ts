/**
 * Units and how things go into openings (design §2.7).
 *
 *  - The **principal box**: the smallest box round a figure among its own axes and each shown part's drawn axes
 *    (its joint turn and `srot`), so a sheet of paper drawn turned 8° measures 0.210 × 0.006 × 0.297 m, not its
 *    0.249 × 0.006 × 0.323 world box. Fits and postconditions use it.
 *  - **Entity.rot**: attaching a thing at a slot, inside or pocket that it does not fit as it stands turns it to
 *    fit: its thinnest principal axis across the opening, the middle one along it and the longest down into it.
 *    The renderer applies it inside yaw and tilt, about the principal box's centre, with the turned box standing
 *    on the thing's feet point.
 *  - The **unit rung** of word resolution: "slice of cheese", "cheese slice" and "piece of paper" are the unit part
 *    of the word (`cheese#slice`, `paper#sheet`) when the word's props name one.
 */
import type { Vec3 } from '../types';
import type { WordResolution } from '../schema';
import type { Figure } from '../figure/types';
import { getFigure } from '../figure/items';
import { apply, euler, mul, shapePoints, transpose, type M3 } from '../figure/math';
import { boxSize, restGeometry } from '../figure/kinds';
import { toEuler } from '../figure/pose';
import type { FigAnchor } from '../figure/anchors';
import { figureProps } from './figureProps';

export interface PrincipalBox {
  /** Extents along the box's axes, metres at scale 1. */
  ext: Vec3;
  /** The box's axes in the figure frame, as the columns of a rotation (row-major). */
  R: M3;
  /** Its centre in the figure frame. */
  centre: Vec3;
}

const shown = (p: Figure['parts'][number]): boolean => p.scale !== 0 && p.only !== 'paper';
const col = (R: M3, k: number): Vec3 => [R[k], R[3 + k], R[6 + k]];
const memo = new WeakMap<Figure, PrincipalBox>();

/** A figure's principal box (memoised): the smallest of its boxes along its own and its parts' drawn axes. */
export function principalBox(fig: Figure): PrincipalBox {
  const hit = memo.get(fig);
  if (hit) return hit;
  const g = restGeometry(fig);
  const pts: Vec3[] = [];
  const frames: M3[] = [euler(undefined)];
  for (const p of fig.parts) {
    if (!shown(p)) continue;
    const f = g.frames.get(p.name)!;
    for (const q of shapePoints(p)) {
      const w = apply(f.R, q);
      pts.push([w[0] + f.T[0], w[1] + f.T[1], w[2] + f.T[2]]);
    }
    if (p.srot && (p.srot[0] || p.srot[1] || p.srot[2])) frames.push(mul(f.R, euler(p.srot)));
    frames.push(f.R);
  }
  let best: PrincipalBox | null = null;
  let bestVol = Infinity;
  const seen = new Set<string>();
  for (const R of frames) {
    const sig = R.map((v) => Math.round(v * 1e4)).join(',');
    if (seen.has(sig)) continue;
    seen.add(sig);
    const Rt = transpose(R);
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const w of pts) {
      const l = apply(Rt, w);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], l[k]);
        hi[k] = Math.max(hi[k], l[k]);
      }
    }
    if (!Number.isFinite(lo[0])) continue;
    const ext: Vec3 = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    const vol = Math.max(ext[0], 1e-6) * Math.max(ext[1], 1e-6) * Math.max(ext[2], 1e-6);
    // the figure's own axes win unless another frame is clearly smaller (1%)
    if (vol < bestVol * 0.99) {
      bestVol = vol;
      best = { ext, R, centre: apply(R, [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]) };
    }
  }
  if (!best) {
    const s = boxSize(g.all);
    best = { ext: s, R: euler(undefined), centre: [(g.all.min[0] + g.all.max[0]) / 2, (g.all.min[1] + g.all.max[1]) / 2, (g.all.min[2] + g.all.max[2]) / 2] };
  }
  memo.set(fig, best);
  return best;
}

/** The principal extents at a scale, as fits (`fitsAnchor`) and the postconditions measure a thing. */
export function principalExtents(fig: Figure, scale = 1): Vec3 {
  const e = principalBox(fig).ext;
  return [e[0] * scale, e[1] * scale, e[2] * scale];
}

const OPENING_TYPES = new Set(['slot', 'inside', 'pocket']);

/** The opening's normal, across and along directions in its figure's frame, at rest. */
function openingAxes(fig: Figure, a: FigAnchor): { n: Vec3; across: Vec3; along: Vec3 } | null {
  if (!a.n) return null;
  const g = restGeometry(fig);
  const f = a.on ? g.frames.get(a.on) : undefined;
  const n0 = f ? apply(f.R, a.n) : a.n;
  const len = Math.hypot(n0[0], n0[1], n0[2]) || 1;
  const n: Vec3 = [n0[0] / len, n0[1] / len, n0[2] / len];
  const i = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
  const box = a.on ? g.world.get(a.on) : g.all;
  const s = box ? boxSize(box) : boxSize(g.all);
  const [j, k] = [0, 1, 2].filter((x) => x !== i);
  const ai = s[j] <= s[k] ? j : k;
  const across: Vec3 = [0, 0, 0];
  across[ai] = 1;
  // along = n x across, so (across, along, n) is right-handed
  const along: Vec3 = [n[1] * across[2] - n[2] * across[1], n[2] * across[0] - n[0] * across[2], n[0] * across[1] - n[1] * across[0]];
  return { n, across, along };
}

/** The extent of a box (size `s`, axis-aligned in its frame) along a direction `d`. */
const extentAlong = (s: Vec3, d: Vec3): number => Math.abs(d[0]) * s[0] + Math.abs(d[1]) * s[1] + Math.abs(d[2]) * s[2];

const r2 = (v: number): number => {
  const x = Math.round(v * 100) / 100;
  return Object.is(x, -0) ? 0 : x;
};

/**
 * The turn (Entity.rot, degrees, Euler XYZ in the child's own frame) a thing takes in an opening of its parent, or
 * undefined when the anchor is not an opening or the thing fits as it stands (bread stands in a toaster's slot as it
 * is drawn; a mug stands on a microwave's floor). The child faces as its parent does, turned by the socket's yaw.
 */
export function openingRot(child: Figure, childScale: number, parent: Figure, parentScale: number, a: FigAnchor, sockYaw = 0): Vec3 | undefined {
  if (!OPENING_TYPES.has(a.type) || !a.ext) return undefined;
  const ax = openingAxes(parent, a);
  if (!ax) return undefined;
  const Y = euler([0, sockYaw, 0]);
  const Yt = transpose(Y);
  const n = apply(Yt, ax.n);
  const across = apply(Yt, ax.across);
  const along = apply(Yt, ax.along);
  // as it stands: its rest box across and along the opening
  const s = boxSize(restGeometry(child).all);
  const tol = 1e-6;
  if (extentAlong(s, across) * childScale <= a.ext[0] * parentScale + tol && extentAlong(s, along) * childScale <= a.ext[1] * parentScale + tol) return undefined;
  const pb = principalBox(child);
  const order = [0, 1, 2].sort((x, y) => pb.ext[x] - pb.ext[y] || x - y);
  const target: Vec3[] = [across, along, [-n[0], -n[1], -n[2]]];
  // Rot = sum of target_k (x) principal_k, with the signs that make a rotation and turn it least
  let best: M3 | null = null;
  let bestTrace = -Infinity;
  for (let sgn = 0; sgn < 8; sgn++) {
    const signs = [sgn & 1 ? -1 : 1, sgn & 2 ? -1 : 1, sgn & 4 ? -1 : 1];
    const M: M3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const t = target[k];
      const p = col(pb.R, order[k]);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[r * 3 + c] += signs[k] * t[r] * p[c];
    }
    const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
    if (det < 0) continue;
    const tr = M[0] + M[4] + M[8];
    if (tr > bestTrace + 1e-9) {
      bestTrace = tr;
      best = M;
    }
  }
  if (!best) return undefined;
  const e = toEuler(best);
  const rot: Vec3 = [r2(e[0]), r2(e[1]), r2(e[2])];
  return rot[0] || rot[1] || rot[2] ? rot : undefined;
}

/**
 * Where a turned thing is drawn: about its principal box's centre (figure frame), which stands `lift` (metres at
 * scale 1) above its feet point, so the turned box's bottom is at the feet. Height is the turned box's height.
 */
export function rotPlacement(fig: Figure, rot: Vec3): { centre: Vec3; lift: number; height: number } {
  const pb = principalBox(fig);
  const M = mul(euler(rot), pb.R);
  // half the turned box's vertical extent
  const lift = (Math.abs(M[3]) * pb.ext[0] + Math.abs(M[4]) * pb.ext[1] + Math.abs(M[5]) * pb.ext[2]) / 2;
  return { centre: pb.centre, lift, height: 2 * lift };
}

/* ----- word resolution: the exact figure key, then the unit rung ----- */

const UNIT_NOUNS = 'slice|sheet|piece|wedge|bit';
const OF_FORM = new RegExp(`^(?:a |an |the |one )?(?:${UNIT_NOUNS})s? of (?:a |an |the )?(.+)$`);
const TAIL_FORM = new RegExp(`^(?:a |an |the |one )?(.+?) (?:slice|sheet|piece)s?$`);

/**
 * The unit rung (design §2.7, rung 2): "slice of cheese", "a piece of paper", "cheese slice" are `X#<unit>` when X
 * is a figure whose props name a unit part; null otherwise. The exact figure key comes first (rung 1), so "slice of
 * bread", a figure of its own, never gets here.
 */
export function unitKey(input: string): string | null {
  const w = input.toLowerCase().trim().replace(/\s+/g, ' ');
  const m = OF_FORM.exec(w) ?? TAIL_FORM.exec(w);
  if (!m) return null;
  const x = m[1].trim();
  if (!x || x.includes('#')) return null;
  for (const cand of x.endsWith('s') && x.length > 3 ? [x, x.slice(0, -1)] : [x]) {
    if (!getFigure(cand)) continue;
    const unit = figureProps(cand)?.unit;
    if (unit && getFigure(`${cand}#${unit}`)) return `${cand}#${unit}`;
  }
  return null;
}

/** How a unit is named to people: `cheese#slice` is "slice of cheese"; other keys are themselves. */
export function unitLabel(key: string): string {
  const i = key.indexOf('#');
  return i > 0 ? `${key.slice(i + 1).replace(/[_\d]+$/, '').replace(/_/g, ' ')} of ${key.slice(0, i)}` : key;
}

/**
 * A word's look and size from its code-drawn figure, in the one order the engine, the server and the validator
 * share (design §2.7): the exact figure key ("slice of bread" is itself), then the unit rung ("slice of cheese" is
 * `cheese#slice`). The server's vocabulary rungs (exact, alias, tail, fuzzy) come after, in Vocab.
 */
export function resolveFigureWord(word: string): WordResolution | null {
  const key = getFigure(word) ? word : unitKey(word);
  const fig = key ? getFigure(key) : null;
  if (!key || !fig) return null;
  const kind = fig.rig === 'biped' ? (fig.group === 'fantasy' ? 'humanoid' : 'human') : fig.rig === 'prop' ? 'object' : 'animal';
  return { word: key, sprite: { file: null, w: 1, h: 1 }, kind, heightM: fig.heightM, solid: kind !== 'object' || fig.heightM > 0.9, huge: fig.heightM >= 12, placeholder: false };
}
