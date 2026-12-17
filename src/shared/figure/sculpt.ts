/**
 * Sculpted models: a figure's parts melted into one continuous surface, the way a modeller would sculpt it,
 * instead of solids stitched together.
 *
 * 1. Every part becomes a signed distance function (ellipsoid, capsule, rounded box, capped cone, torus, prism).
 * 2. The field is their union, with smooth fillets only where a part meets its parent, and only near the joint
 *    between them: a neck flows into the head, a shoulder into the arm, but a hanging arm does not web onto the
 *    body beside it.
 * 3. Surface nets turn the field into one mesh, and each vertex is pulled onto the surface with its normal taken
 *    from the field's gradient, so shading is smooth.
 * 4. Skin weights come from distance: a vertex follows the part it lies on, and near a joint it shares between
 *    the two parts, so the mesh bends at elbows and knees as one skin.
 *
 * Parts too thin for the grid (wing membranes, sword blades, fence rails), eyes, glowing bits and hidden ones (a
 * flame) are not melted in: the renderer draws them as their own pieces on their bones.
 *
 * No Three.js here: the result is plain typed arrays, built in milliseconds, unit tested in node.
 */
import type { FigPart, Figure, Vec3 } from './types';
import { apply, euler, loftPower, loftSection, mul, solve, transpose, type M3 } from './math';
import { hexNum } from './colors';
import { familyOf, kindOf, type KindFamily, type PartKind } from './kinds';

export interface Sculpt {
  /** Vertex positions in figure space (rest pose). */
  positions: Float32Array;
  normals: Float32Array;
  /** Linear RGB 0..1 per vertex. */
  colors: Float32Array;
  /** Four bone indices and weights per vertex (indices into `bones`). */
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  indices: Uint32Array;
  /** The skin's triangles before its colour seams were cut (only the first vertices, no seam copies): the ink
   *  outline needs no colours, so it is drawn from these and skins a third fewer vertices. */
  hull?: Uint32Array;
  /** Part names, one bone per part, in figure order. */
  bones: string[];
  /** Parts drawn as their own pieces instead of melted into the skin. */
  separate: string[];
  /** Grid cell size in metres. */
  cell: number;
}

interface Shape {
  part: FigPart;
  index: number;
  /** figure space -> solid local: q = Rt * (p - o) */
  Rt: M3;
  o: Vec3;
  /** Figure-space bounds of the solid, padded. */
  lo: Vec3;
  hi: Vec3;
  rgb: Vec3;
  sdf: Sdf;
  /** Thickening for preview sheets (subtracted from the distance). */
  grow: number;
}

type Sdf = (x: number, y: number, z: number) => number;

const len3 = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Polynomial smooth minimum (k = blend width; 0 = plain min). */
export function smin(a: number, b: number, k: number): number {
  if (k <= 1e-9) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function hexToLinear(hex: string): Vec3 {
  const n = hexNum(hex);
  const s = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  return s.map((c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))) as Vec3;
}

/** The distance function of a part's solid in its own frame. */
export function partSdf(p: FigPart): Sdf {
  const [w, h, d] = p.size;
  switch (p.shape) {
    case 'ball': {
      const rx = w / 2, ry = h / 2, rz = d / 2;
      return (x, y, z) => {
        const k0 = len3(x / rx, y / ry, z / rz);
        const k1 = len3(x / (rx * rx), y / (ry * ry), z / (rz * rz));
        return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
      };
    }
    case 'capsule': {
      if (h <= w) return partSdf({ ...p, shape: 'ball' });
      const r = w / 2, half = h / 2 - r, sz = w / d;
      const fix = Math.min(1, d / w);
      return (x, y, z) => (len3(x, y - clamp(y, -half, half), z * sz) - r) * fix;
    }
    case 'box': {
      const rr = Math.min(w, h, d) * 0.5 * Math.min(0.98, p.round ?? 0);
      const bx = w / 2 - rr, by = h / 2 - rr, bz = d / 2 - rr;
      return (px, py, pz) => {
        const x = Math.abs(px) - bx, y = Math.abs(py) - by, z = Math.abs(pz) - bz;
        return len3(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) + Math.min(Math.max(x, y, z), 0) - rr;
      };
    }
    case 'cyl': {
      if (p.segs && p.segs >= 3 && p.segs <= 16) return prismSdf(p);
      // capped cone with an elliptical section: bottom radius r1, top r2, half height hh
      const r1 = w / 2, r2 = (w / 2) * (p.taper ?? 1), hh = h / 2, sz = w / d;
      const fix = Math.min(1, d / w);
      const k2x = r2 - r1, k2y = 2 * hh;
      const k2d = k2x * k2x + k2y * k2y;
      return (x, y, z) => {
        const qx = Math.hypot(x, z * sz), qy = y;
        const cax = qx - Math.min(qx, qy < 0 ? r1 : r2), cay = Math.abs(qy) - hh;
        const t = clamp(((r2 - qx) * k2x + (hh - qy) * k2y) / k2d, 0, 1);
        const cbx = qx - r2 + k2x * t, cby = qy - hh + k2y * t;
        const s = cbx < 0 && cay < 0 ? -1 : 1;
        return s * Math.sqrt(Math.min(cax * cax + cay * cay, cbx * cbx + cby * cby)) * fix;
      };
    }
    case 'torus': {
      const r = (p.tube ?? 0.25) * (w / 2), R = w / 2 - r, sy = w / h, sz = (2 * r) / d;
      return (x, y, z) => Math.hypot(Math.hypot(x, y * sy) - R, z * sz) - r;
    }
    case 'wedge': {
      // a triangle in x-y (base at y = -h/2, apex at y = +h/2 over `apex`), extruded along z
      const ax = (p.apex ?? 0) * w;
      const P: Array<[number, number]> = [[-w / 2, -h / 2], [w / 2, -h / 2], [ax, h / 2]];
      return (x, y, z) => {
        const wx = triangleSdf(x, y, P), wy = Math.abs(z) - d / 2;
        return Math.min(Math.max(wx, wy), 0) + Math.hypot(Math.max(wx, 0), Math.max(wy, 0));
      };
    }
    case 'dome': {
      // the top half of an ellipsoid whose equator is the flat base at y = -h/2
      const ball = partSdf({ ...p, shape: 'ball', size: [w, h * 2, d] });
      return (x, y, z) => Math.max(ball(x, y + h / 2, z), -(y + h / 2));
    }
    case 'arc': {
      // a capped torus (iq): the ring in x-y, kept within arc/2 either side of +y
      const r = (p.tube ?? 0.25) * (w / 2), R = w / 2 - r, sy = w / h, sz = (2 * r) / d;
      const an = (Math.min(359, Math.max(10, p.arc ?? 180)) * Math.PI) / 360;
      const sx = Math.sin(an), cy = Math.cos(an);
      const fix = Math.min(1, h / w, d / (2 * r));
      return (x, y, z) => {
        const px = Math.abs(x), py = y * sy, pz = z * sz;
        const k = cy * px > sx * py ? px * sx + py * cy : Math.hypot(px, py);
        return (Math.sqrt(Math.max(0, px * px + py * py + pz * pz + R * R - 2 * R * k)) - r) * fix;
      };
    }
    case 'loft': {
      // a body along z through superellipse cross-sections: an approximate distance (exact enough to mesh and
      // shade, since sections change slowly along the body)
      const n = loftPower(p), L = d / 2;
      const SECTIONS = 48;
      const table = Array.from({ length: SECTIONS + 1 }, (_, i) => loftSection(p, i / SECTIONS));
      return (x, y, z) => {
        const t = Math.max(0, Math.min(1, z / d + 0.5)) * SECTIONS;
        const i = Math.min(SECTIONS - 1, Math.floor(t)), f = t - i;
        const A = table[i], B = table[i + 1];
        const a = A.w + (B.w - A.w) * f, b = A.h + (B.h - A.h) * f, c = A.y + (B.y - A.y) * f;
        const u = Math.abs(x) / a, v = Math.abs(y - c) / b;
        const rr = Math.pow(Math.pow(u, n) + Math.pow(v, n), 1 / n);
        let ds = (rr - 1) * Math.min(a, b);
        if (p.cut === 'bottom') ds = Math.max(ds, y - c);
        if (p.cut === 'top') ds = Math.max(ds, c - y);
        const dz = Math.abs(z) - L;
        return Math.min(Math.max(ds, dz), 0) + Math.hypot(Math.max(ds, 0), Math.max(dz, 0));
      };
    }
  }
}

