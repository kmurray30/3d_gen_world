/**
 * Anchors: the named places on a figure that programs, the engine and the renderers use instead of part names —
 * where things go (top, seat, slot, inside, pocket, hook), what moves and where it is held (hinge, slider, spinner,
 * light, wheel, grip, tip, emit), and the body points of creatures (hand, foot, hip, chest, head, face, mouth).
 *
 * Anchors are derived from part kinds (kinds.ts) and the rest geometry, once per figure and memoised, and stored
 * host-relative (a part and fractions of its box), so they follow re-proportioning. The author's sockets become
 * anchors too: a socket on the figure root is re-hosted on the smallest part box that holds it (else the nearest
 * part below it), and merged into a derived anchor of its type when one is close. Every anchor has a canonical
 * name that does not depend on part names (design §1.2-§1.6).
 */
import type { Figure, FigPart, Socket, Vec3 } from './types';
import { apply, euler, mul, shapePoints, transpose, type M3 } from './math';
import { boxCentre, boxSize, canonicalCompare, familyOf, isPartKind, nameTokens, partKinds, restGeometry, sideOf, type Box, type PartKind, type RestGeometry, type Side } from './kinds';
import { FACE, facePoint } from './face-layout';
import type { WarnCode } from '../engine/codes';

export const ANCHOR_TYPES = [
  'base', 'top', 'seat', 'stand', 'slot', 'inside', 'pocket', 'mouth', 'hook', // places
  'hinge', 'slider', 'spinner', 'light', 'wheel', 'grip', 'tip', 'emit', // mechanisms and handles
  'hand', 'foot', 'hip', 'chest', 'head', 'face', // bodies
] as const;
export type AnchorType = (typeof ANCHOR_TYPES)[number];
export type { Side };
const TYPE_SET = new Set<string>(ANCHOR_TYPES);
export const isAnchorType = (v: unknown): v is AnchorType => typeof v === 'string' && TYPE_SET.has(v);

export interface FigAnchor {
  /** Canonical name, unique in the figure and independent of part names: a body point ('handR', 'footL', 'hip',
   *  'brow', 'templeR', 'chin', 'face', 'mouth'), 'top' and 'base' for the derived top and base, else type + side
   *  (L/R, none for c) + an ordinal from 2 in canonical order: 'slot', 'slot2', 'seat', 'gripL', 'wheelR2'; other
   *  tops start at 2 ('top2', 'topL2'). */
  name: string;
  type: AnchorType;
  /** Host part ('' = figure root). The anchor rides on this part's joint frame. */
  on: string;
  /** Position as fractions of the host part's box (its own solid, in its joint frame; the figure's box for the
   *  root): local = box centre + u * box size. In [-0.5, 0.5] inside the box; a point on a curved surface or just
   *  off it (a face point, a mouth) may lie a little outside. */
  u: Vec3;
  /** Outward unit normal in the host frame: a slot's opening, a seat's facing, the pull direction of a handle. */
  n?: Vec3;
  /** Extent of an opening or surface at scale 1, metres: [across, along, depth] (slot, inside, pocket, seat, top). */
  ext?: Vec3;
  /** Motion axis, for hinge, slider, spinner and wheel: the mover's axis in the frame solve() moves the part in. */
  ax?: 'x' | 'y' | 'z';
  side?: Side;
  /** How many users at once (a bench seat 3, a sofa seat 1). Default 1; `top` and `base` take any number. */
  slots?: number;
  /** Derived numbers at scale 1: r (wheel radius, m), travel (slider, m, signed), range (hinge, deg, signed: the
   *  way it opens), len (leg length, m), reach (arm reach, m), stride and run (cycle lengths, m). */
  m?: Partial<Record<'r' | 'travel' | 'range' | 'len' | 'reach' | 'stride' | 'run', number>>;
  /** The host part's kind. */
  kind?: PartKind;
  src: 'author' | 'kit' | 'derived' | 'override' | 'llm';
  /** The author socket's name, for v1's socket lookups until scale-out (§1.2). */
  sock?: string;
}
export interface AnchorSet {
  v: number;
  list: FigAnchor[];
  /** Sorted multiset of `type:side:hostKind`. */
  sig: string;
  /** SHA-256 of the canonical JSON of the list, first 16 hex digits. */
  hash: string;
}
/** Bumped whenever derivation changes what it finds: cached sets with another version are stale. */
export const ANCHORS_VERSION = 3;

/* ----- traits: the props (§2) a few rules depend on, supplied from outside ----- */

/** The props that change which anchors a thing has: a sittable thing's top is a seat, a rideable animal's back. */
export interface AnchorTraits {
  sittable?: boolean;
  rideable?: boolean;
  alive?: boolean;
  container?: boolean;
  holdable?: boolean;
  wearable?: boolean;
  electric?: boolean;
  openable?: boolean;
}
let traitSource: (fig: Figure) => AnchorTraits = () => ({});
/** Props are inferred elsewhere (§2); until a source is set every thing has none, so no prop-gated anchor exists. */
export function setTraitSource(fn: (fig: Figure) => AnchorTraits): void {
  traitSource = fn;
  memo = new WeakMap();
}
export function traitsOf(fig: Figure): AnchorTraits {
  return traitSource(fig);
}

/* ----- small vector helpers ----- */

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const unit3 = (a: Vec3): Vec3 => {
  const l = len3(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
};
const round = (v: number, k: number): number => {
  const r = Math.round(v * k) / k;
  return Object.is(r, -0) ? 0 : r;
};
const r3 = (v: Vec3, k: number): Vec3 => [round(v[0], k), round(v[1], k), round(v[2], k)];
const AXES = ['x', 'y', 'z'] as const;
const E: Record<'x' | 'y' | 'z', Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const maxAxis = (v: Vec3): 0 | 1 | 2 => (Math.abs(v[0]) >= Math.abs(v[1]) && Math.abs(v[0]) >= Math.abs(v[2]) ? 0 : Math.abs(v[1]) >= Math.abs(v[2]) ? 1 : 2);
const contains = (b: Box, p: Vec3, tol = 0): boolean => p[0] >= b.min[0] - tol && p[0] <= b.max[0] + tol && p[1] >= b.min[1] - tol && p[1] <= b.max[1] + tol && p[2] >= b.min[2] - tol && p[2] <= b.max[2] + tol;
const volume = (b: Box): number => {
  const s = boxSize(b);
  return Math.max(s[0], 1e-4) * Math.max(s[1], 1e-4) * Math.max(s[2], 1e-4);
};
const union = (a: Box, b: Box): Box => ({ min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])], max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])] });

/* ----- derivation ----- */

interface Draft {
  type: AnchorType;
  /** Rest point in figure space. */
  P: Vec3;
  host: string;
  /** Normal in figure space. */
  n?: Vec3;
  ext?: Vec3;
  ax?: 'x' | 'y' | 'z';
  slots?: number;
  m?: FigAnchor['m'];
  src: FigAnchor['src'];
  sock?: string;
  /** A fixed canonical name (body points, the derived top and base). */
  name?: string;
  /** Body sides: L or R by the sign of x, never c (two hands held together are still handL and handR). */
  forceLR?: boolean;
  derivedTop?: boolean;
}

interface Ctx {
  fig: Figure;
  g: RestGeometry;
  kind: (name: string) => PartKind | undefined;
  part: Map<string, FigPart>;
  kids: Map<string, FigPart[]>;
  drafts: Draft[];
  traits: AnchorTraits;
}

const shown = (p: FigPart): boolean => p.scale !== 0 && p.only !== 'paper';

function subtreeNames(c: Ctx, name: string): string[] {
  const out = [name];
  for (let i = 0; i < out.length; i++) for (const k of c.kids.get(out[i]) ?? []) out.push(k.name);
  return out;
}
function subtreeBox(c: Ctx, name: string): Box {
  let b: Box = { min: [...c.g.world.get(name)!.min] as Vec3, max: [...c.g.world.get(name)!.max] as Vec3 };
  for (const n of subtreeNames(c, name).slice(1)) if (shown(c.part.get(n)!)) b = union(b, c.g.world.get(n)!);
  return b;
}
function ancestorOfKind(c: Ctx, name: string, kinds: ReadonlySet<PartKind>): boolean {
  for (let q = c.part.get(name)?.parent; q; q = c.part.get(q)?.parent) {
    const k = c.kind(q);
    if (k && kinds.has(k)) return true;
  }
  return false;
}
/** Parts of these kinds with no ancestor of these kinds: each one with its subtree is one thing. */
function topOfKinds(c: Ctx, kinds: ReadonlySet<PartKind>): FigPart[] {
  return c.fig.parts.filter((p) => {
    const k = c.kind(p.name);
    return k !== undefined && kinds.has(k) && !ancestorOfKind(c, p.name, kinds);
  });
}
const K = (...k: PartKind[]): ReadonlySet<PartKind> => new Set(k);
const worldDir = (c: Ctx, part: string, local: Vec3): Vec3 => apply(c.g.frames.get(part)!.R, local);
const worldPt = (c: Ctx, part: string, local: Vec3): Vec3 => add3(c.g.frames.get(part)!.T, apply(c.g.frames.get(part)!.R, local));
const parentR = (c: Ctx, p: FigPart): M3 => (p.parent ? c.g.frames.get(p.parent)!.R : euler(undefined));

