/**
 * Structure anchors (design §1.9): the same FigAnchor records a figure has, derived from a structure's data. A
 * structure has no parts with joint frames, so here `u` is the point itself in structure-local metres (before the
 * entity's yaw and scale), `n` a structure-local direction, and `on` the mover that carries the point ('' when it
 * is fixed): 'door', 'door_1', 'window_0', or a joint's id.
 *
 *  - a hinge joint: `hinge` at its pivot, `ax` the axis of its unit axis's largest component, `range` its amount in
 *    degrees, and a `grip` on the free edge of the parts that move with it;
 *  - a drawn door: `hinge`, `grip` and `inside` (the doorway), the hinge side by the one rule the renderer swings
 *    the door by (`doorHinge` below);
 *  - a window: `hinge` and `grip`;
 *  - slide, spin and light joints: `slider` (travel = amount, metres) with a grip, `spinner`, `light`; stretch and
 *    shrink joints none (they are reached by joint name);
 *  - every structure: `base` at its footprint centre on the ground and one `top`, the upper face of its highest
 *    broad part (a quarter of the footprint or more: the store's roof slab, not its parapet), else the top centre
 *    of its bounds; a flat roof is a `stand` too.
 *
 * Structures get props here too (thingProps): from their parts' crayon materials.
 */
import type { Vec3 } from '../types';
import { DEG, rotateY } from '../engine/math';
import { ANCHORS_VERSION, hashAnchors, resolveIn, signature, type AnchorSet, type AnchorType, type FieldClass, type FigAnchor, type ResolveOpts, type Resolved } from '../figure/anchors';
import { canonicalCompare, sideOf } from '../figure/kinds';
import { partSpan } from './collide';
import { doorMover, doorParts, windowParts } from './joints';
import { WINDOW_SASH } from './openings';
import type { DecalPart, Joint, MaterialName, Part, Structure } from './types';
import { DENSITY, sizeClass, sortFlags, type Flag, type Material, type Props } from '../props/schema';

/** How far a door opens, radians (the renderer swings it this far). */
export const DOOR_OPEN = 1.8;
/** How far a window's sashes open, radians. */
export const SASH_OPEN = 1.75;
/** How far a decal stands off its wall (geometry.ts draws it there). */
const DECAL_OFF = 0.012;

/**
 * The hinge side of a door quad: the corner farthest along −right, where right = up × the door's outward normal
 * (the normal flattened to the ground). `sign` is the turn about +y that swings the door inward. The renderer
 * (client/render/structures.ts) and the engine both use this, so the door you see opens where its hinge anchor is.
 */
export function doorHinge(points: readonly Vec3[], normal: Vec3): { hinge: Vec3; right: Vec3; sign: 1 | -1 } | null {
  const l = Math.hypot(normal[0], normal[2]);
  if (l < 1e-3 || !points.length) return null;
  const nx = normal[0] / l;
  const nz = normal[2] / l;
  const right: Vec3 = [nz, 0, -nx];
  let min = Infinity;
  let hinge = points[0];
  for (const v of points) {
    const d = v[0] * right[0] + v[2] * right[2];
    if (d < min - 1e-6) {
      min = d;
      hinge = v;
    }
  }
  // swing inward (away from the outward normal): the turn that moves the free edge that way
  const swung = rotateY(right, 1);
  return { hinge: [hinge[0], hinge[1], hinge[2]], right, sign: swung[0] * nx + swung[2] * nz < 0 ? 1 : -1 };
}

/** A decal's corners in structure-local metres, as geometry.ts draws it (bottom left, bottom right, top right, top left). */
export function decalQuad(p: DecalPart): Vec3[] {
  const x = p.w / 2;
  const pts: Vec3[] = [
    [-x, 0, DECAL_OFF],
    [x, 0, DECAL_OFF],
    [x, p.h, DECAL_OFF],
    [-x, p.h, DECAL_OFF],
  ];
  return pts.map((v) => place(p, v));
}

function place(p: Part, v: Vec3): Vec3 {
  const r = p.rot ? rotateY(v, p.rot * DEG) : v;
  return [r[0] + p.pos[0], r[1] + p.pos[1], r[2] + p.pos[2]];
}
const outward = (p: Part): Vec3 => (p.rot ? rotateY([0, 0, 1], p.rot * DEG) : [0, 0, 1]);