/** A prism or pyramid with `segs` flat sides (elliptical section like the cylinder's, tapered by `taper`); an
 *  edge's midpoint faces +x, the same way the outline points are laid out. */
function prismSdf(p: FigPart): Sdf {
  const [w, h, d] = p.size;
  const n = p.segs!;
  const sector = (Math.PI * 2) / n, half = Math.PI / n;
  const r1 = w / 2, r2 = (w / 2) * (p.taper ?? 1), hh = h / 2, sz = w / d;
  const slope = Math.cos(Math.atan2(Math.abs(r1 - r2) * Math.cos(half), h));
  const fix = Math.min(1, d / w);
  return (x, y, z) => {
    const zz = z * sz;
    const r = r1 + (r2 - r1) * Math.max(0, Math.min(1, y / h + 0.5));
    const len = Math.hypot(x, zz);
    let a = Math.atan2(zz, x);
    a -= Math.round(a / sector) * sector;
    const qx = len * Math.cos(a), qy = Math.abs(len * Math.sin(a));
    const ap = r * Math.cos(half), he = r * Math.sin(half);
    const ex = qx - ap, ey = Math.max(qy - he, 0);
    // inside the sector a point short of the edge is always within the edge's span, so its distance is ex
    const d2 = (ex > 0 ? Math.hypot(ex, ey) : ex) * slope;
    const dy = Math.abs(y) - hh;
    return (Math.min(Math.max(d2, dy), 0) + Math.hypot(Math.max(d2, 0), Math.max(dy, 0))) * fix;
  };
}

export function triangleSdf(px: number, py: number, P: Array<[number, number]>): number {
  let best = Infinity;
  let sign = 1;
  const [p0, p1, p2] = P;
  const s = Math.sign((p1[0] - p0[0]) * (p0[1] - p2[1]) - (p1[1] - p0[1]) * (p0[0] - p2[0])) || 1;
  let inside = 1;
  for (let i = 0; i < 3; i++) {
    const a = P[i], b = P[(i + 1) % 3];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const vx = px - a[0], vy = py - a[1];
    const t = clamp((vx * ex + vy * ey) / (ex * ex + ey * ey), 0, 1);
    const dx = vx - ex * t, dy = vy - ey * t;
    best = Math.min(best, dx * dx + dy * dy);
    if (s * (vx * ey - vy * ex) < 0) inside = 0;
  }
  sign = inside ? -1 : 1;
  return sign * Math.sqrt(best);
}

/**
 * The pose a figure is sculpted and skinned in, as joint deltas from its rest pose. Like a modeller's A-pose:
 * arms (and a bird's wings) held away from the body so the sculpt does not fuse them to it; the bones then bring
 * them back down, and every animation bends the skin from there.
 */
export function bindPose(fig: Figure): Record<string, Vec3> {
  if (fig.rig === 'biped') {
    // spread hanging arms away from the body; an arm the author already raised or held out stays as it is
    // (spreading it further would swing it into the head)
    const spread = (name: string) => {
      const r = fig.parts.find((p) => p.name === name)?.rot ?? [0, 0, 0];
      return Math.max(0, 38 - Math.max(0, Math.max(Math.abs(r[0]), Math.abs(r[2])) - 6));
    };
    return { armL: [0, 0, spread('armL')], armR: [0, 0, -spread('armR')], legL: [0, 0, 4], legR: [0, 0, -4] };
  }
  if (fig.rig === 'bird') return { wingL: [0, 0, 40], wingR: [0, 0, -40] };
  return {};
}

export interface SculptOptions {
  /** Cells along the figure's longest side (default by kind of figure). */
  resolution?: number;
  /** Multiplier on the default resolution (phones use less). */
  detail?: number;
  /** Melt every visible part into the skin, thickening thin ones to show at grid size (for preview sheets). */
  preview?: boolean;
  /** Preview only: sculpt in this pose (joint turns and moves, part sizes) instead of the bind pose. */
  pose?: { j?: Record<string, Vec3>; t?: Record<string, Vec3>; sc?: Record<string, number> };
  /** How colours meet: 'cut' cuts triangles along the seam (a clean edge), 'snap' gives each triangle on a seam a
   *  single colour (no new triangles; for coarse models seen a few pixels tall). Default: 'snap' for coarse
   *  models (under SNAP_DETAIL of the default detail, the far-away versions), else 'cut'. */
  seams?: 'cut' | 'snap';
}

/** At or under this share of the default detail a model is a far-away one: its seams are snapped, not cut. */
export const SNAP_DETAIL = 0.42;

/** A part showing through one that covers it (hips through a skirt) in patches no bigger than this share of the
 *  figure's height squared, and nowhere prouder than SLIVER_PROUD of its height (or 3/4 of a grid cell), is
 *  only poking through by accident: those scraps take the covering colour (see dropSpecks). */
const SLIVER_AREA = 0.012;
const SLIVER_PROUD = 0.025;
/** A colour seam passing within this share of a grid cell of a vertex goes through the vertex (fewer new points). */
const SEAM_WELD = 0.2;
/** Colours nearer than this (OKLab, about one just-noticeable step) are too alike to cut a clean seam between
 *  (see splitKin). Kept tight: two shades a viewer can tell apart in flat cel colour get a cut seam, or their
 *  boundary shows as a triangle staircase (a tree's dark and light leaf clumps). */
const KIN = 0.02;

/** A part kept as its own piece rather than melted into the skin: sharp-edged parts, pieces that come off, parts
 *  that move on their own (a melted door would stretch the skin when it swings), and openers, controls, things
 *  worn and hands, which programs pose by kind. */