/** The figure-space axis a mover turns about or slides along, at rest. */
function moverAxisWorld(c: Ctx, p: FigPart): Vec3 {
  const m = p.mover!;
  const ax = m.axis ?? (m.kind === 'slide' || m.kind === 'spin' ? 'z' : 'x');
  const pr = parentR(c, p);
  if (m.kind === 'slide' || ax === 'x') return unit3(apply(pr, E[ax]));
  // Euler XYZ: rot = Rx(rx) Ry(ry) Rz(rz), so a turn about y is after the x turn, about z after both
  const rot = p.rot ?? [0, 0, 0];
  const pre = ax === 'y' ? euler([rot[0], 0, 0]) : euler([rot[0], rot[1], 0]);
  return unit3(apply(mul(pr, pre), E[ax]));
}
const moverAx = (p: FigPart): 'x' | 'y' | 'z' => p.mover!.axis ?? (p.mover!.kind === 'slide' || p.mover!.kind === 'spin' ? 'z' : 'x');

/** A figure-space direction as the parent frame's nearest axis. */
function parentAxis(c: Ctx, p: FigPart, dir: Vec3): 'x' | 'y' | 'z' {
  return AXES[maxAxis(apply(transpose(parentR(c, p)), dir))];
}

/** The axis (0, 1, 2) of a box's thinnest extent, and the sign pointing away from `from`. */
function thinOut(b: Box, from: Vec3): { i: 0 | 1 | 2; n: Vec3 } {
  const s = boxSize(b);
  const i = (s[0] <= s[1] && s[0] <= s[2] ? 0 : s[1] <= s[2] ? 1 : 2) as 0 | 1 | 2;
  const ctr = boxCentre(b);
  const n: Vec3 = [0, 0, 0];
  n[i] = ctr[i] - from[i] >= 0 ? 1 : -1;
  return { i, n };
}

/** The face centre of a box on the side `n` (an axis unit vector) points to. */
function faceCentre(b: Box, n: Vec3): Vec3 {
  const ctr = boxCentre(b);
  const i = maxAxis(n);
  ctr[i] = n[i] > 0 ? b.max[i] : b.min[i];
  return ctr;
}

const NOT_FACE: ReadonlySet<PartKind> = new Set<PartKind>(['wing', 'fin', 'tail', 'antenna', 'sail', 'flame', 'drip']);
/** A container's handle is what carries it, never where things are set (a bucket's top is its rim, not its bail). */
const CARRY: ReadonlySet<PartKind> = new Set<PartKind>(['handle']);

function deriveTop(c: Ctx): Draft {
  const { g } = c;
  const all = g.all;
  const fs = boxSize(all);
  const footprint = Math.max(fs[0] * fs[2], 1e-6);
  // parts whose tops are within 5% of the figure's height make one face (scale-free: a toaster's slot plates and
  // its body, a quarter-size toaster's too)
  const tol = 0.05 * Math.max(fs[1], 1e-6);
  // wings, fins, tails, feelers, sails and flames (and the spots painted on them) are never what things are set on
  const skip = (p: FigPart) =>
    NOT_FACE.has(c.kind(p.name)!) || ancestorOfKind(c, p.name, NOT_FACE) || (!!c.traits.container && (CARRY.has(c.kind(p.name)!) || ancestorOfKind(c, p.name, CARRY)));
  const parts = c.fig.parts
    .filter((p) => shown(p) && !skip(p))
    .map((p) => {
      const b = g.world.get(p.name)!;
      const s = boxSize(b);
      return { p, b, top: b.max[1], area: s[0] * s[2] };
    });
  parts.sort((a, b) => b.top - a.top);
  // a face is a part's top that lies flat: a standing panel (an open lid, a sign, a pole) has no face to set things on
  const faces = parts.filter((q) => {
    const s = boxSize(q.b);
    return s[1] <= 2 * Math.min(s[0], s[2]);
  });
  // the first face from the top that is broad enough (a quarter of the footprint), else the broadest face (a
  // dragon's back under its spread wings)
  let chosen: typeof parts | null = null;
  let broadest: typeof parts | null = null;
  let most = 0;
  for (let i = 0; i < faces.length; ) {
    const t0 = faces[i].top;
    let j = i;
    while (j < faces.length && t0 - faces[j].top <= tol) j++;
    const cluster = faces.slice(i, j);
    const area = cluster.reduce((s, x) => s + x.area, 0);
    if (area >= 0.25 * footprint) {
      chosen = cluster;
      break;
    }
    if (area > most) [most, broadest] = [area, cluster];
    i = j;
  }
  chosen ??= broadest;
  if (!chosen) {
    const ctr = boxCentre(all);
    const host = parts[0]?.p.name ?? '';
    return { type: 'top', P: [ctr[0], all.max[1], ctr[2]], host, n: [0, 1, 0], ext: [fs[0], fs[2], 0], src: 'derived', name: 'top', derivedTop: true };
  }
  const area = chosen.reduce((s, x) => s + x.area, 0);
  let x = 0;
  let z = 0;
  let ub = chosen[0].b;
  for (const q of chosen) {
    const ctr = boxCentre(q.b);
    x += ctr[0] * q.area;
    z += ctr[2] * q.area;
    ub = union(ub, q.b);
  }
  x /= Math.max(area, 1e-12);
  z /= Math.max(area, 1e-12);
  // a ring (a halo, a hoop) has a hole where its box has a middle: nothing rests there
  const ring = (q: (typeof parts)[number]) => {
    if (q.p.shape !== 'torus' && q.p.shape !== 'arc') return false;
    const ctr = boxCentre(q.b);
    const sz = boxSize(q.b);
    return Math.hypot(x - ctr[0], z - ctr[2]) < 0.25 * Math.min(sz[0], sz[2]);
  };
  const holds = (q: (typeof parts)[number], m = 1e-3) =>
    x >= q.b.min[0] - m && x <= q.b.max[0] + m && z >= q.b.min[2] - m && z <= q.b.max[2] + m && !ring(q);
  // the face at that point: the broadest part of the face under it (a piggy's back, not the coin slot on it,
  // nor the ears that made the face); a face with a hole there (a ring of stools) stands at its highest
  const here = chosen.filter((q) => holds(q)).sort((a, b) => b.top - a.top);
  const near = here.filter((q) => q.top >= (here[0]?.top ?? 0) - tol);
  const best = near.length ? near.reduce((a, b) => (b.area > a.area + 1e-9 ? b : a)) : null;
  let y = best ? best.top : Math.max(...chosen.map((q) => q.top));
  let host = best?.p.name;
  // something broad lying over the face there (a car's roof panel over its cabin) is the real top
  const broad = (best?.area ?? 0) * 0.1;
  for (let k = 0; k < 8; k++) {
    const over = parts.find((q) => holds(q) && q.area >= broad && q.b.min[1] <= y + 0.01 * fs[1] && q.top > y + 1e-3);
    if (!over) break;
    y = over.top;
    host = over.p.name;
  }
  // else the part right under the point (a tray under its chocolates)
  const under = parts.filter((q) => holds(q) && q.top <= y + 1e-3).sort((a, b) => b.top - a.top);
  if (under.length) {
    const lay = under.filter((q) => q.top >= under[0].top - tol);
    host ??= lay.reduce((a, b) => (b.area > a.area + 1e-9 ? b : a)).p.name;
  }
  host ??= chosen.reduce((a, b) => (b.area > a.area ? b : a)).p.name;
  const us = boxSize(ub);
  return { type: 'top', P: [x, y, z], host, n: [0, 1, 0], ext: [us[0], us[2], 0], src: 'derived', name: 'top', derivedTop: true };
}

function deriveBase(c: Ctx): Draft {
  const ctr = boxCentre(c.g.all);
  return { type: 'base', P: [ctr[0], c.g.all.min[1], ctr[2]], host: '', n: [0, -1, 0], src: 'derived', name: 'base' };
}

/** Where a figure-space point lives: the smallest part box holding it, else the nearest part below it. */
function rehost(c: Ctx, P: Vec3): string {
  let best = '';
  let bv = Infinity;
  for (const p of c.fig.parts) {
    if (!shown(p)) continue;
    const b = c.g.world.get(p.name)!;
    if (!contains(b, P, 2e-3)) continue;
    const v = volume(b);
    if (v < bv) {
      bv = v;
      best = p.name;
    }
  }
  if (best) return best;
  let below = '';
  let by = -Infinity;
  for (const p of c.fig.parts) {
    if (!shown(p)) continue;
    const b = c.g.world.get(p.name)!;
    if (P[0] < b.min[0] - 1e-3 || P[0] > b.max[0] + 1e-3 || P[2] < b.min[2] - 1e-3 || P[2] > b.max[2] + 1e-3 || b.max[1] > P[1] + 2e-3) continue;
    if (b.max[1] > by) {
      by = b.max[1];
      below = p.name;
    }
  }
  if (below) return below;
  let near = '';
  let nd = Infinity;
  for (const p of c.fig.parts) {
    if (!shown(p)) continue;
    const d = len3(sub3(boxCentre(c.g.world.get(p.name)!), P));
    if (d < nd) {
      nd = d;
      near = p.name;
    }
  }
  return near;
}