interface Box {
  min: Vec3;
  max: Vec3;
}
/** A part's structure-local box (its yaw taken into account), or null for parts with no solid (ribbons). */
function partBox(p: Part): Box | null {
  let hw: number;
  let hd: number;
  let h: number;
  switch (p.t) {
    case 'box':
    case 'wall':
    case 'roof':
    case 'stairs':
      [hw, hd, h] = [p.w / 2, p.d / 2, p.h];
      break;
    case 'prism':
      if (p.lie) [hw, hd, h] = [p.r, p.h / 2, p.rz ?? p.r];
      else [hw, hd, h] = [p.r, p.rz ?? p.r, p.h];
      break;
    case 'decal':
      [hw, hd, h] = [p.w / 2, DECAL_OFF, p.h];
      break;
    default:
      return null;
  }
  const corners: Vec3[] = [];
  for (const x of [-hw, hw]) for (const z of [-hd, hd]) for (const y of [0, h]) corners.push(place(p, [x, y, z]));
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const c of corners)
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], c[i]);
      max[i] = Math.max(max[i], c[i]);
    }
  return { min, max };
}
const centre = (b: Box): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const size = (b: Box): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
function union(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  return { min: [0, 1, 2].map((i) => Math.min(a.min[i], b.min[i])) as Vec3, max: [0, 1, 2].map((i) => Math.max(a.max[i], b.max[i])) as Vec3 };
}
const AX = ['x', 'y', 'z'] as const;
function axisOf(v: Vec3): 'x' | 'y' | 'z' {
  const a = v.map(Math.abs);
  return AX[a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2];
}
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l < 1e-9 ? [0, 1, 0] : [v[0] / l, v[1] / l, v[2] / l];
};

interface Draft {
  type: AnchorType;
  at: Vec3;
  on: string;
  n?: Vec3;
  ext?: Vec3;
  ax?: 'x' | 'y' | 'z';
  m?: FigAnchor['m'];
  slots?: number;
  name?: string;
}

/** The free edge of the parts a hinge moves: from their middle, as far from the hinge line as they reach. */
function hingeGrip(b: Box, j: Joint): { at: Vec3; n: Vec3 } {
  const c = centre(b);
  const a = unit(j.axis);
  const d = [c[0] - j.at[0], c[1] - j.at[1], c[2] - j.at[2]] as Vec3;
  const along = d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
  const away = unit([d[0] - along * a[0], d[1] - along * a[1], d[2] - along * a[2]]);
  const s = size(b);
  const reach = (Math.abs(away[0]) * s[0] + Math.abs(away[1]) * s[1] + Math.abs(away[2]) * s[2]) / 2;
  return { at: [c[0] + away[0] * reach, c[1] + away[1] * reach, c[2] + away[2] * reach], n: away };
}