export function standsApart(p: FigPart, fig: Figure): boolean {
  if ((p.edge ?? fig.edge) === 'sharp' || p.piece || p.mover || posedKind(fig, p)) return true;
  // what hangs off a piece or a mover moves with it (a door's handle, a lid's knob), so it cannot melt either
  for (let q = p.parent ? fig.parts.find((x) => x.name === p.parent) : undefined; q; q = q.parent ? fig.parts.find((x) => x.name === q!.parent) : undefined) {
    if (q.piece || q.mover || posedKind(fig, q)) return true;
  }
  return false;
}
const POSED_FAMILIES = new Set<KindFamily>(['opener', 'control']);
/** Of what is worn, what comes off or is taken off: a hat is tipped, glasses taken off. Clothes, shoes and hair go
 *  where the body goes and melt into it like skin (the skirt and belt seams of sculpt-seams.test.ts). */
const POSED_WEAR = new Set<PartKind>(['hat', 'eyewear', 'jewel']);
function posedKind(fig: Figure, p: FigPart): boolean {
  const k = kindOf(fig, p.name);
  return !!k && (k === 'hand' || POSED_WEAR.has(k) || POSED_FAMILIES.has(familyOf(k)));
}

/** Which parts melt into the skin. */
function melts(p: FigPart, cell: number, fig: Figure): boolean {
  if (p.scale === 0 || p.glass || p.role === 'eye' || p.role === 'glow' || p.role === 'face' || p.role === 'label' || p.only === 'paper') return false;
  if (standsApart(p, fig)) return false;
  return Math.min(...p.size) >= cell * 2.2;
}

/** Every solid part of a figure in the pose it is sculpted in, with the bounds of them all. */
function restShapes(fig: Figure, opts: SculptOptions): { all: Shape[]; lo: Vec3; hi: Vec3; rest: ReturnType<typeof solve> } {
  const rest = solve(fig, opts.pose ? { j: opts.pose.j, t: opts.pose.t } : { j: bindPose(fig) });
  // a pose can hide a part (and everything hanging off it) or resize it
  const sizeOf = (name: string): number => {
    let k = 1;
    for (let p: FigPart | undefined = fig.parts.find((q) => q.name === name); p; p = p.parent ? fig.parts.find((q) => q.name === p!.parent) : undefined) k *= opts.pose?.sc?.[p.name] ?? 1;
    return k;
  };
  // grid over the figure's bounds
  const all: Shape[] = [];
  let lo: Vec3 = [Infinity, Infinity, Infinity];
  let hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  fig.parts.forEach((p0, index) => {
    if (p0.only === 'paper' || p0.role === 'face' || p0.scale === 0) return;
    const k = opts.pose ? sizeOf(p0.name) : 1;
    if (k < 1e-3) return;
    const p = k === 1 ? p0 : { ...p0, size: p0.size.map((v) => v * k) as Vec3 };
    const f = rest.get(p.name)!;
    const R = mul(f.R, euler(p.srot));
    const o: Vec3 = (() => {
      const off = apply(f.R, p.off ?? [0, 0, 0]);
      return [f.T[0] + off[0], f.T[1] + off[1], f.T[2] + off[2]];
    })();
    // bounds from the solid's box corners
    const e = p.size.map((v) => v / 2) as Vec3;
    const bl: Vec3 = [Infinity, Infinity, Infinity];
    const bh: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const c = apply(R, [sx * e[0], sy * e[1], sz * e[2]]);
      for (let i = 0; i < 3; i++) {
        bl[i] = Math.min(bl[i], o[i] + c[i]);
        bh[i] = Math.max(bh[i], o[i] + c[i]);
      }
    }
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], bl[i]);
      hi[i] = Math.max(hi[i], bh[i]);
    }
    all.push({ part: p, index, Rt: transpose(R), o, lo: bl, hi: bh, rgb: hexToLinear(p.color), sdf: partSdf(p), grow: 0 });
  });
  return { all, lo, hi, rest };
}

/** Grid cells along a figure's longest side at detail 1. */
const baseResolution = (fig: Figure) => (fig.rig === 'prop' ? 64 : fig.rig === 'dragon' ? 120 : 84);

/**
 * The detail, from `want` up to `most`, at which a figure's thickest part that can melt into its skin is `cells`
 * grid cells thick; `want` itself when nothing in the figure ever melts.
 */
export function skinDetail(fig: Figure, want: number, most: number, cells = 2.6): number {
  const { all, lo, hi } = restShapes(fig, {});
  let thick = 0;
  for (const s of all) if (melts(s.part, 0, fig)) thick = Math.max(thick, Math.min(...s.part.size));
  if (thick <= 0) return want;
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return Math.max(want, Math.min(most, (cells * span) / (baseResolution(fig) * thick)));
}

export function sculpt(fig: Figure, opts: SculptOptions = {}): Sculpt {
  const s = sculptAt(fig, opts);
  // a coarse far-away model with nothing in it thick enough to melt at its detail had no skin at all, and the
  // thing vanished in the distance (a group of people on a phone): it is made again, just fine enough for its
  // thickest part, or at most as fine as the near model (the far ones are made at 0.38 of its detail)
  const d = opts.detail;
  if (s.indices.length || d === undefined || d > SNAP_DETAIL || opts.preview || opts.resolution) return s;
  // only when something would melt at the finest detail allowed: a prop whose near model is empty too (a table, a
  // bench) is not sculpted again three times for nothing
  const most = Math.min(1, d / 0.38);
  const { all, lo, hi } = restShapes(fig, {});
  const nearCell = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / (baseResolution(fig) * most);
  if (!all.some((p) => melts(p.part, nearCell, fig))) return s;
  let tried = d;
  for (const cells of [2.6, 3.4, Infinity]) {
    const finer = skinDetail(fig, d, most, cells);
    if (finer <= tried) continue;
    tried = finer;
    const again = sculptAt(fig, { ...opts, detail: finer, seams: opts.seams ?? 'snap' });
    if (again.indices.length) return again;
  }
  return s;
}