const SOCKET_TYPE: Record<Socket['kind'], AnchorType> = { slot: 'slot', inside: 'inside', top: 'top', seat: 'seat', hand: 'hand', hook: 'hook', mouth: 'mouth' };

function socketDrafts(c: Ctx): Draft[] {
  const out: Draft[] = [];
  for (const s of c.fig.sockets ?? []) {
    const P: Vec3 = s.part && c.g.frames.has(s.part) ? worldPt(c, s.part, s.at) : [...s.at];
    const host = s.part && c.part.has(s.part) ? s.part : rehost(c, P);
    const d: Draft = { type: SOCKET_TYPE[s.kind], P, host, src: 'author', sock: s.name };
    if (s.size && (s.kind === 'seat' || s.kind === 'top')) d.ext = [s.size, s.size, 0];
    out.push(d);
  }
  return out;
}

/** Openings: opening-kind parts and parts holding an author slot or inside socket. Geometry gives ext and n. */
function openingDrafts(c: Ctx, socks: Draft[]): Draft[] {
  const out: Draft[] = [];
  const hosts = new Map<string, Draft[]>();
  for (const s of socks) if (s.type === 'slot' || s.type === 'inside') hosts.set(s.host, [...(hosts.get(s.host) ?? []), s]);
  const openers = c.fig.parts.filter((p) => {
    const k = c.kind(p.name);
    return k !== undefined && familyOf(k) === 'opener';
  });
  const figCtr = boxCentre(c.g.all);
  const names = new Set<string>([...hosts.keys(), ...c.fig.parts.filter((p) => c.kind(p.name) === 'opening').map((p) => p.name)]);
  for (const name of names) {
    const p = c.part.get(name);
    if (!p) continue;
    const b = c.g.world.get(name)!;
    const pb = p.parent ? c.g.world.get(p.parent)! : null;
    const from = pb ? boxCentre(pb) : figCtr;
    const s = boxSize(b);
    const own = hosts.get(name) ?? [];
    const sockType = own[0]?.type;
    const toks = nameTokens(name);
    let { i, n } = thinOut(b, from);
    let type: AnchorType;
    if (sockType) type = sockType;
    else if (toks.includes('slot') || toks.includes('slit')) type = 'slot';
    else if (n[1] > 0.5) type = 'pocket';
    else type = 'inside';
    let mouth = s;
    if (type === 'inside') {
      // an inside faces where it is opened from (its door or lid), and is as wide as what closes it
      const at = own[0]?.P ?? boxCentre(b);
      const ops = openers
        .map((o) => subtreeBox(c, o.name))
        .sort((u, v) => len3(sub3(boxCentre(u), at)) - len3(sub3(boxCentre(v), at)));
      if (ops.length) {
        const d = sub3(boxCentre(ops[0]), at);
        const k = maxAxis(d);
        n = [0, 0, 0];
        n[k] = d[k] >= 0 ? 1 : -1;
        i = k;
        // two flaps close one mouth: take every opener on that side
        let m = ops[0];
        for (const o of ops.slice(1)) {
          const e = sub3(boxCentre(o), at);
          if (maxAxis(e) === k && Math.sign(e[k]) === n[k]) m = union(m, o);
        }
        mouth = boxSize(m);
      }
    }
    const across = [0, 1, 2].filter((k) => k !== i).map((k) => mouth[k]).sort((a, b) => a - b);
    // depth: how far the opening goes into its host along -n (the toaster's slot plate sits on its body)
    let depth = s[i];
    if (type === 'inside') depth = Math.max(s[i], pb ? boxSize(pb)[i] : boxSize(c.g.all)[i]);
    else if (pb) depth = Math.max(depth, n[i] > 0 ? b.max[i] - pb.min[i] : pb.max[i] - b.min[i]);
    const ext: Vec3 = [across[0], across[1], depth];
    if (own.length) for (const sk of own) out.push({ type, P: sk.P, host: name, n, ext, src: 'derived' });
    else out.push({ type, P: faceCentre(b, n), host: name, n, ext, src: 'derived' });
  }
  return out;
}

/**
 * A container's rim (a `mouth` anchor), when it has no inside or slot to be filled through and nothing that opens
 * to its inside from the side (a dresser's drawers, a cupboard's doors, a booth's curtain): on the broadest vessel part at the top of
 * the vessel, over its middle, as wide as that part and as deep as the vessel. The vessel is the figure without its
 * handles, lids and the like, wings and flames, held things and contents (a cup's coffee).
 */
const SIDE_OPENERS: ReadonlySet<PartKind> = new Set<PartKind>(['door', 'drawer', 'hatch', 'gate', 'curtain']);
const NOT_VESSEL: ReadonlySet<PartKind> = new Set<PartKind>([...NOT_FACE, 'handle', 'held_item', 'food', 'liquid', 'cargo', 'piece', 'subject']);
function rimDraft(c: Ctx, socks: Draft[], openings: Draft[]): Draft | null {
  if (!c.traits.container) return null;
  if ([...socks, ...openings].some((d) => d.type === 'inside' || d.type === 'slot' || d.type === 'mouth')) return null;
  if (c.fig.parts.some((p) => SIDE_OPENERS.has(c.kind(p.name)!))) return null;
  const out = (p: FigPart) => {
    const k = c.kind(p.name);
    return !!k && (NOT_VESSEL.has(k) || familyOf(k) === 'opener');
  };
  const vessel = c.fig.parts.filter((p) => shown(p) && !out(p) && !c.fig.parts.some((q) => out(q) && subtreeNames(c, q.name).includes(p.name) && q !== p));
  if (!vessel.length) return null;
  let vb = c.g.world.get(vessel[0].name)!;
  for (const p of vessel.slice(1)) vb = union(vb, c.g.world.get(p.name)!);
  const ctr = boxCentre(vb);
  const over = (b: Box) => ctr[0] >= b.min[0] - 1e-3 && ctr[0] <= b.max[0] + 1e-3 && ctr[2] >= b.min[2] - 1e-3 && ctr[2] <= b.max[2] + 1e-3;
  const cover = vessel.map((p) => ({ p, b: c.g.world.get(p.name)! })).filter((q) => over(q.b));
  if (!cover.length) return null;
  const rimY = Math.max(...cover.map((q) => q.b.max[1]));
  const tol = 0.05 * Math.max(boxSize(vb)[1], 1e-6);
  // the broadest solid part at the rim (a bucket's wall, not the ring rolled round its lip), else the ring
  const near = cover.filter((q) => q.b.max[1] >= rimY - tol);
  const solid = near.filter((q) => q.p.shape !== 'torus' && q.p.shape !== 'arc');
  const pick = (l: typeof near) => l.reduce((a, b) => (boxSize(b.b)[0] * boxSize(b.b)[2] > boxSize(a.b)[0] * boxSize(a.b)[2] + 1e-12 ? b : a));
  const host = pick(solid.length ? solid : near);
  const s = boxSize(host.b);
  const y = host.b.max[1];
  const hc = boxCentre(host.b);
  const across = [s[0], s[2]].sort((a, b) => a - b);
  return { type: 'mouth', P: [hc[0], y, hc[2]], host: host.p.name, n: [0, 1, 0], ext: [across[0], across[1], y - vb.min[1]], src: 'derived' };
}

function seatDrafts(c: Ctx, top: Draft): Draft[] {
  const out: Draft[] = [];
  for (const p of topOfKinds(c, K('seat'))) {
    const b = c.g.world.get(p.name)!;
    const ctr = boxCentre(b);
    const s = boxSize(b);
    const slots = Math.max(1, Math.floor(s[0] / 0.45));
    out.push({ type: 'seat', P: [ctr[0], b.max[1], ctr[2]], host: p.name, n: [0, 0, 1], ext: [s[0], s[2], 0], src: 'derived', ...(slots > 1 ? { slots } : {}) });
  }
  // a sittable thing with no seat of its own: its top is one when it is at a quarter of its height or more (a rock's
  // is all of it); a thing with a seat (a chair, a photo booth's stool) is sat on there
  const ownSeat = out.length > 0 || (c.fig.sockets ?? []).some((s) => s.kind === 'seat');
  if (c.traits.sittable && !ownSeat && top.P[1] >= 0.25 * c.fig.heightM) {
    const slots = Math.max(1, Math.floor((top.ext?.[0] ?? 0) / 0.45));
    out.push({ type: 'seat', P: top.P, host: top.host, n: [0, 0, 1], ext: top.ext, src: 'derived', ...(slots > 1 ? { slots } : {}) });
  }
  // a rideable animal's back
  if (c.traits.rideable && c.traits.alive) {
    const body = topOfKinds(c, K('torso'))[0];
    if (body) {
      const b = c.g.world.get(body.name)!;
      const ctr = boxCentre(b);
      const s = boxSize(b);
      out.push({ type: 'seat', P: [ctr[0], b.max[1], ctr[2]], host: body.name, n: [0, 0, 1], ext: [s[0], s[2], 0], src: 'derived' });
    }
  }
  return out;
}

function standDrafts(c: Ctx): Draft[] {
  return topOfKinds(c, K('stand')).map((p) => {
    const b = c.g.world.get(p.name)!;
    const ctr = boxCentre(b);
    const s = boxSize(b);
    return { type: 'stand', P: [ctr[0], b.max[1], ctr[2]], host: p.name, n: [0, 1, 0], ext: [s[0], s[2], 0], src: 'derived' } as Draft;
  });
}