function derive(s: Structure): FigAnchor[] {
  const drafts: Draft[] = [];
  const carried = new Map<string, Box | null>();
  for (const p of s.parts) if (p.joint) carried.set(p.joint, union(carried.get(p.joint) ?? null, partBox(p)));

  // joints
  for (const j of s.joints ?? []) {
    const b = carried.get(j.id) ?? null;
    const ax = axisOf(j.axis);
    if (j.kind === 'hinge') {
      drafts.push({ type: 'hinge', at: j.at, on: j.id, n: unit(j.axis), ax, m: { range: r3(j.amount / DEG) } });
      const g = b ? hingeGrip(b, j) : { at: j.at, n: unit(j.axis) };
      drafts.push({ type: 'grip', at: g.at, on: j.id, n: g.n });
    } else if (j.kind === 'slide') {
      const c = b ? centre(b) : j.at;
      drafts.push({ type: 'slider', at: c, on: j.id, n: unit(j.axis), ax, m: { travel: r3(j.amount) } });
      // a vertical slider is gripped from above (a bucket by its bail), a level one on its leading face (a drawer)
      const dir = unit(j.axis).map((v) => v * Math.sign(j.amount || 1)) as Vec3;
      if (ax === 'y') drafts.push({ type: 'grip', at: b ? [c[0], b.max[1], c[2]] : j.at, on: j.id, n: [0, 1, 0] });
      else {
        const sz = b ? size(b) : ([0, 0, 0] as Vec3);
        const k = AX.indexOf(ax);
        const at = [...c] as Vec3;
        at[k] += (Math.sign(dir[k]) * sz[k]) / 2;
        const n: Vec3 = [0, 0, 0];
        n[k] = Math.sign(dir[k]) || 1;
        drafts.push({ type: 'grip', at, on: j.id, n });
      }
    } else if (j.kind === 'spin') drafts.push({ type: 'spinner', at: j.at, on: j.id, n: unit(j.axis), ax });
    else if (j.kind === 'light') drafts.push({ type: 'light', at: b ? centre(b) : j.at, on: j.id, n: [0, 1, 0] });
    // stretch and shrink: no anchor
  }

  // drawn doors (unless a joint already is the door, as movers() has it)
  if (!(s.joints ?? []).some((j) => j.id === 'door')) {
    const doors = doorParts(s);
    doors.forEach((i, n) => {
      const p = s.parts[i] as DecalPart;
      const name = doorMover(n, doors.length).name;
      const quad = decalQuad(p);
      const out = outward(p);
      const h = doorHinge(quad, out);
      if (!h) return;
      const y0 = p.pos[1];
      const free = quad.reduce((a, v) => (v[0] * h.right[0] + v[2] * h.right[2] > a[0] * h.right[0] + a[2] * h.right[2] + 1e-6 ? v : a));
      const t = 0.08; // a knob sits in from the free edge
      drafts.push({ type: 'hinge', at: [h.hinge[0], y0 + p.h / 2, h.hinge[2]], on: name, n: [0, 1, 0], ax: 'y', m: { range: r3((h.sign * DOOR_OPEN) / DEG) } });
      drafts.push({
        type: 'grip',
        at: [free[0] + (h.hinge[0] - free[0]) * t, y0 + p.h * 0.45, free[2] + (h.hinge[2] - free[2]) * t],
        on: name,
        n: out,
      });
      const depth = Math.abs(out[0]) * s.bounds.w + Math.abs(out[2]) * s.bounds.d;
      const mid = place(p, [0, 0, DECAL_OFF]);
      drafts.push({ type: 'inside', at: mid, on: '', n: out, ext: [r3(p.w), r3(p.h), r3(depth)] });
    });
  }

  // windows: a hinge at the first sash's outer edge, the grip where the sashes meet
  windowParts(s).forEach((i, n) => {
    const p = s.parts[i];
    if (p.t !== 'decal') return;
    const q = decalQuad(p);
    const at = (u: number, v: number): Vec3 => [0, 1, 2].map((k) => q[0][k] + (q[1][k] - q[0][k]) * u + (q[3][k] - q[0][k]) * v) as Vec3;
    const midV = 1 - (WINDOW_SASH.y0 + WINDOW_SASH.y1) / 2;
    const out = outward(p);
    drafts.push({ type: 'hinge', at: at(WINDOW_SASH.x0, midV), on: `window_${n}`, n: [0, 1, 0], ax: 'y', m: { range: r3(-SASH_OPEN / DEG) } });
    drafts.push({ type: 'grip', at: at(WINDOW_SASH.xm, midV), on: `window_${n}`, n: out });
  });

  // base and top
  drafts.push({ type: 'base', at: [0, 0, 0], on: '', n: [0, -1, 0], name: 'base' });
  const footprint = Math.max(s.bounds.w * s.bounds.d, 1e-6);
  const faces: Array<{ p: Part; b: Box; y: number; area: number }> = [];
  for (const p of s.parts) {
    if (p.t === 'decal' || p.t === 'ribbon' || p.ghost || p.hidden || p.joint) continue;
    const b = partBox(p);
    if (!b) continue;
    const sz = size(b);
    const span = partSpan(p, p.pos[0], p.pos[2]);
    faces.push({ p, b, y: span ? span.top : b.max[1], area: sz[0] * sz[2] });
  }
  faces.sort((a, b) => b.y - a.y);
  // from the highest down, the first face (parts within 2 cm of each other, a bench's slats) broad enough
  let chosen: typeof faces | null = null;
  for (let i = 0; i < faces.length; ) {
    let j = i;
    while (j < faces.length && faces[i].y - faces[j].y <= 0.02) j++;
    const cluster = faces.slice(i, j);
    if (cluster.reduce((t, f) => t + f.area, 0) >= 0.25 * footprint) {
      chosen = cluster;
      break;
    }
    i = j;
  }
  if (chosen) {
    const area = chosen.reduce((t, f) => t + f.area, 0);
    const x = chosen.reduce((t, f) => t + f.p.pos[0] * f.area, 0) / area;
    const z = chosen.reduce((t, f) => t + f.p.pos[2] * f.area, 0) / area;
    let ub: Box | null = null;
    for (const f of chosen) ub = union(ub, f.b);
    const sz = size(ub!);
    const at: Vec3 = [x, Math.max(...chosen.map((f) => f.y)), z];
    const ext: Vec3 = [r3(sz[0]), r3(sz[2]), 0];
    drafts.push({ type: 'top', at, on: '', n: [0, 1, 0], ext, name: 'top' });
    if (chosen.some((f) => f.p.t === 'box' && f.p.name === 'roof')) drafts.push({ type: 'stand', at, on: '', n: [0, 1, 0], ext });
  } else drafts.push({ type: 'top', at: [0, s.bounds.h, 0], on: '', n: [0, 1, 0], ext: [r3(s.bounds.w), r3(s.bounds.d), 0], name: 'top' });

  // canonical names: x, then z, then y; type + side + ordinal from 2
  drafts.sort((a, b) => canonicalCompare(a.at, b.at) || a.type.localeCompare(b.type));
  const count = new Map<string, number>();
  const halfW = s.bounds.w / 2;
  const out: FigAnchor[] = [];
  for (const d of drafts) {
    const side = sideOf(d.at[0], halfW);
    let name = d.name;
    if (!name) {
      const stem = d.type + (side === 'l' ? 'L' : side === 'r' ? 'R' : '');
      const k = (count.get(stem) ?? 0) + 1;
      count.set(stem, k);
      name = k === 1 ? stem : `${stem}${k}`;
    }
    const a = { name, type: d.type, on: d.on, u: d.at.map(r4) as Vec3 } as FigAnchor;
    if (d.n) a.n = d.n.map(r3) as Vec3;
    if (d.ext) a.ext = d.ext;
    if (d.ax) a.ax = d.ax;
    a.side = side;
    if (d.slots) a.slots = d.slots;
    if (d.m) a.m = d.m;
    a.src = 'derived';
    out.push(a);
  }
  return out;
}
const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
const r4 = (v: number) => Math.round(v * 10000) / 10000 + 0;