function sculptAt(fig: Figure, opts: SculptOptions): Sculpt {
  const { all, lo, hi, rest } = restShapes(fig, opts);
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const cell = span / (opts.resolution ?? baseResolution(fig) * (opts.detail ?? 1));
  const melted = opts.preview ? all : all.filter((s) => melts(s.part, cell, fig));
  if (opts.preview) for (const s of melted) s.grow = Math.max(0, (cell * 1.6 - Math.min(...s.part.size)) / 2);
  const meltedNames = new Set(melted.map((s) => s.part.name));
  const separate = fig.parts.filter((p) => !meltedNames.has(p.name)).map((p) => p.name);
  const pad = 3;
  const org: Vec3 = [lo[0] - pad * cell, lo[1] - pad * cell, lo[2] - pad * cell];
  const nx = Math.ceil((hi[0] - lo[0]) / cell) + pad * 2 + 1;
  const ny = Math.ceil((hi[1] - lo[1]) / cell) + pad * 2 + 1;
  const nz = Math.ceil((hi[2] - lo[2]) / cell) + pad * 2 + 1;
  const field = new Float32Array(nx * ny * nz).fill(1e3);
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);

  const local = (s: Shape, x: number, y: number, z: number): number => {
    const dx = x - s.o[0], dy = y - s.o[1], dz = z - s.o[2];
    const R = s.Rt;
    return s.sdf(R[0] * dx + R[1] * dy + R[2] * dz, R[3] * dx + R[4] * dy + R[5] * dz, R[6] * dx + R[7] * dy + R[8] * dz) - s.grow;
  };
  const box = (l: Vec3, h: Vec3, margin: number) => {
    const i0 = Math.max(0, Math.floor((l[0] - margin - org[0]) / cell)), i1 = Math.min(nx - 1, Math.ceil((h[0] + margin - org[0]) / cell));
    const j0 = Math.max(0, Math.floor((l[1] - margin - org[1]) / cell)), j1 = Math.min(ny - 1, Math.ceil((h[1] + margin - org[1]) / cell));
    const k0 = Math.max(0, Math.floor((l[2] - margin - org[2]) / cell)), k1 = Math.min(nz - 1, Math.ceil((h[2] + margin - org[2]) / cell));
    return { i0, i1, j0, j1, k0, k1 };
  };

  // 1. plain union of every melted solid, each evaluated only around itself
  for (const s of melted) {
    const b = box(s.lo, s.hi, cell * 3);
    for (let k = b.k0; k <= b.k1; k++)
      for (let j = b.j0; j <= b.j1; j++)
        for (let i = b.i0; i <= b.i1; i++) {
          const d = local(s, org[0] + i * cell, org[1] + j * cell, org[2] + k * cell);
          const n = at(i, j, k);
          if (d < field[n]) field[n] = d;
        }
  }
  // 2. fillets where a part meets its parent, fading out away from the joint between them
  const byName = new Map(melted.map((s) => [s.part.name, s]));
  const blends: Array<{ a: Shape; b: Shape; J: Vec3; k: number; R: number; Rw: number }> = [];
  const H = fig.heightM;
  const organic = fig.rig !== 'prop';
  for (const c of melted) {
    const pa = c.part.parent ? byName.get(c.part.parent) : undefined;
    if (!pa) continue;
    const thin = Math.min(Math.min(...c.part.size), Math.min(...pa.part.size));
    const kb = c.part.blend ?? 1;
    if (kb <= 0) continue;
    const k = clamp(thin * (organic ? 0.45 : 0.2), cell * 1.2, H * (organic ? 0.07 : 0.03)) * kb;
    const J = rest.get(c.part.name)!.T;
    // the fillet reaches a little past the joint; skin is shared over a smaller ball (about half the limb's
    // thickness from the joint), or a raised arm would drag the side of the body up with it
    blends.push({ a: pa, b: c, J, k, R: Math.max(k * 2.2, thin * 0.8), Rw: Math.max(cell * 1.5, Math.min(c.part.size[0], c.part.size[2]) * 1.05) });
  }
  for (const bl of blends) {
    const b = box([bl.J[0] - bl.R, bl.J[1] - bl.R, bl.J[2] - bl.R], [bl.J[0] + bl.R, bl.J[1] + bl.R, bl.J[2] + bl.R], cell);
    for (let k = b.k0; k <= b.k1; k++)
      for (let j = b.j0; j <= b.j1; j++)
        for (let i = b.i0; i <= b.i1; i++) {
          const x = org[0] + i * cell, y = org[1] + j * cell, z = org[2] + k * cell;
          const r = len3(x - bl.J[0], y - bl.J[1], z - bl.J[2]);
          if (r >= bl.R) continue;
          const fade = 1 - r / bl.R;
          const d = smin(local(bl.a, x, y, z), local(bl.b, x, y, z), bl.k * fade * fade * (3 - 2 * fade));
          const n = at(i, j, k);
          if (d < field[n]) field[n] = d;
        }
  }

  // the field between grid points, by trilinear interpolation (cheap, and smooth enough to shade by)
  const sample = (x: number, y: number, z: number): number => {
    const fx = clamp((x - org[0]) / cell, 0, nx - 1.001), fy = clamp((y - org[1]) / cell, 0, ny - 1.001), fz = clamp((z - org[2]) / cell, 0, nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    const tx = fx - i, ty = fy - j, tz = fz - k;
    const b = i + nx * (j + ny * k), sy = nx, sz = nx * ny;
    const c000 = field[b], c100 = field[b + 1], c010 = field[b + sy], c110 = field[b + sy + 1];
    const c001 = field[b + sz], c101 = field[b + sz + 1], c011 = field[b + sz + sy], c111 = field[b + sz + sy + 1];
    const x00 = c000 + (c100 - c000) * tx, x10 = c010 + (c110 - c010) * tx;
    const x01 = c001 + (c101 - c001) * tx, x11 = c011 + (c111 - c011) * tx;
    const y0 = x00 + (x10 - x00) * ty, y1 = x01 + (x11 - x01) * ty;
    return y0 + (y1 - y0) * tz;
  };

  // 3. surface nets: a vertex in every cell the surface crosses, a quad across every crossed grid edge
  const cellVert = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cv = (i: number, j: number, k: number) => i + (nx - 1) * (j + (ny - 1) * k);
  const pos: number[] = [];
  const CORNERS: Vec3[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const EDGES: Array<[number, number]> = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const vals = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const v = field[at(i + CORNERS[c][0], j + CORNERS[c][1], k + CORNERS[c][2])];
          vals[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, cnt = 0;
        for (const [a, b] of EDGES) {
          if ((vals[a] < 0) === (vals[b] < 0)) continue;
          const t = vals[a] / (vals[a] - vals[b]);
          sx += CORNERS[a][0] + (CORNERS[b][0] - CORNERS[a][0]) * t;
          sy += CORNERS[a][1] + (CORNERS[b][1] - CORNERS[a][1]) * t;
          sz += CORNERS[a][2] + (CORNERS[b][2] - CORNERS[a][2]) * t;
          cnt++;
        }
        cellVert[cv(i, j, k)] = pos.length / 3;
        pos.push(org[0] + (i + sx / cnt) * cell, org[1] + (j + sy / cnt) * cell, org[2] + (k + sz / cnt) * cell);
      }
  const tris: number[] = [];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) tris.push(a, c, b, a, d, c);
    else tris.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const v0 = field[at(i, j, k)];
        const inside = v0 < 0;
        // edge along +x from (i,j,k): cells around it differ in j and k
        if (i < nx - 1 && inside !== field[at(i + 1, j, k)] < 0)
          quad(cellVert[cv(i, j - 1, k - 1)], cellVert[cv(i, j, k - 1)], cellVert[cv(i, j, k)], cellVert[cv(i, j - 1, k)], !inside);
        if (j < ny - 1 && inside !== field[at(i, j + 1, k)] < 0)
          quad(cellVert[cv(i - 1, j, k - 1)], cellVert[cv(i - 1, j, k)], cellVert[cv(i, j, k)], cellVert[cv(i, j, k - 1)], !inside);
        if (k < nz - 1 && inside !== field[at(i, j, k + 1)] < 0)
          quad(cellVert[cv(i - 1, j - 1, k)], cellVert[cv(i, j - 1, k)], cellVert[cv(i, j, k)], cellVert[cv(i - 1, j, k)], !inside);
      }

  // 4. pull each vertex onto the surface, take its normal from the field, and colour and weight it by part
  const nv = pos.length / 3;
  const positions = new Float32Array(pos);
  const normals = new Float32Array(nv * 3);
  const colors = new Float32Array(nv * 3);
  const skinIndex = new Uint16Array(nv * 4);
  const skinWeight = new Float32Array(nv * 4);
  // parts of one colour (an arm and its forearm, a tree's leaf balls) count as one: no seam between them
  const owner = new Int32Array(nv);
  // and the part each vertex lies on (index into melted)
  const ownPart = new Int32Array(nv);
  const groups: Array<{ rgb: Vec3; parts: Shape[] }> = [];
  const groupOf = new Map<Shape, number>();
  for (const s2 of melted) {
    let g = groups.findIndex((x) => x.rgb[0] === s2.rgb[0] && x.rgb[1] === s2.rgb[1] && x.rgb[2] === s2.rgb[2]);
    if (g < 0) g = groups.push({ rgb: s2.rgb, parts: [] }) - 1;
    groups[g].parts.push(s2);
    groupOf.set(s2, g);
  }
  const bones = fig.parts.map((p) => p.name);
  const boneOf = new Map(bones.map((n, i) => [n, i]));
  const e = cell * 0.75;
  const grad = (x: number, y: number, z: number): Vec3 => {
    const gx = sample(x + e, y, z) - sample(x - e, y, z);
    const gy = sample(x, y + e, z) - sample(x, y - e, z);
    const gz = sample(x, y, z + e) - sample(x, y, z - e);
    const l = len3(gx, gy, gz) || 1;
    return [gx / l, gy / l, gz / l];
  };
  for (let v = 0; v < nv; v++) {
    let x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const g0 = grad(x, y, z);
    const step = clamp(sample(x, y, z), -cell * 0.5, cell * 0.5);
    x -= g0[0] * step, y -= g0[1] * step, z -= g0[2] * step;
    positions[v * 3] = x, positions[v * 3 + 1] = y, positions[v * 3 + 2] = z;
    normals.set(grad(x, y, z), v * 3);
    // the part the vertex lies on gives its colour; a parent or child sharing the joint nearby shares the weight
    let own = melted[0];
    let ownD = Infinity;
    const m = cell * 4;
    for (const s2 of melted) {
      if (x < s2.lo[0] - m || x > s2.hi[0] + m || y < s2.lo[1] - m || y > s2.hi[1] + m || z < s2.lo[2] - m || z > s2.hi[2] + m) continue;
      const d = local(s2, x, y, z);
      if (d < ownD) {
        ownD = d;
        own = s2;
      }
    }
    // colour: exactly the nearest part's (no blending: a shirt stops where the sleeve meets the skin); the seams
    // between parts are cut cleanly through the triangles below
    colors.set(own.rgb, v * 3);
    owner[v] = groupOf.get(own)!;
    ownPart[v] = melted.indexOf(own);
    const ws: Array<[number, number]> = [[boneOf.get(own.part.name)!, 1]];
    for (const bl of blends) {
      if (bl.a !== own && bl.b !== own) continue;
      const other = bl.a === own ? bl.b : bl.a;
      const r = len3(x - bl.J[0], y - bl.J[1], z - bl.J[2]);
      if (r >= bl.Rw) continue;
      const dOther = local(other, x, y, z) - ownD;
      const fall = 1 - r / bl.Rw;
      const w = fall * fall * Math.exp(-Math.max(0, dOther) / Math.max(bl.k * 0.5, cell));
      ws.push([boneOf.get(other.part.name)!, w]);
    }
    ws.sort((a, b) => b[1] - a[1]);
    const top = ws.slice(0, 4);
    const sum = top.reduce((s, [, w]) => s + w, 0);
    top.forEach(([bi, w], slot) => {
      skinIndex[v * 4 + slot] = bi;
      skinWeight[v * 4 + slot] = w / sum;
    });
  }
  // 5. hard colour seams: specks of a colour one or two vertices big go to the colour round them, then each
  // triangle that spans parts is cut where the parts are equally near (or, on coarse models, takes one colour)
  const groupDist = (x: number, y: number, z: number, g: number): number => {
    let d = Infinity;
    for (const s2 of groups[g].parts) {
      // a solid is no nearer than its bounding box: skip the ones whose box is already further than the best
      const bx = Math.max(s2.lo[0] - x, 0, x - s2.hi[0]), by = Math.max(s2.lo[1] - y, 0, y - s2.hi[1]), bz = Math.max(s2.lo[2] - z, 0, z - s2.hi[2]);
      if (bx * bx + by * by + bz * bz >= d * d && d < Infinity) continue;
      d = Math.min(d, local(s2, x, y, z));
    }
    return d;
  };
  // which parts hang off each part, at any depth (a skirt off the hips, a vest off a shirt): they cover it
  const below = melted.map((s2) => {
    const set = new Set<number>();
    melted.forEach((c, ci) => {
      for (let q = c.part.parent; q; q = fig.parts.find((x) => x.name === q)?.parent)
        if (q === s2.part.name) {
          set.add(ci);
          break;
        }
    });
    return set;
  });
  // the surface each vertex stands for (a third of the triangles round it)
  const area = new Float32Array(nv);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const wx = positions[c] - positions[a], wy = positions[c + 1] - positions[a + 1], wz = positions[c + 2] - positions[a + 2];
    const A = len3(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 6;
    area[tris[t]] += A, area[tris[t + 1]] += A, area[tris[t + 2]] += A;
  }
  dropSpecks(nv, tris, owner, (v, g) => groupDist(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2], g), {
    area,
    maxArea: SLIVER_AREA * H * H,
    margin: Math.max(cell * 0.75, SLIVER_PROUD * H),
    covers: (v, u) => below[ownPart[v]].has(ownPart[u]),
  });
  for (let v = 0; v < nv; v++) colors.set(groups[owner[v]].rgb, v * 3);
  const mesh = { positions, normals, colors, skinIndex, skinWeight, indices: tris };
  const rgb = groups.map((g) => g.rgb);
  const snap = (opts.seams ?? ((opts.detail ?? 1) <= SNAP_DETAIL ? 'snap' : 'cut')) === 'snap';
  if (snap) return { ...snapSeams(mesh, owner, rgb), hull: new Uint32Array(tris), bones, separate, cell };
  // colours too alike to tell apart (a tree's leaf clumps in shades of one green) are cut as one, and the seam
  // between them snapped to whole triangles: nobody sees it zig-zag, and it adds no triangles
  const kin = groups.map((_, i) => i);
  const lab = rgb.map(oklab);
  for (let i = 0; i < kin.length; i++)
    for (let j = 0; j < i; j++)
      // measured against the group's first colour, never chained: five greens each a step apart are not one shade
      if (kin[i] === i && kin[j] === j && len3(lab[i][0] - lab[j][0], lab[i][1] - lab[j][1], lab[i][2] - lab[j][2]) < KIN) kin[i] = j;
  if (kin.every((k, i) => k === i)) return { ...cutSeams(mesh, owner, groupDist, rgb, cell * SEAM_WELD), hull: new Uint32Array(tris), bones, separate, cell };
  const ownerKin = owner.map((g) => kin[g]);
  const kinDist = (x: number, y: number, z: number, k: number) => {
    let d = Infinity;
    for (let g = 0; g < kin.length; g++) if (kin[g] === k) d = Math.min(d, groupDist(x, y, z, g));
    return d;
  };
  const cut = cutSeams(mesh, ownerKin, kinDist, rgb, cell * SEAM_WELD);
  return { ...splitKin(cut, nv, owner, rgb), hull: new Uint32Array(tris), bones, separate, cell };
}