const HANDLES = K('handle');

/** A grip for a moving part: on a handle hung from it, else on its free edge (hinge) or outer face (slider). */
function gripFor(c: Ctx, p: FigPart, mode: 'hinge' | 'slider', housing: Vec3): Draft {
  const sb = subtreeBox(c, p.name);
  const handle = subtreeNames(c, p.name)
    .slice(1)
    .find((n) => c.kind(n) === 'handle');
  const figCtr = boxCentre(c.g.all);
  if (handle) {
    const hb = c.g.world.get(handle)!;
    const { n } = thinOut(sb, figCtr);
    return { type: 'grip', P: boxCentre(hb), host: handle, n, src: 'derived' };
  }
  if (mode === 'hinge') {
    const T = c.g.frames.get(p.name)!.T;
    const a = moverAxisWorld(c, p);
    let far: Vec3 = boxCentre(sb);
    let best = -1;
    for (const x of [sb.min[0], sb.max[0]])
      for (const y of [sb.min[1], sb.max[1]])
        for (const z of [sb.min[2], sb.max[2]]) {
          const v = sub3([x, y, z], T);
          const along = dot3(v, a);
          const perp = len3(sub3(v, mul3(a, along)));
          if (perp > best + 1e-9) {
            best = perp;
            far = [x, y, z];
          }
        }
    const ctr = boxCentre(sb);
    const grip = sub3(far, mul3(a, dot3(sub3(far, ctr), a)));
    // the free edge, pulled back to the middle of the leaf across its thickness
    const { i, n } = thinOut(sb, figCtr);
    grip[i] = ctr[i];
    const P = add3(grip, mul3(n, boxSize(sb)[i] / 2));
    return { type: 'grip', P, host: p.name, n, src: 'derived' };
  }
  // a slider pulled out of its housing (a drawer) is gripped on its outer face; one pushed (a toaster's lever,
  // pressed down) on its cap, the face the push comes from
  const dir = mul3(moverAxisWorld(c, p), (p.mover?.amount ?? 0.3) >= 0 ? 1 : -1);
  const pull = dot3(dir, sub3(boxCentre(c.g.world.get(p.name)!), housing)) > 0;
  const k = maxAxis(dir);
  const n: Vec3 = [0, 0, 0];
  n[k] = (dir[k] >= 0 ? 1 : -1) * (pull ? 1 : -1);
  return { type: 'grip', P: faceCentre(sb, n), host: p.name, n, src: 'derived' };
}

/** The housing of a slider: the largest other part whose box holds its centre, else the figure. */
function housingOf(c: Ctx, p: FigPart): Vec3 {
  const own = new Set(subtreeNames(c, p.name));
  const ctr = boxCentre(c.g.world.get(p.name)!);
  let best: Box | null = null;
  for (const q of c.fig.parts) {
    if (own.has(q.name) || !shown(q)) continue;
    const b = c.g.world.get(q.name)!;
    if (contains(b, ctr, 1e-3) && (!best || volume(b) > volume(best))) best = b;
  }
  return boxCentre(best ?? c.g.all);
}

function mechanismDrafts(c: Ctx): Draft[] {
  const out: Draft[] = [];
  const figCtr = boxCentre(c.g.all);
  const gripped = new Set<string>();
  for (const p of c.fig.parts) {
    const m = p.mover;
    if (!m) continue;
    const kind = c.kind(p.name);
    if (m.kind === 'swing') {
      const T = c.g.frames.get(p.name)!.T;
      out.push({ type: 'hinge', P: [...T], host: p.name, n: moverAxisWorld(c, p), ax: moverAx(p), m: { range: m.amount ?? 100 }, src: 'derived' });
      const g = gripFor(c, p, 'hinge', figCtr);
      gripped.add(g.host);
      out.push(g);
    } else if (m.kind === 'slide') {
      const b = c.g.world.get(p.name)!;
      out.push({ type: 'slider', P: boxCentre(b), host: p.name, n: moverAxisWorld(c, p), ax: moverAx(p), m: { travel: m.amount ?? 0.3 }, src: 'derived' });
      const g = gripFor(c, p, 'slider', housingOf(c, p));
      gripped.add(g.host);
      out.push(g);
    } else if (m.kind === 'spin') {
      if (kind === 'wheel') continue;
      out.push({ type: 'spinner', P: [...c.g.frames.get(p.name)!.T], host: p.name, n: moverAxisWorld(c, p), ax: moverAx(p), src: 'derived' });
    } else if (m.kind === 'light') {
      out.push(lightDraft(c, p));
    }
  }
  // a button with no mover presses in: a derived slider 0.4 of its cap's height, and its cap is the grip
  for (const p of topOfKinds(c, K('button'))) {
    if (p.mover) continue;
    const b = c.g.world.get(p.name)!;
    const from = p.parent ? boxCentre(c.g.world.get(p.parent)!) : figCtr;
    const { i, n } = thinOut(b, from);
    const cap = boxSize(b)[i];
    const dir: Vec3 = mul3(n, -1);
    const ax = parentAxis(c, p, dir);
    const sign = apply(transpose(parentR(c, p)), dir)[AXES.indexOf(ax)] >= 0 ? 1 : -1;
    out.push({ type: 'slider', P: boxCentre(b), host: p.name, n: dir, ax, m: { travel: sign * 0.4 * cap }, src: 'derived' });
    out.push({ type: 'grip', P: faceCentre(b, n), host: p.name, n, src: 'derived' });
    gripped.add(p.name);
  }
  // rotors without a spin mover still turn about their thinnest axis (a clock's hands, a fan)
  for (const p of topOfKinds(c, K('propeller', 'rotor', 'fan', 'turntable', 'clock_hand', 'pendulum'))) {
    if (p.mover) continue;
    const b = c.g.world.get(p.name)!;
    const { n } = thinOut(b, boxCentre(b));
    out.push({ type: 'spinner', P: [...c.g.frames.get(p.name)!.T], host: p.name, n, ax: parentAxis(c, p, n), src: 'derived' });
  }
  // lamps and screens that no light mover switches
  for (const p of topOfKinds(c, K('lamp', 'screen'))) if (!p.mover) out.push(lightDraft(c, p));
  // wheels: the axle along the thinnest horizontal extent, r half the height
  for (const p of topOfKinds(c, K('wheel'))) {
    const b = c.g.world.get(p.name)!;
    const s = boxSize(b);
    const axle: Vec3 = s[0] <= s[2] ? [1, 0, 0] : [0, 0, 1];
    out.push({ type: 'wheel', P: boxCentre(b), host: p.name, n: axle, ax: parentAxis(c, p, axle), m: { r: s[1] / 2 }, src: 'derived' });
  }
  // handles not already a mover's grip, and held things' handles
  for (const p of topOfKinds(c, HANDLES)) {
    if (gripped.has(p.name) || ancestorGripped(c, p.name, gripped)) continue;
    const b = c.g.world.get(p.name)!;
    const from = p.parent ? boxCentre(c.g.world.get(p.parent)!) : figCtr;
    out.push({ type: 'grip', P: boxCentre(b), host: p.name, n: thinOut(b, from).n, src: 'derived' });
  }
  for (const p of topOfKinds(c, K('held_item'))) {
    const handle = subtreeNames(c, p.name).find((n) => c.kind(n) === 'handle');
    if (handle) continue; // its handle has a grip already
    const b = c.g.world.get(p.name)!;
    out.push({ type: 'grip', P: boxCentre(b), host: p.name, n: [0, 0, 1], src: 'derived' });
  }
  // one grip per hat, at its brim front: hat parts hung from one parent are one hat
  const hats = new Map<string, FigPart[]>();
  for (const p of topOfKinds(c, K('hat'))) hats.set(p.parent ?? '', [...(hats.get(p.parent ?? '') ?? []), p]);
  for (const group of hats.values()) {
    let ub = subtreeBox(c, group[0].name);
    for (const q of group.slice(1)) ub = union(ub, subtreeBox(c, q.name));
    const brim = group.reduce((a, b) => (c.g.world.get(b.name)!.min[1] < c.g.world.get(a.name)!.min[1] ? b : a));
    const ctr = boxCentre(ub);
    const s = boxSize(ub);
    out.push({ type: 'grip', P: [ctr[0], ub.min[1] + 0.1 * s[1], ub.max[2]], host: brim.name, n: [0, 0, 1], src: 'derived' });
  }
  // tips: the far end of a blade, a nozzle or a held thing, away from its grip (or its joint)
  const handleAt = topOfKinds(c, HANDLES).map((p) => boxCentre(c.g.world.get(p.name)!))[0];
  for (const p of topOfKinds(c, K('blade', 'nozzle', 'held_item'))) {
    const sb = subtreeBox(c, p.name);
    const s = boxSize(sb);
    const k = maxAxis(s);
    const ref = handleAt ?? c.g.frames.get(p.name)!.T;
    const lo = boxCentre(sb);
    const hi = boxCentre(sb);
    lo[k] = sb.min[k];
    hi[k] = sb.max[k];
    const P = len3(sub3(lo, ref)) >= len3(sub3(hi, ref)) ? lo : hi;
    const n: Vec3 = [0, 0, 0];
    n[k] = P === hi ? 1 : -1;
    out.push({ type: 'tip', P, host: p.name, n, src: 'derived' });
  }
  // emitters: a flame's top, a nozzle's mouth, a drip's bottom
  for (const p of topOfKinds(c, K('flame', 'nozzle', 'drip'))) {
    const kind = c.kind(p.name)!;
    const b = subtreeBox(c, p.name);
    let n: Vec3 = kind === 'drip' ? [0, -1, 0] : [0, 1, 0];
    if (kind === 'nozzle') {
      const s = boxSize(b);
      const k = maxAxis(s);
      const from = p.parent ? boxCentre(c.g.world.get(p.parent)!) : figCtr;
      n = [0, 0, 0];
      n[k] = boxCentre(b)[k] - from[k] >= 0 ? 1 : -1;
    }
    out.push({ type: 'emit', P: faceCentre(b, n), host: p.name, n, src: 'derived' });
  }
  return out;
}