const memo = new WeakMap<Structure, AnchorSet>();
/** A structure's anchors, memoised on the structure object. */
export function structureAnchors(s: Structure): AnchorSet {
  let set = memo.get(s);
  if (!set) {
    const list = derive(s);
    set = { v: ANCHORS_VERSION, list, sig: signature(list), hash: hashAnchors(list) };
    memo.set(s, set);
  }
  return set;
}

/** The structure-local point of a structure anchor (metres, before the entity's yaw and scale). */
export function structureAnchorLocal(a: Pick<FigAnchor, 'u'>): Vec3 {
  return [a.u[0], a.u[1], a.u[2]];
}

/** resolveAnchor for a structure: the same grammar and field rules, with no part names to fall back on. */
export function resolveStructureAnchor(s: Structure, ref: string, field: FieldClass, opts: ResolveOpts = {}): Resolved {
  return resolveIn(null, structureAnchors(s), ref, field, opts);
}

/** The structure contract (§1.4): a base and a top, and a grip on every hinge and slider. Empty passes. */
export function checkStructureContract(s: Structure): string[] {
  const list = structureAnchors(s).list;
  const miss: string[] = [];
  if (!list.some((a) => a.name === 'base')) miss.push('base');
  if (!list.some((a) => a.name === 'top')) miss.push('top');
  for (const m of list.filter((a) => a.type === 'hinge' || a.type === 'slider'))
    if (!list.some((a) => a.type === 'grip' && a.on === m.on)) miss.push(`a grip on ${m.name}`);
  return miss;
}