/** Perceptual (OKLab) coordinates of a linear RGB colour. */
function oklab([r, g, b]: Vec3): Vec3 {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/**
 * After cutting alike colours as one: give every triangle a single one of its colours (that of the smallest part
 * among its own corners, as snapSeams does), copying a corner that has another. `owner[v]` is the colour of each
 * of the first `nv0` vertices (the skin's own); the cut points have none yet and take their first triangle's.
 */
export function splitKin(m: Omit<Sculpt, 'bones' | 'separate' | 'cell'>, nv0: number, owner: Int32Array, rgb: Vec3[]): Omit<Sculpt, 'bones' | 'separate' | 'cell'> {
  const G = rgb.length;
  const nv1 = m.positions.length / 3;
  const size = new Int32Array(G);
  for (let v = 0; v < nv0; v++) size[owner[v]]++;
  const col = new Int32Array(nv1).fill(-1);
  col.set(owner.subarray(0, nv0));
  const extra: number[] = [];
  const copies = new Map<number, number>();
  const out = new Uint32Array(m.indices);
  for (let t = 0; t < out.length; t += 3) {
    let g = -1;
    for (let k = 0; k < 3; k++) {
      const v = out[t + k];
      if (v >= nv0) continue;
      const c = owner[v];
      if (g < 0 || size[c] < size[g] || (size[c] === size[g] && c < g)) g = c;
    }
    if (g < 0) g = col[out[t]] >= 0 ? col[out[t]] : 0;
    for (let k = 0; k < 3; k++) {
      const v = out[t + k];
      if (col[v] === g) continue;
      if (col[v] < 0) {
        col[v] = g;
        continue;
      }
      const key = v * G + g;
      let c = copies.get(key);
      if (c === undefined) {
        c = nv1 + extra.length / 2;
        extra.push(v, g);
        copies.set(key, c);
      }
      out[t + k] = c;
    }
  }
  const nv = nv1 + extra.length / 2;
  const grow = <T extends Float32Array | Uint16Array>(a: T, n: number, make: (len: number) => T): T => {
    const r = make(nv * n);
    r.set(a);
    for (let i = 0; i < extra.length; i += 2) r.set(a.subarray(extra[i] * n, extra[i] * n + n), (nv1 + i / 2) * n);
    return r;
  };
  const positions = grow(m.positions, 3, (n) => new Float32Array(n)), normals = grow(m.normals, 3, (n) => new Float32Array(n));
  const colors = grow(m.colors, 3, (n) => new Float32Array(n));
  const skinIndex = grow(m.skinIndex, 4, (n) => new Uint16Array(n)), skinWeight = grow(m.skinWeight, 4, (n) => new Float32Array(n));
  for (let v = 0; v < nv1; v++) if (col[v] >= 0) colors.set(rgb[col[v]], v * 3);
  for (let i = 0; i < extra.length; i += 2) colors.set(rgb[extra[i + 1]], (nv1 + i / 2) * 3);
  return { positions, normals, colors, skinIndex, skinWeight, indices: out };
}

/** Give each patch of a colour only one or two vertices big (a speck where two parts are about equally near) to
 *  a colour beside it; `dist(v, c)` is vertex v's distance to colour c. Changes `owner` in place.
 *  `sliver`: also give a bigger patch (up to `maxArea` of surface, `area` per vertex) to a colour beside it when
 *  that colour is nowhere more than `margin` further than the patch's own, and all of it round the patch lies on
 *  parts that cover the patch's (`covers(v, u)`: vertex u's part hangs off vertex v's): a part only just poking
 *  through the one over it (the corners of a box of hips through a skirt) showed as a row of ragged scraps rather
 *  than as a part. (A shirt showing in a band between a vest over it and the hips under it stays.) */
export function dropSpecks(
  nv: number,
  tris: ArrayLike<number>,
  owner: Int32Array,
  dist: (v: number, c: number) => number,
  sliver?: { area: Float32Array; maxArea: number; margin: number; covers: (v: number, u: number) => boolean },
): void {
  // neighbours of each vertex (compressed rows; an edge is listed once from each triangle beside it)
  const deg = new Int32Array(nv + 1);
  for (let t = 0; t < tris.length; t++) deg[tris[t] + 1] += 2;
  for (let v = 0; v < nv; v++) deg[v + 1] += deg[v];
  const fill = deg.slice(0, nv);
  const adj = new Int32Array(deg[nv]);
  for (let t = 0; t < tris.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const a = tris[t + e], b = tris[t + ((e + 1) % 3)];
      adj[fill[a]++] = b;
      adj[fill[b]++] = a;
    }
  // (a search stops once the patch is too big to matter, so it marks what it visited with its own stamp: a vertex
  // seen by one search must not look like the edge of the next one's patch)
  const stamp = new Int32Array(nv).fill(-1);
  // patches already weighed and kept as they are
  const kept = new Uint8Array(nv);
  const patch: number[] = [];
  for (let v = 0; v < nv; v++) {
    if (kept[v]) continue;
    // only vertices beside another colour can be in a speck
    let edge = false;
    for (let i = deg[v]; i < deg[v + 1] && !edge; i++) edge = owner[adj[i]] !== owner[v];
    if (!edge) continue;
    patch.length = 0;
    patch.push(v);
    stamp[v] = v;
    let size = sliver ? sliver.area[v] : 0;
    const big = () => patch.length > 2 && (!sliver || size > sliver.maxArea);
    for (let p = 0; p < patch.length && !big(); p++)
      for (let i = deg[patch[p]]; i < deg[patch[p] + 1] && !big(); i++) {
        const u = adj[i];
        if (stamp[u] !== v && owner[u] === owner[v]) {
          stamp[u] = v;
          patch.push(u);
          if (sliver) size += sliver.area[u];
        }
      }
    if (big()) continue;
    const was = owner[v];
    if (patch.length <= 2) {
      // each goes to the nearest of the colours beside it (not the most common: then every other colour it
      // borders is further than its own, and the cuts beside it fall where they should)
      for (const q of patch) {
        let best = -1, bestD = Infinity;
        for (let i = deg[q]; i < deg[q + 1]; i++) {
          const c = owner[adj[i]];
          if (c === was || c === best) continue;
          const d = dist(q, c);
          if (d < bestD) (bestD = d), (best = c);
        }
        if (best >= 0) owner[q] = best;
      }
      continue;
    }
    // a bigger patch goes whole to the covering colour beside it that is nearest all over it, if near enough
    const round: number[] = [], open: number[] = [];
    for (const q of patch)
      for (let i = deg[q]; i < deg[q + 1]; i++) {
        const u = adj[i], c = owner[u];
        if (c === was || open.includes(c)) continue;
        if (!sliver!.covers(q, u)) open.push(c);
        else if (!round.includes(c)) round.push(c);
      }
    for (const c of open) if (round.includes(c)) round.splice(round.indexOf(c), 1);
    let best = -1, bestM = sliver!.margin;
    for (const c of round) {
      let m = -Infinity;
      for (const q of patch) {
        m = Math.max(m, dist(q, c) - dist(q, was));
        if (m >= bestM) break;
      }
      if (m < bestM) (bestM = m), (best = c);
    }
    if (best >= 0) for (const q of patch) owner[q] = best;
    else for (const q of patch) kept[q] = 1;
  }
}

/**
 * Coarse models: give every triangle on a seam a single colour instead of cutting it, so no triangles are added;
 * a corner of another colour gets a copy in the triangle's colour. The triangle takes the colour of the smaller
 * part (fewer vertices) among its corners: a thin belt or a hand stays visible, and along a seam only the bigger
 * part's corners need copies, not the corners on both sides.
 */
export function snapSeams(m: Mesh, owner: Int32Array, rgb: Vec3[]): Omit<Sculpt, 'bones' | 'separate' | 'cell'> {
  const nv0 = m.positions.length / 3;
  const G = rgb.length;
  const size = new Int32Array(G);
  for (let v = 0; v < nv0; v++) size[owner[v]]++;
  const extra: number[] = [];
  const copies = new Map<number, number>();
  const out = new Uint32Array(m.indices.length);
  for (let t = 0; t < m.indices.length; t += 3) {
    const v = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const o = v.map((i) => owner[i]);
    let g = o[0];
    for (const c of o) if (size[c] < size[g] || (size[c] === size[g] && c < g)) g = c;
    for (let k = 0; k < 3; k++) {
      if (o[k] === g) {
        out[t + k] = v[k];
        continue;
      }
      const key = v[k] * G + g;
      let c = copies.get(key);
      if (c === undefined) {
        c = nv0 + extra.length;
        extra.push(v[k]);
        copies.set(key, c);
      }
      out[t + k] = c;
    }
  }
  const nv = nv0 + extra.length;
  const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), colors = new Float32Array(nv * 3);
  const skinIndex = new Uint16Array(nv * 4), skinWeight = new Float32Array(nv * 4);
  positions.set(m.positions), normals.set(m.normals), colors.set(m.colors), skinIndex.set(m.skinIndex), skinWeight.set(m.skinWeight);
  for (const [key, c] of copies) {
    const v = Math.floor(key / G), g = key % G;
    positions.set(m.positions.subarray(v * 3, v * 3 + 3), c * 3);
    normals.set(m.normals.subarray(v * 3, v * 3 + 3), c * 3);
    colors.set(rgb[g], c * 3);
    skinIndex.set(m.skinIndex.subarray(v * 4, v * 4 + 4), c * 4);
    skinWeight.set(m.skinWeight.subarray(v * 4, v * 4 + 4), c * 4);
  }
  return { positions, normals, colors, skinIndex, skinWeight, indices: out };
}