function ancestorGripped(c: Ctx, name: string, gripped: Set<string>): boolean {
  for (let q = c.part.get(name)?.parent; q; q = c.part.get(q)?.parent) if (gripped.has(q)) return true;
  return false;
}

function lightDraft(c: Ctx, p: FigPart): Draft {
  const b = c.g.world.get(p.name)!;
  const from = p.parent ? boxCentre(c.g.world.get(p.parent)!) : boxCentre(c.g.all);
  return { type: 'light', P: boxCentre(b), host: p.name, n: thinOut(b, from).n, src: 'derived' };
}

/* ----- body plans ----- */

/** The lowest point of a part's solid at rest, figure space. */
function lowestPoint(c: Ctx, name: string): Vec3 {
  const p = c.part.get(name)!;
  const f = c.g.frames.get(name)!;
  let best: Vec3 = [...f.T];
  let y = Infinity;
  for (const q of shapePoints(p)) {
    const w = add3(f.T, apply(f.R, q));
    if (w[1] < y) {
      y = w[1];
      best = w;
    }
  }
  return best;
}

/** Each leg's sole: a foot part in the leg, else the leg's lowest point. Legs are the top thigh parts. */
function legFeet(c: Ctx): Array<{ hip: Vec3; foot: Draft }> {
  const out: Array<{ hip: Vec3; foot: Draft }> = [];
  const feetKinds = K('foot');
  const legs = topOfKinds(c, K('thigh', 'shin', 'foot'));
  for (const leg of legs) {
    const names = subtreeNames(c, leg.name);
    const foot = names.filter((n) => feetKinds.has(c.kind(n)!)).sort((a, b) => c.g.world.get(a)!.min[1] - c.g.world.get(b)!.min[1])[0];
    let d: Draft;
    if (foot) {
      const b = c.g.world.get(foot)!;
      const ctr = boxCentre(b);
      d = { type: 'foot', P: [ctr[0], b.min[1], ctr[2]], host: foot, n: [0, -1, 0], src: 'kit', forceLR: true };
    } else {
      const low = names.filter((n) => shown(c.part.get(n)!)).sort((a, b) => c.g.world.get(a)!.min[1] - c.g.world.get(b)!.min[1])[0] ?? leg.name;
      d = { type: 'foot', P: lowestPoint(c, low), host: low, n: [0, -1, 0], src: 'kit', forceLR: true };
    }
    const hip = c.g.frames.get(leg.name)!.T;
    d.m = { len: round(hip[1] - d.P[1], 1e3) };
    out.push({ hip, foot: d });
  }
  return out;
}

function headPart(c: Ctx): FigPart | undefined {
  return topOfKinds(c, K('head')).sort((a, b) => c.g.world.get(b.name)!.max[1] - c.g.world.get(a.name)!.max[1])[0];
}

function headCentre(c: Ctx, head: FigPart): Draft {
  return { type: 'head', P: boxCentre(c.g.world.get(head.name)!), host: head.name, n: worldDir(c, head.name, [0, 0, 1]), src: 'kit', name: 'head' };
}

/** A body's mouth from its face parts: a jaw or beak's front, else a snout's front underside. */
function muzzleMouth(c: Ctx): Draft | null {
  const jaw = topOfKinds(c, K('jaw'))[0];
  const snout = topOfKinds(c, K('snout')).sort((a, b) => volume(c.g.world.get(b.name)!) - volume(c.g.world.get(a.name)!))[0];
  const part = jaw ?? snout;
  if (!part) return null;
  const b = c.g.world.get(part.name)!;
  const ctr = boxCentre(b);
  const s = boxSize(b);
  const P: Vec3 = jaw ? [ctr[0], ctr[1], b.max[2]] : [ctr[0], ctr[1] - 0.35 * s[1], b.max[2]];
  return { type: 'mouth', P, host: part.name, n: [0, 0, 1], src: 'kit', name: 'mouth' };
}

function bodyDrafts(c: Ctx): Draft[] {
  const rig = c.fig.rig;
  const out: Draft[] = [];
  const torso = topOfKinds(c, K('torso'))[0];
  const head = headPart(c);
  if (rig === 'biped' || (rig === 'prop' && head)) {
    // hands: the palm, where the person kit's hand sockets sit
    for (const h of topOfKinds(c, K('hand'))) {
      const a = c.part.get(h.name)!.size[0];
      const local: Vec3 = [0, -0.5 * a, 0.4 * a];
      const P = worldPt(c, h.name, local);
      let reach = len3(sub3(P, c.g.frames.get(h.name)!.T));
      for (let q: FigPart | undefined = h; q?.parent; q = c.part.get(q.parent)) {
        const k = c.kind(q.parent!);
        if (k !== 'forearm' && k !== 'upper_arm') break;
        reach += len3(sub3(c.g.frames.get(q.name)!.T, c.g.frames.get(q.parent!)!.T));
      }
      out.push({ type: 'hand', P, host: h.name, n: worldDir(c, h.name, [0, 0, 1]), m: { reach: round(reach, 1e3) }, src: 'kit', forceLR: true });
    }
    const feet = legFeet(c);
    for (const f of feet) out.push(f.foot);
    const pelvis = topOfKinds(c, K('pelvis'))[0];
    const len = feet.length ? feet.reduce((s, f) => s + (f.foot.m?.len ?? 0), 0) / feet.length : undefined;
    if (pelvis) out.push({ type: 'hip', P: boxCentre(c.g.world.get(pelvis.name)!), host: pelvis.name, n: [0, -1, 0], ...(len ? { m: { len: round(len, 1e3) } } : {}), src: 'kit', name: 'hip' });
    if (torso) {
      const b = c.g.world.get(torso.name)!;
      const ctr = boxCentre(b);
      const reach = Math.max(0, ...out.filter((d) => d.type === 'hand').map((d) => d.m?.reach ?? 0));
      out.push({ type: 'chest', P: [ctr[0], b.max[1] - boxSize(b)[1] / 3, b.max[2]], host: torso.name, n: [0, 0, 1], ...(reach ? { m: { reach } } : {}), src: 'kit', name: 'chest' });
    }
    if (head) {
      out.push(headCentre(c, head));
      if (rig === 'biped') {
        // the face kit: points on the head's face sphere, where the painted face puts them (face-layout.ts)
        const lb = c.g.local.get(head.name)!;
        const ctr = boxCentre(lb);
        const s = boxSize(lb);
        const pt = (fx: number, fy: number, type: AnchorType, name: string): Draft => {
          const fp = facePoint(s, fx, fy);
          return { type, P: worldPt(c, head.name, add3(ctr, fp.at)), host: head.name, n: worldDir(c, head.name, fp.n), src: 'kit', name };
        };
        out.push(pt(0, FACE.mouthY, 'mouth', 'mouth'));
        out.push(pt(0, FACE.eyeY - 0.12, 'face', 'brow'));
        out.push(pt(0.5, FACE.eyeY - 0.08, 'face', 'templeL'));
        out.push(pt(-0.5, FACE.eyeY - 0.08, 'face', 'templeR'));
        out.push(pt(0, 0.95, 'face', 'chin'));
        out.push(pt(0, FACE.noseY, 'face', 'face'));
      } else {
        const mouth = muzzleMouth(c);
        if (mouth) out.push(mouth);
      }
    }
    return out;
  }
  if (rig === 'quad' || rig === 'dragon') {
    const legs = legFeet(c);
    for (const l of legs) out.push(l.foot);
    if (torso) {
      const b = c.g.world.get(torso.name)!;
      const ctr = boxCentre(b);
      const hind = [...legs].sort((a, b2) => a.hip[2] - b2.hip[2]).slice(0, 2);
      if (hind.length) {
        const P: Vec3 = [hind.reduce((s, l) => s + l.hip[0], 0) / hind.length, hind.reduce((s, l) => s + l.hip[1], 0) / hind.length, hind.reduce((s, l) => s + l.hip[2], 0) / hind.length];
        const len = hind.reduce((s, l) => s + (l.foot.m?.len ?? 0), 0) / hind.length;
        out.push({ type: 'hip', P, host: torso.name, n: [0, -1, 0], m: { len: round(len, 1e3) }, src: 'kit', name: 'hip' });
      } else out.push({ type: 'hip', P: ctr, host: torso.name, n: [0, -1, 0], src: 'kit', name: 'hip' });
      out.push({ type: 'chest', P: [ctr[0], b.max[1] - boxSize(b)[1] / 3, b.max[2]], host: torso.name, n: [0, 0, 1], src: 'kit', name: 'chest' });
    }
    if (head) out.push(headCentre(c, head));
    const mouth = muzzleMouth(c);
    if (mouth) out.push(mouth);
    return out;
  }
  if (rig === 'bird' || rig === 'bug') {
    for (const l of legFeet(c)) out.push(l.foot);
    if (torso) {
      const ctr = boxCentre(c.g.world.get(torso.name)!);
      out.push({ type: 'hip', P: ctr, host: torso.name, n: [0, -1, 0], src: 'kit', name: 'hip' });
      out.push({ type: 'chest', P: ctr, host: torso.name, n: [0, 0, 1], src: 'kit', name: 'chest' });
    }
    if (head) out.push(headCentre(c, head));
    else if (torso) {
      const b = c.g.world.get(torso.name)!;
      const ctr = boxCentre(b);
      out.push({ type: 'head', P: [ctr[0], ctr[1], b.max[2] - boxSize(b)[2] / 4], host: torso.name, n: [0, 0, 1], src: 'kit', name: 'head' });
    }
    const jaw = rig === 'bird' ? muzzleMouth(c) : null;
    if (jaw) out.push(jaw);
    else {
      const hp = head ?? torso;
      if (hp) {
        const b = c.g.world.get(hp.name)!;
        const ctr = boxCentre(b);
        out.push({ type: 'mouth', P: [ctr[0], ctr[1], b.max[2]], host: hp.name, n: [0, 0, 1], src: 'kit', name: 'mouth' });
      }
    }
    return out;
  }
  if (rig === 'fish' && torso) {
    const b = c.g.world.get(torso.name)!;
    const ctr = boxCentre(b);
    const s = boxSize(b);
    out.push({ type: 'hip', P: ctr, host: torso.name, n: [0, -1, 0], src: 'kit', name: 'hip' });
    out.push({ type: 'chest', P: ctr, host: torso.name, n: [0, 0, 1], src: 'kit', name: 'chest' });
    out.push({ type: 'head', P: [ctr[0], ctr[1], b.max[2] - s[2] / 6], host: torso.name, n: [0, 0, 1], src: 'kit', name: 'head' });
    out.push({ type: 'mouth', P: [ctr[0], ctr[1], b.max[2]], host: torso.name, n: [0, 0, 1], src: 'kit', name: 'mouth' });
    return out;
  }
  if (rig === 'snake') {
    const hp = head ?? topOfKinds(c, K('segment'))[0];
    if (hp) {
      out.push(headCentre(c, hp));
      const lb = c.g.local.get(hp.name)!;
      const ctr = boxCentre(lb);
      out.push({ type: 'mouth', P: worldPt(c, hp.name, [ctr[0], ctr[1], lb.max[2]]), host: hp.name, n: worldDir(c, hp.name, [0, 0, 1]), src: 'kit', name: 'mouth' });
    }
  }
  return out;
}