/* ----- props (§1.9) ----- */

/** What a structure's crayon materials are made of; `flat` (plain paint on trim, posts and signs) is the main one. */
const STRUCT_MAT: Record<Exclude<MaterialName, 'flat'>, Material> = {
  plank: 'wood',
  thatch: 'wood',
  shingle: 'wood',
  gingerbread: 'food',
  icing: 'food',
  stripe: 'food',
  brick: 'stone',
  stone: 'stone',
  concrete: 'stone',
  plaster: 'stone',
  glass: 'glass',
  metal: 'metal',
  water: 'liquid',
};

/** A part's solid volume, m³ (decals and ribbons have none). */
function partVolume(p: Part): number {
  switch (p.t) {
    case 'box':
    case 'wall':
      return p.w * p.h * p.d;
    case 'roof':
      return (p.w * p.d * p.h) / 2;
    case 'stairs':
      return (p.w * p.h * p.d) / 2;
    case 'prism': {
      const rz = p.rz ?? p.r;
      const t = p.rTop !== undefined ? p.rTop / Math.max(p.r, 1e-9) : 1;
      const hole = p.hole ? (p.hole / Math.max(p.r, 1e-9)) ** 2 : 0;
      const area = Math.PI * p.r * rz * (1 - hole) * (p.lie && p.half ? 0.5 : 1);
      return area * p.h * ((1 + t + t * t) / 3);
    }
    default:
      return 0;
  }
}

const propsMemo = new WeakMap<Structure, Props>();
/**
 * A structure's props (thingProps, §1.9): its material is the one most of its part volume is made of (plank,
 * thatch and shingle are wood; gingerbread, icing and the peppermint stripe food; brick, stone, concrete and
 * plaster stone; flat paint takes the main material), each named part's own material goes in `parts`, and flags
 * follow from the material: a plank house is flammable, a gingerbread one edible. Buildings (walls and a roof)
 * are hollow: 0.3 of their solid volume counts towards the mass.
 */
export function thingProps(s: Structure): Props {
  const hit = propsMemo.get(s);
  if (hit) return hit;
  const vol = new Map<Material, number>();
  for (const p of s.parts) if (p.mat !== 'flat' && !p.ghost) vol.set(STRUCT_MAT[p.mat], (vol.get(STRUCT_MAT[p.mat]) ?? 0) + partVolume(p));
  let mat: Material = 'wood';
  let most = -1;
  for (const [m, v] of [...vol.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
    if (v > most + 1e-12) {
      most = v;
      mat = m;
    }
  const matOf = (p: Part): Material => (p.mat === 'flat' ? mat : STRUCT_MAT[p.mat]);
  const parts: Record<string, Material> = {};
  for (const p of s.parts) if (p.name && matOf(p) !== mat && !(p.name in parts)) parts[p.name] = matOf(p);
  const building = s.parts.some((p) => p.t === 'roof' || p.t === 'wall');
  const fill = building ? 0.3 : 1;
  let mass = 0;
  for (const p of s.parts) if (!p.ghost) mass += DENSITY[matOf(p)] * partVolume(p) * fill;
  const flags = new Set<Flag>();
  if (mat === 'wood') flags.add('flammable');
  if (mat === 'food') flags.add('edible');
  if (mat === 'glass') flags.add('breakable');
  if (mat === 'metal') flags.add('conductive');
  if (mat === 'liquid') {
    flags.add('liquid');
    flags.add('pourable');
  }
  if (structureAnchors(s).list.some((a) => a.type === 'inside')) flags.add('container');
  if ((s.joints ?? []).some((j) => j.kind === 'hinge' || j.kind === 'slide') || structureAnchors(s).list.some((a) => a.type === 'hinge')) flags.add('openable');
  if ((s.joints ?? []).some((j) => j.kind === 'light')) flags.add('electric');
  const props: Props = {
    mat,
    ...(Object.keys(parts).length ? { parts } : {}),
    flags: sortFlags(flags),
    size: sizeClass(Math.max(s.bounds.w, s.bounds.h, s.bounds.d)),
    mass: Math.max(1e-4, Math.round(mass * 100) / 100),
  };
  propsMemo.set(s, props);
  return props;
}