interface Mesh {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
  indices: ArrayLike<number>;
}

/**
 * Cut every triangle that spans parts along the line where its parts are equally near, so each part's colour ends
 * in a clean edge instead of fading across the triangle (vertex colours blend over a whole grid cell, which
 * smeared a green shirt into the skin and the trousers). Points on a cut are shared by the triangles on both
 * sides (one copy per colour, same position, normal and skin), so the surface stays closed and bends as before.
 * `owner[v]` is the colour (part, or group of same-coloured parts) vertex v lies on, `dist(x, y, z, c)` the
 * distance from a point to that colour's solids, and `rgb[c]` the colour. `weld`: a cut that comes within this
 * distance of a corner goes through that corner instead (the corner moved onto it), which saves the new points
 * and the sliver of triangle beside it.
 */
export function cutSeams(
  m: Mesh,
  owner: Int32Array,
  dist: (x: number, y: number, z: number, part: number) => number,
  rgb: Vec3[],
  weld = 0,
): Omit<Sculpt, 'bones' | 'separate' | 'cell'> {
  const nv0 = m.positions.length / 3;
  const G = rgb.length;
  const pos: number[] = [], nor: number[] = [], col: number[] = [], si: number[] = [], sw: number[] = [];
  const out: number[] = [];
  // new points: position, normal and skin (up to 8 bone, weight pairs) before they are copied once per colour
  const pp: number[] = [], pn: number[] = [];
  const pskin: Array<number[]> = [];
  const copies = new Map<number, number>();
  const pointOf = new Map<number, number>();
  // a cut that falls within `weld` of a corner goes through the corner itself: its point is the corner (one point
  // for every cut beside that corner), and the sliver of a triangle it would have left is dropped
  const cornerPoint = new Map<number, number>();
  const cornerOf = new Map<number, number>();
  const moveTo = new Map<number, number[]>();
  /** The new point each seam vertex is a copy of (by index past the skin's own vertices). */
  const pointAt: number[] = [];
  /** Skin of a corner as [bone, weight, ...]. */
  const skinOf = (v: number): number[] => {
    const r: number[] = [];
    for (let k = 0; k < 4; k++) if (m.skinWeight[v * 4 + k] > 0) r.push(m.skinIndex[v * 4 + k], m.skinWeight[v * 4 + k]);
    return r;
  };
  const mixSkin = (list: Array<[number[], number]>): number[] => {
    const r: number[] = [];
    for (const [sk, k] of list)
      for (let i = 0; i < sk.length; i += 2) {
        let j = 0;
        while (j < r.length && r[j] !== sk[i]) j += 2;
        if (j < r.length) r[j + 1] += sk[i + 1] * k;
        else r.push(sk[i], sk[i + 1] * k);
      }
    return r;
  };
  const addPoint = (p: Vec3, n: Vec3, skin: number[]): number => {
    const l = len3(n[0], n[1], n[2]) || 1;
    pp.push(p[0], p[1], p[2]);
    pn.push(n[0] / l, n[1] / l, n[2] / l);
    pskin.push(skin);
    return pskin.length - 1;
  };
  /** A new point as a vertex in one colour. */
  const copy = (pt: number, part: number): number => {
    const corner = cornerOf.get(pt);
    if (corner !== undefined && owner[corner] === part) return corner;
    const key = pt * G + part;
    const hit = copies.get(key);
    if (hit !== undefined) return hit;
    const v = nv0 + pos.length / 3;
    pos.push(pp[pt * 3], pp[pt * 3 + 1], pp[pt * 3 + 2]);
    nor.push(pn[pt * 3], pn[pt * 3 + 1], pn[pt * 3 + 2]);
    col.push(rgb[part][0], rgb[part][1], rgb[part][2]);
    // the four heaviest bones, renormalised
    const sk = pskin[pt];
    const order: number[] = [];
    for (let i = 0; i < sk.length; i += 2) order.push(i);
    order.sort((x, y) => sk[y + 1] - sk[x + 1]);
    let sum = 0;
    for (let k = 0; k < 4 && k < order.length; k++) sum += sk[order[k] + 1];
    for (let k = 0; k < 4; k++) {
      si.push(k < order.length ? sk[order[k]] : 0);
      sw.push(k < order.length ? sk[order[k] + 1] / (sum || 1) : 0);
    }
    copies.set(key, v);
    pointAt[v - nv0] = pt;
    return v;
  };
  const P = m.positions, Nn = m.normals;
  /** The point on edge a-b where a's colour and b's colour are equally near (shared by both triangles on the edge). */
  const crossing = (a: number, b: number): number => {
    const key = a < b ? a * nv0 + b : b * nv0 + a;
    const hit = pointOf.get(key);
    if (hit !== undefined) return hit;
    const A = owner[a], B = owner[b];
    // g = (distance to A) - (distance to B): below zero at a, above at b. It is searched for along the edge
    // rather than interpolated between the corners: where one part sits barely proud of another (a sash on a
    // vest) g hardly changes on one side and climbs fast on the other, so interpolating put every cut beside
    // the inner corners and the seam followed the grid in steps
    const g = (t: number): number => {
      const x = P[a * 3] + (P[b * 3] - P[a * 3]) * t, y = P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t, z = P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t;
      return dist(x, y, z, A) - dist(x, y, z, B);
    };
    let lo = 0, hi = 1, glo = g(0), ghi = g(1);
    // (a corner given to the colour round it as a speck can be nearer the other colour at both ends: then the
    // cut hugs that corner)
    let t = glo >= 0 ? 0 : 1;
    if (glo < 0 && ghi > 0) {
      for (let i = 0; i < 5; i++) {
        const mid = (lo + hi) / 2, gm = g(mid);
        if (gm < 0) (lo = mid), (glo = gm);
        else (hi = mid), (ghi = gm);
      }
      t = lo + ((hi - lo) * glo) / (glo - ghi);
    }
    const len = len3(P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]);
    if (Math.min(t, 1 - t) * len < weld) {
      const c = t < 0.5 ? a : b;
      // the corner moves onto the cuts it takes (to where they are on average: on a straight seam, on the seam)
      const acc = moveTo.get(c) ?? moveTo.set(c, [0, 0, 0, 0]).get(c)!;
      for (let k = 0; k < 3; k++) acc[k] += P[a * 3 + k] + (P[b * 3 + k] - P[a * 3 + k]) * t;
      acc[3]++;
      let pt = cornerPoint.get(c);
      if (pt === undefined) {
        pt = addPoint([P[c * 3], P[c * 3 + 1], P[c * 3 + 2]], [Nn[c * 3], Nn[c * 3 + 1], Nn[c * 3 + 2]], skinOf(c));
        cornerPoint.set(c, pt);
        cornerOf.set(pt, c);
      }
      pointOf.set(key, pt);
      return pt;
    }
    t = clamp(t, 0.04, 0.96);
    const lerp = (arr: Float32Array, k: number) => arr[a * 3 + k] + (arr[b * 3 + k] - arr[a * 3 + k]) * t;
    const pt = addPoint([lerp(P, 0), lerp(P, 1), lerp(P, 2)], [lerp(Nn, 0), lerp(Nn, 1), lerp(Nn, 2)], mixSkin([[skinOf(a), 1 - t], [skinOf(b), t]]));
    pointOf.set(key, pt);
    return pt;
  };
  /** Fan a convex polygon (in winding order) into triangles, skipping a point that is the same as the one before
   *  it (a cut welded to a corner beside it). */
  const where = (v: number) => (v < nv0 ? v : cornerOf.get(pointAt[v - nv0]) ?? -1 - v);
  const fan = (poly: number[]) => {
    const keep = poly.filter((v, i) => where(v) !== where(poly[(i + poly.length - 1) % poly.length]));
    for (let k = 1; k + 1 < keep.length; k++) out.push(keep[0], keep[k], keep[k + 1]);
  };
  for (let t = 0; t < m.indices.length; t += 3) {
    const i0 = m.indices[t], i1 = m.indices[t + 1], i2 = m.indices[t + 2];
    if (owner[i0] === owner[i1] && owner[i1] === owner[i2]) {
      out.push(i0, i1, i2);
      continue;
    }
    const v = [i0, i1, i2];
    const o = [owner[i0], owner[i1], owner[i2]];
    if (o[0] !== o[1] && o[1] !== o[2] && o[0] !== o[2]) {
      // three parts meet: each corner keeps the quarter between its two cuts and the point where all three are
      // equally near (found on a fine grid over the triangle; the middle of the cuts bent the seams into notches)
      const x = [crossing(v[0], v[1]), crossing(v[1], v[2]), crossing(v[2], v[0])];
      let bw = [1 / 3, 1 / 3, 1 / 3], spread = Infinity;
      const N = 12;
      for (let i = 1; i < N; i++)
        for (let j = 1; i + j < N; j++) {
          const w = [i / N, j / N, (N - i - j) / N];
          const at = [0, 1, 2].map((k) => P[v[0] * 3 + k] * w[0] + P[v[1] * 3 + k] * w[1] + P[v[2] * 3 + k] * w[2]);
          const d = o.map((c) => dist(at[0], at[1], at[2], c));
          const sp = Math.max(d[0], d[1], d[2]) - Math.min(d[0], d[1], d[2]);
          if (sp < spread) (spread = sp), (bw = w);
        }
      const bary = (arr: Float32Array, k: number) => arr[v[0] * 3 + k] * bw[0] + arr[v[1] * 3 + k] * bw[1] + arr[v[2] * 3 + k] * bw[2];
      const mid = addPoint([bary(P, 0), bary(P, 1), bary(P, 2)], [bary(Nn, 0), bary(Nn, 1), bary(Nn, 2)], mixSkin(v.map((c, k) => [skinOf(c), bw[k]] as [number[], number])));
      for (let k = 0; k < 3; k++) fan([v[k], copy(x[k], o[k]), copy(mid, o[k]), copy(x[(k + 2) % 3], o[k])]);
      continue;
    }
    // two parts: walk the corners in order, putting the cut points between corners of different parts, and
    // split the ring into the run of each part
    const ring: Array<{ pt: number; part: number; corner: boolean }> = [];
    for (let k = 0; k < 3; k++) {
      ring.push({ pt: v[k], part: o[k], corner: true });
      const n = (k + 1) % 3;
      if (o[k] !== o[n]) ring.push({ pt: crossing(v[k], v[n]), part: -1, corner: false });
    }
    // rotate so the ring starts on a cut point
    const start = ring.findIndex((r) => !r.corner);
    const rot = [...ring.slice(start), ...ring.slice(0, start)];
    const second = rot.findIndex((r, i) => i > 0 && !r.corner);
    const runs = [rot.slice(0, second + 1), [...rot.slice(second), rot[0]]];
    for (const run of runs) {
      const part = run.find((r) => r.corner)!.part;
      fan(run.map((r) => (r.corner ? r.pt : copy(r.pt, part))));
    }
  }
  const nv = nv0 + pos.length / 3;
  const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), colors = new Float32Array(nv * 3);
  const skinIndex = new Uint16Array(nv * 4), skinWeight = new Float32Array(nv * 4);
  positions.set(m.positions), positions.set(pos, nv0 * 3);
  normals.set(m.normals), normals.set(nor, nv0 * 3);
  colors.set(m.colors), colors.set(col, nv0 * 3);
  skinIndex.set(m.skinIndex), skinIndex.set(si, nv0 * 4);
  skinWeight.set(m.skinWeight), skinWeight.set(sw, nv0 * 4);
  for (const [c, acc] of moveTo) for (let k = 0; k < 3; k++) positions[c * 3 + k] = acc[k] / acc[3];
  for (const [key, v] of copies) {
    const c = cornerOf.get(Math.floor(key / G));
    if (c !== undefined) positions.set(positions.subarray(c * 3, c * 3 + 3), v * 3);
  }
  return { positions, normals, colors, skinIndex, skinWeight, indices: new Uint32Array(out) };
}