/* ----- merging, naming, storing ----- */

function hostSize(c: Ctx, host: string): number {
  const b = host ? c.g.local.get(host)! : c.g.all;
  return Math.max(...boxSize(b));
}

const OPENINGS = new Set<AnchorType>(['slot', 'inside', 'pocket']);

function merge(c: Ctx, author: Draft[], derived: Draft[]): Draft[] {
  const used = new Set<Draft>();
  const out: Draft[] = [];
  for (const a of author) {
    let best: Draft | null = null;
    let bd = Infinity;
    for (const d of derived) {
      if (used.has(d) || d.type !== a.type || d.sock) continue;
      const dist = len3(sub3(d.P, a.P));
      const lim = Math.max(OPENINGS.has(d.type) && d.ext ? 0.5 * d.ext[0] : 0, 0.25 * hostSize(c, d.host));
      if (dist <= lim + 1e-9 && dist < bd) {
        bd = dist;
        best = d;
      }
    }
    if (best) {
      used.add(best);
      best.sock = a.sock;
      best.src = 'author';
    } else out.push(a);
  }
  // derived duplicates: the same type on the same host at the same spot (a bench's seat part and its sittable top)
  const kept: Draft[] = [];
  for (const d of derived) {
    if (!d.sock && kept.some((k) => k.type === d.type && k.host === d.host && len3(sub3(k.P, d.P)) < 0.1 * hostSize(c, d.host))) continue;
    kept.push(d);
  }
  return [...kept, ...out];
}

const SIDE_LETTER: Record<Side, string> = { l: 'L', r: 'R', c: '' };

function nameAll(c: Ctx, drafts: Draft[]): Array<Draft & { side: Side; name: string }> {
  const halfW = c.fig.halfW;
  const items = drafts.map((d) => ({ ...d, side: (d.forceLR ? (d.P[0] >= 0 ? 'l' : 'r') : sideOf(d.P[0], halfW)) as Side }));
  items.sort((a, b) => canonicalCompare(a.P, b.P) || ANCHOR_TYPES.indexOf(a.type) - ANCHOR_TYPES.indexOf(b.type));
  const taken = new Set<string>();
  const named = new Map<(typeof items)[number], string>();
  // fixed names first (the derived top and base, body points), then everything else in canonical order
  for (const d of items)
    if (d.name && !taken.has(d.name)) {
      taken.add(d.name);
      named.set(d, d.name);
    }
  const next = new Map<string, number>();
  for (const d of items) {
    if (named.has(d)) continue;
    const base = d.name ?? d.type + SIDE_LETTER[d.side];
    // other tops start at 2 (the derived one is plain `top`), and so does a second body point of a name
    let i = next.get(base) ?? (d.type === 'top' || d.name ? 2 : 1);
    let name = i === 1 ? base : `${base}${i}`;
    while (taken.has(name)) name = `${base}${++i}`;
    next.set(base, i + 1);
    taken.add(name);
    named.set(d, name);
  }
  return items.map((d) => ({ ...d, name: named.get(d)! }));
}

function toAnchor(c: Ctx, d: Draft & { side: Side; name: string }): FigAnchor {
  let u: Vec3;
  let n: Vec3 | undefined;
  if (!d.host) {
    const ctr = boxCentre(c.g.all);
    const s = boxSize(c.g.all);
    u = [0, 1, 2].map((i) => (s[i] > 1e-6 ? (d.P[i] - ctr[i]) / s[i] : 0)) as Vec3;
    n = d.n;
  } else {
    const f = c.g.frames.get(d.host)!;
    const lb = c.g.local.get(d.host)!;
    const Rt = transpose(f.R);
    const l = apply(Rt, sub3(d.P, f.T));
    const ctr = boxCentre(lb);
    const s = boxSize(lb);
    u = [0, 1, 2].map((i) => (s[i] > 1e-6 ? (l[i] - ctr[i]) / s[i] : 0)) as Vec3;
    n = d.n ? apply(Rt, d.n) : undefined;
  }
  const a = { name: d.name, type: d.type, on: d.host, u: r3(u, 1e4) } as FigAnchor;
  if (n) a.n = r3(unit3(n), 1e3);
  if (d.ext) a.ext = r3(d.ext, 1e3);
  if (d.ax) a.ax = d.ax;
  a.side = d.side;
  if (d.slots && d.slots !== 1) a.slots = d.slots;
  if (d.m && Object.keys(d.m).length) {
    const m: FigAnchor['m'] = {};
    for (const [k, v] of Object.entries(d.m)) if (v !== undefined && Number.isFinite(v)) (m as Record<string, number>)[k] = round(v, 1e3);
    a.m = m;
  }
  const kind = d.host ? c.kind(d.host) : undefined;
  if (kind) a.kind = kind;
  a.src = d.src;
  if (d.sock) a.sock = d.sock;
  return a;
}

/** A holdable thing with no grip of its own (no handle, nothing it opens by) is held by its centre (§1.4): a ball,
 *  a slice of bread, a phone. Its grip is the middle of its box, facing forward. */
function centreGrip(c: Ctx, derived: readonly Draft[]): Draft | null {
  if (!c.traits.holdable || derived.some((d) => d.type === 'grip')) return null;
  return { type: 'grip', P: boxCentre(c.g.all), host: '', n: [0, 0, 1], src: 'derived' };
}

/** Derive a figure's anchors (not memoised; use anchorsOf). */
export function deriveAnchors(fig: Figure, traits: AnchorTraits = traitsOf(fig)): AnchorSet {
  const g = restGeometry(fig);
  const tags = partKinds(fig);
  const part = new Map(fig.parts.map((p) => [p.name, p]));
  const kids = new Map<string, FigPart[]>();
  for (const p of fig.parts) if (p.parent) kids.set(p.parent, [...(kids.get(p.parent) ?? []), p]);
  const c: Ctx = { fig, g, kind: (n) => tags.get(n)?.kind, part, kids, drafts: [], traits };
  const top = deriveTop(c);
  const socks = socketDrafts(c);
  const openings = openingDrafts(c, socks);
  const rim = rimDraft(c, socks, openings);
  const derived: Draft[] = [deriveBase(c), top, ...openings, ...(rim ? [rim] : []), ...seatDrafts(c, top), ...standDrafts(c), ...mechanismDrafts(c), ...bodyDrafts(c)];
  const grip = centreGrip(c, derived);
  if (grip) derived.push(grip);
  const merged = merge(c, socks, derived);
  const list = nameAll(c, merged)
    .map((d) => toAnchor(c, d))
    .sort((a, b) => canonicalCompare(anchorRest(fig, a), anchorRest(fig, b)) || ANCHOR_TYPES.indexOf(a.type) - ANCHOR_TYPES.indexOf(b.type) || (a.name < b.name ? -1 : 1));
  return { v: ANCHORS_VERSION, list, sig: signature(list), hash: hashAnchors(list) };
}

let memo = new WeakMap<Figure, AnchorSet>();
/** A figure's anchors, derived once and memoised per figure object. */
export function anchorsOf(fig: Figure): AnchorSet {
  let s = memo.get(fig);
  if (!s) {
    s = deriveAnchors(fig);
    memo.set(fig, s);
  }
  return s;
}

/** Sorted multiset of type:side:hostKind. */
export function signature(list: FigAnchor[]): string {
  return list
    .map((a) => `${a.type}:${a.side ?? 'c'}:${a.kind ?? '-'}`)
    .sort()
    .join(',');
}

/** Canonical JSON: keys sorted, so equal sets hash equal whatever order fields were written in. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as object)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
export function hashAnchors(list: FigAnchor[]): string {
  return sha256(canonicalJson(list)).slice(0, 16);
}

/* ----- where an anchor is ----- */

/** An anchor's point in its host's joint frame. */
export function anchorLocal(fig: Figure, a: Pick<FigAnchor, 'on' | 'u'>): Vec3 {
  const g = restGeometry(fig);
  const b = a.on ? g.local.get(a.on) : g.all;
  if (!b) return [0, 0, 0];
  const ctr = boxCentre(b);
  const s = boxSize(b);
  return [ctr[0] + a.u[0] * s[0], ctr[1] + a.u[1] * s[1], ctr[2] + a.u[2] * s[2]];
}

/** An anchor's rest point in figure space. */
export function anchorRest(fig: Figure, a: Pick<FigAnchor, 'on' | 'u'>): Vec3 {
  const l = anchorLocal(fig, a);
  if (!a.on) return l;
  const f = restGeometry(fig).frames.get(a.on);
  return f ? add3(f.T, apply(f.R, l)) : l;
}

/** An anchor's point and normal in figure space for posed frames (from solve()). */
export function anchorPosed(fig: Figure, a: FigAnchor, frames: Map<string, { R: M3; T: Vec3 }>): { at: Vec3; n?: Vec3 } {
  const l = anchorLocal(fig, a);
  if (!a.on) return { at: l, n: a.n };
  const f = frames.get(a.on);
  if (!f) return { at: anchorRest(fig, a), n: a.n };
  return { at: add3(f.T, apply(f.R, l)), n: a.n ? apply(f.R, a.n) : undefined };
}

/* ----- v1's sockets, until scale-out ----- */

/** An anchor by canonical name, else by the author socket name it keeps in `sock` (v1's lookups). */
export function anchorByName(fig: Figure, name: string): FigAnchor | undefined {
  const list = anchorsOf(fig).list;
  return list.find((a) => a.name === name) ?? list.find((a) => a.sock === name);
}
/** For a v1 socket name (or an anchor name), the author socket behind it (its yaw, its kind). */
export function authorSocket(fig: Figure, name: string): Socket | undefined {
  const own = fig.sockets?.find((s) => s.name === name);
  if (own) return own;
  const a = anchorsOf(fig).list.find((x) => x.name === name);
  return a?.sock ? fig.sockets?.find((s) => s.name === a.sock) : undefined;
}
/** A v1 name as stored on attachments: the canonical name of the anchor it means. A v1 click list's names are the
 *  author's, so the socket of that name wins over a canonical name that happens to match another anchor. */
export function v1AnchorName(fig: Figure, name: string): string | undefined {
  const list = anchorsOf(fig).list;
  return (list.find((a) => a.sock === name) ?? list.find((a) => a.name === name))?.name;
}

/* ----- resolution: references, cardinality, loud errors (§1.6, §3.2) ----- */

export const ANCHOR_REF = /^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,40}|@[a-z]{2,8}(:[lrc])?|%[a-z_]{2,16}(:[lrc])?(\.[a-z]{2,8})?)?$/;
export interface AnchorRef {
  role: string;
  /** role.name */
  name?: string;
  /** role@type */
  type?: AnchorType;
  side?: Side;
  /** role%kind, with .type in `sub` */
  kind?: PartKind;
  sub?: AnchorType;
}
export function parseAnchorRef(ref: string): AnchorRef | null {
  if (!ANCHOR_REF.test(ref)) return null;
  const m = /^([A-Za-z0-9_]+)(?:\.([A-Za-z0-9_]+)|@([a-z]+)(?::([lrc]))?|%([a-z_]+)(?::([lrc]))?(?:\.([a-z]+))?)?$/.exec(ref);
  if (!m) return null;
  const [, role, name, type, tside, kind, kside, sub] = m;
  if (name) return { role, name };
  if (type) return isAnchorType(type) ? { role, type, ...(tside ? { side: tside as Side } : {}) } : null;
  if (kind) {
    if (!isKind(kind) || (sub && !isAnchorType(sub))) return null;
    return { role, kind, ...(kside ? { side: kside as Side } : {}), ...(sub ? { sub: sub as AnchorType } : {}) };
  }
  return { role };
}
const isKind = (k: string): k is PartKind => isPartKind(k);

/** Field classes (§3.2): how many matches a reference may have, and what none means. */
export type FieldClass = 'place' | 'point' | 'part' | 'test' | 'set';

export class AnchorError extends Error {
  constructor(
    readonly code: WarnCode,
    msg: string,
  ) {
    super(`${code}: ${msg}`);
  }
}
const STRICT_CODES = new Set<WarnCode>(['ANCHOR_MISSING', 'ANCHOR_AMBIGUOUS', 'NAME_IN_SHARED', 'BIND_FAILED', 'STEP_SKIPPED', 'NO_CLIP']);
/** Whether coded warnings that should never happen are thrown (ANCHORS_STRICT=1: dev, tests, CI, the harness). */
export function anchorsStrict(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.ANCHORS_STRICT === '1';
}
export function isStrictCode(code: WarnCode): boolean {
  return STRICT_CODES.has(code);
}

export interface ResolveOpts {
  /** 'shared' programs may not name parts (NAME_IN_SHARED); 'thing' programs and streamed steps may. */
  cls?: 'thing' | 'shared';
  /** Throw strict codes instead of returning them (default: ANCHORS_STRICT=1). */
  strict?: boolean;
  /** Place fields: whether an anchor has a free slot (occupancy, §1.8). Default every anchor is free. */
  free?: (a: FigAnchor) => boolean;
  /** Place fields: the extents of the thing to put there, metres, for the fit test of openings. */
  item?: Vec3;
  /** The owner's scale (openings are stored at scale 1). */
  scale?: number;
}
export type Resolved = { ok: true; ref: AnchorRef; anchors: FigAnchor[]; part?: string; parts?: string[] } | { ok: false; ref?: AnchorRef; code: WarnCode; msg: string };

/** Whether something with these extents fits an opening (only openings test fit; anything fits a seat or a top). */
export function fitsAnchor(a: FigAnchor, item: Vec3, scale = 1): boolean {
  if (!OPENINGS.has(a.type) || !a.ext) return true;
  const e = [...item].map(Math.abs).sort((x, y) => x - y);
  return e[0] <= a.ext[0] * scale + 1e-9 && e[1] <= a.ext[1] * scale + 1e-9;
}

/** How deep a thing of height `h` sinks into an opening (a slice in a toaster sticks out). */
export function sinkDepth(a: FigAnchor, h: number, scale = 1): number {
  const depth = (a.ext?.[2] ?? Infinity) * scale;
  return Math.min(0.6 * h, 0.9 * depth);
}

/** The parts a kind reference names: the highest such parts, and the hat parts hung from one parent as one. */
export function partsOfKind(fig: Figure, kind: PartKind, side?: Side): string[][] {
  const tags = partKinds(fig);
  const part = new Map(fig.parts.map((p) => [p.name, p]));
  const isK = (n: string | undefined) => n !== undefined && tags.get(n)?.kind === kind;
  const tops = fig.parts.filter((p) => {
    if (!isK(p.name)) return false;
    for (let q = p.parent; q; q = part.get(q)?.parent) if (isK(q)) return false;
    return true;
  });
  const g = restGeometry(fig);
  const groups: string[][] = [];
  if (kind === 'hat') {
    const by = new Map<string, string[]>();
    for (const p of tops) by.set(p.parent ?? '', [...(by.get(p.parent ?? '') ?? []), p.name]);
    groups.push(...by.values());
  } else for (const p of tops) groups.push([p.name]);
  if (!side) return groups;
  return groups.filter((gr) => {
    let b = g.world.get(gr[0])!;
    for (const n of gr.slice(1)) b = union(b, g.world.get(n)!);
    return sideOf(boxCentre(b)[0], fig.halfW) === side;
  });
}

function subtreeOf(fig: Figure, roots: string[]): Set<string> {
  const keep = new Set(roots);
  for (const p of fig.parts) if (p.parent && keep.has(p.parent)) keep.add(p.name);
  return keep;
}

/**
 * The anchors a reference names on a figure, with the field's cardinality rule applied: point and part fields
 * need exactly one (else ANCHOR_AMBIGUOUS or ANCHOR_MISSING), a place field takes the first free one that fits in
 * canonical order (else NO_SLOT), test and set fields take all. Names match exactly; nothing prefix-matches. A
 * part name wins only in a part field, and only in a thing program or a streamed step.
 */
export function resolveAnchor(fig: Figure, ref: string, field: FieldClass, opts: ResolveOpts = {}): Resolved {
  const res = resolveIn(fig, anchorsOf(fig), ref, field, opts);
  if (!res.ok && (opts.strict ?? anchorsStrict()) && isStrictCode(res.code)) throw new AnchorError(res.code, res.msg);
  return res;
}

/** resolveAnchor over any anchor set (a structure's has no parts: `fig` is null). */
export function resolveIn(fig: Figure | null, set: AnchorSet, ref: string, field: FieldClass, opts: ResolveOpts = {}): Resolved {
  const r = parseAnchorRef(ref);
  if (!r) return { ok: false, code: 'ANCHOR_MISSING', msg: `"${ref}" is not an anchor reference` };
  const list = set.list;
  const one = (anchors: FigAnchor[], what: string): Resolved => {
    if (field === 'test' || field === 'set') return { ok: true, ref: r, anchors };
    if (field === 'place') {
      const scale = opts.scale ?? 1;
      const pick = anchors.find((a) => (opts.free ? opts.free(a) : true) && (!opts.item || fitsAnchor(a, opts.item, scale)));
      if (!anchors.length) return { ok: false, ref: r, code: 'ANCHOR_MISSING', msg: `no ${what}` };
      return pick ? { ok: true, ref: r, anchors: [pick] } : { ok: false, ref: r, code: 'NO_SLOT', msg: `no free ${what} that fits` };
    }
    if (!anchors.length) return { ok: false, ref: r, code: 'ANCHOR_MISSING', msg: `no ${what}` };
    if (anchors.length > 1) return { ok: false, ref: r, code: 'ANCHOR_AMBIGUOUS', msg: `${what} matches ${anchors.map((a) => a.name).join(', ')}` };
    return { ok: true, ref: r, anchors, ...(field === 'part' && anchors[0].on ? { part: anchors[0].on } : {}) };
  };
  if (r.name !== undefined) {
    const isPart = !!fig?.parts.some((p) => p.name === r.name);
    const canon = list.find((a) => a.name === r.name);
    if (field === 'part' && isPart) {
      if (opts.cls === 'shared') return { ok: false, ref: r, code: 'NAME_IN_SHARED', msg: `part name "${r.name}" in a shared program` };
      return { ok: true, ref: r, anchors: [], part: r.name };
    }
    if (canon) return one([canon], `anchor ${r.name}`);
    if (isPart) {
      if (opts.cls === 'shared') return { ok: false, ref: r, code: 'NAME_IN_SHARED', msg: `part name "${r.name}" in a shared program` };
      return { ok: true, ref: r, anchors: [], part: r.name };
    }
    return { ok: false, ref: r, code: 'ANCHOR_MISSING', msg: `no anchor or part "${r.name}"` };
  }
  if (r.type) {
    let anchors = list.filter((a) => a.type === r.type && (!r.side || a.side === r.side));
    if (r.type === 'top' && (field === 'place' || field === 'point' || field === 'part')) anchors = anchors.filter((a) => a.name === 'top');
    return one(anchors, `@${r.type}${r.side ? ':' + r.side : ''}`);
  }
  if (r.kind) {
    if (!fig) return { ok: false, ref: r, code: 'ANCHOR_MISSING', msg: `no parts of kind ${r.kind}` };
    const groups = partsOfKind(fig, r.kind, r.side);
    const what = `%${r.kind}${r.side ? ':' + r.side : ''}`;
    if (r.sub) {
      const keep = subtreeOf(fig, groups.flat());
      return one(
        list.filter((a) => a.type === r.sub && keep.has(a.on)),
        `${what}.${r.sub}`,
      );
    }
    if (field === 'test' || field === 'set') return { ok: true, ref: r, anchors: [], parts: groups.flat() };
    if (!groups.length) return { ok: false, ref: r, code: 'ANCHOR_MISSING', msg: `no ${what}` };
    if (groups.length > 1) return { ok: false, ref: r, code: 'ANCHOR_AMBIGUOUS', msg: `${what} matches ${groups.map((gr) => gr.join('+')).join(', ')}` };
    return { ok: true, ref: r, anchors: [], part: groups[0][0], parts: groups[0] };
  }
  return { ok: true, ref: r, anchors: [] };
}

/* ----- class contracts (§1.4) ----- */

export interface ContractMiss {
  cls: string;
  need: string;
}
/** The classes a figure is in and the anchors each one lacks (an empty list passes). */
export function checkContract(fig: Figure, set: AnchorSet = anchorsOf(fig), traits: AnchorTraits = traitsOf(fig)): { classes: string[]; missing: ContractMiss[] } {
  const list = set.list;
  const has = (name: string) => list.some((a) => a.name === name);
  const count = (type: AnchorType) => list.filter((a) => a.type === type).length;
  const classes: string[] = ['thing'];
  const missing: ContractMiss[] = [];
  const need = (cls: string, ok: boolean, what: string) => {
    if (!ok) missing.push({ cls, need: what });
  };
  need('thing', has('base'), 'base');
  need('thing', has('top'), 'top');
  const tags = partKinds(fig);
  const kinds = new Set([...tags.values()].map((t) => t.kind));
  const rig = fig.rig;
  if (rig === 'biped') {
    classes.push('biped');
    for (const n of ['handL', 'handR', 'footL', 'footR', 'hip', 'chest', 'head', 'mouth', 'brow', 'templeL', 'templeR', 'chin', 'face']) need('biped', has(n), n);
  } else if (rig === 'quad' || rig === 'dragon') {
    classes.push(rig);
    need(rig, count('foot') >= 4, 'four feet');
    for (const n of ['hip', 'head', 'mouth']) need(rig, has(n), n);
  } else if (rig === 'bird') {
    classes.push('bird');
    need('bird', count('foot') >= 2, 'two feet');
    for (const n of ['head', 'mouth']) need('bird', has(n), n);
  } else if (rig === 'bug') {
    classes.push('bug');
    need('bug', count('foot') >= 4, 'four feet or more');
    for (const n of ['head', 'mouth']) need('bug', has(n), n);
  } else if (rig === 'fish' || rig === 'snake') {
    classes.push(rig);
    for (const n of ['head', 'mouth']) need(rig, has(n), n);
  } else if (traits.alive) {
    classes.push('prop creature');
    need('prop creature', has('head'), 'head');
    need('prop creature', count('foot') > 0 || has('base'), 'feet or a base');
  }
  if (traits.rideable && traits.alive) {
    classes.push('mount');
    need('mount', list.some((a) => a.type === 'seat' && a.kind === 'torso'), 'a back seat');
    need('mount', has('head'), 'head');
    need('mount', count('foot') > 0, 'feet');
  }
  if (traits.sittable) {
    classes.push('seating');
    need('seating', count('seat') >= 1, 'a seat');
  }
  if ((count('slot') || count('inside')) && traits.electric) {
    classes.push('slotted appliance');
    need('slotted appliance', count('slider') + count('spinner') > 0 || kinds.has('button') || kinds.has('knob'), 'a slider, button or knob');
  }
  const movers = list.filter((a) => a.type === 'hinge' || a.type === 'slider');
  if (movers.length || traits.openable) {
    classes.push('openable');
    for (const m of movers) {
      const own = subtreeOf(fig, [m.on]);
      need('openable', list.some((a) => a.type === 'grip' && own.has(a.on)), `a grip on ${m.name}`);
    }
    if (traits.openable) need('openable', movers.length > 0, 'a hinge or slider');
  }
  if (traits.holdable) {
    classes.push('holdable');
    need('holdable', count('grip') > 0, 'a grip (a handle, else its centre)');
  }
  if (traits.rideable && !traits.alive) {
    classes.push('vehicle');
    need('vehicle', count('seat') + count('stand') > 0, 'a seat or a stand');
  }
  if (traits.container) {
    classes.push('container');
    need('container', count('inside') + count('mouth') > 0, 'inside or a rim');
  }
  if (kinds.has('hat')) {
    classes.push('hat');
    const hats = subtreeOf(fig, partsOfKind(fig, 'hat').flat());
    need('hat', list.some((a) => a.type === 'grip' && hats.has(a.on)), 'a grip at the brim');
  }
  return { classes, missing };
}

/* ----- SHA-256 (sync, for hashes in shared code) ----- */

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
export function sha256(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const len = bytes.length;
  const blocks = Math.ceil((len + 9) / 64);
  const buf = new Uint8Array(blocks * 64);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, Math.floor((len * 8) / 0x100000000));
  view.setUint32(buf.length - 4, (len * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(b * 64 + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, bb, cc, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & bb) ^ (a & cc) ^ (bb & cc);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = cc;
      cc = bb;
      bb = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + bb) >>> 0;
    h[2] = (h[2] + cc) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}
