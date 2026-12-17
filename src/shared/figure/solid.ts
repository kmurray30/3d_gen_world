/**
 * Solid things are solid (docs/universal-rules.md, row 12). A figure is built from closed solids, but a thing that
 * holds things (a microwave, an oven, a drawer, a box) was often drawn as one solid block with a door stuck on its
 * front: open the door and there is a flat face, put a phone in and it vanishes into the block. This pass gives
 * every such container a defined interior, generically, when the figure is built:
 *
 * - a solid box that buries an `inside` socket (or a seat behind a door: a booth, a box-bodied cab) becomes a shell: walls, floor, roof and back, with a darker lining
 *   on the inside, open on the face its door (or lid, or flap) covers, behind a frame where the door does not
 *   reach; a drawer (the socket rides the box, or the box slides) opens at the top;
 * - whatever stood inside the block (a turntable, a lamp, a shelf) and dipped into the new floor stands on it, and
 *   so does the socket, so things put inside sit on the floor.
 *
 * It also holds the render-free geometry the solidity audit uses (tests/unit/solid.test.ts): the figure's solid
 * field at rest or with its openers open, and where its sockets are.
 *
 * Pure and deterministic; no Three.js.
 */
import type { FigPart, Figure, Socket, Vec3 } from './types';
import { apply, euler, mul, solve, toEuler, transpose, type Frame, type M3 } from './math';
import { partSdf } from './sculpt';

const EPS = 1e-4;

/** A solid part placed at rest: figure space -> solid local is q = Rt (p - o). */
export interface Placed {
  part: FigPart;
  R: M3;
  Rt: M3;
  o: Vec3;
}

/** Joint turns and nudges that open every opener (doors and lids swung, drawers slid out). */
export function openPose(fig: Figure): { j: Record<string, Vec3>; t: Record<string, Vec3> } {
  const j: Record<string, Vec3> = {};
  const t: Record<string, Vec3> = {};
  const ax = (a: 'x' | 'y' | 'z' | undefined, v: number): Vec3 => (a === 'x' ? [v, 0, 0] : a === 'z' ? [0, 0, v] : a === 'y' || a === undefined ? [0, v, 0] : [0, 0, 0]);
  for (const p of fig.parts) {
    const m = p.mover;
    if (!m) continue;
    if (m.kind === 'swing') j[p.name] = ax(m.axis ?? 'y', m.amount ?? 100);
    else if (m.kind === 'slide') t[p.name] = ax(m.axis ?? 'z', m.amount ?? 0.3);
  }
  return { j, t };
}

/** Every drawn solid of a figure in a pose (rest when none). */
export function placeParts(fig: Figure, pose?: { j?: Record<string, Vec3>; t?: Record<string, Vec3> }): Placed[] {
  const frames = solve(fig, pose);
  const out: Placed[] = [];
  for (const p of fig.parts) {
    if (p.only === 'paper' || p.role === 'face' || p.scale === 0 || Math.min(...p.size) <= 0) continue;
    const f = frames.get(p.name)!;
    const R = mul(f.R, euler(p.srot));
    const off = apply(f.R, p.off ?? [0, 0, 0]);
    out.push({ part: p, R, Rt: transpose(R), o: [f.T[0] + off[0], f.T[1] + off[1], f.T[2] + off[2]] });
  }
  return out;
}

/** The signed distance to the nearest solid of the figure (negative inside one). */
export function solidField(placed: Placed[]): (p: Vec3) => number {
  const sdfs = placed.map((q) => ({ q, f: partSdf(q.part) }));
  return (p) => {
    let best = Infinity;
    for (const { q, f } of sdfs) {
      const l = apply(q.Rt, [p[0] - q.o[0], p[1] - q.o[1], p[2] - q.o[2]]);
      const d = f(l[0], l[1], l[2]);
      if (d < best) best = d;
    }
    return best;
  };
}

/** A socket's spot in figure space at rest (or in `frames`). */
export function socketPoint(fig: Figure, s: Socket, frames: Map<string, Frame> = solve(fig)): Vec3 {
  const f = s.part ? frames.get(s.part) : undefined;
  if (!f) return s.at;
  const r = apply(f.R, s.at);
  return [f.T[0] + r[0], f.T[1] + r[1], f.T[2] + r[2]];
}

const darken = (hex: string, k: number): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * k));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
};

/** Is figure point p inside the box solid (shrunk by `inset` on every side)? */
function inBox(q: Placed, p: Vec3, inset = EPS): boolean {
  const l = apply(q.Rt, [p[0] - q.o[0], p[1] - q.o[1], p[2] - q.o[2]]);
  return [0, 1, 2].every((i) => Math.abs(l[i]) < q.part.size[i] / 2 - inset);
}

const descends = (fig: Figure, p: FigPart, anc: string): boolean => {
  for (let q: FigPart | undefined = p; q; q = q.parent ? fig.parts.find((x) => x.name === q!.parent) : undefined) if (q.name === anc) return true;
  return false;
};

/** Which face of the box the thing opens on: [axis, sign] in the box's own frame, with the opening's rectangle
 *  on it ([lo, hi] along the face's other two axes), or null for a box with nothing opening it (left closed). */
function openFace(fig: Figure, q: Placed, placed: Placed[], socket: Socket): { axis: number; sign: number; rect?: [[number, number], [number, number]] } | null {
  const half = q.part.size.map((v) => v / 2);
  // a drawer, or a tray that slides: open at the top (the box's axis nearest the figure's up)
  if ((socket.part && descends(fig, q.part, socket.part)) || q.part.mover?.kind === 'slide' || fig.parts.some((p) => p.mover?.kind === 'slide' && descends(fig, q.part, p.name))) {
    const up = [q.R[3], q.R[4], q.R[5]];
    const axis = [0, 1, 2].reduce((b, i) => (Math.abs(up[i]) > Math.abs(up[b]) ? i : b), 0);
    return { axis, sign: Math.sign(up[axis]) || 1 };
  }
  // the opener nearest one of the box's faces, just outside it: a door, a lid, a flap
  let best: { axis: number; sign: number; d: number; lo: Vec3; hi: Vec3 } | null = null;
  const onFace: Array<{ axis: number; sign: number; lo: Vec3; hi: Vec3 }> = [];
  for (const o of placed) {
    const p = o.part;
    if (p === q.part || descends(fig, q.part, p.name)) continue;
    const opener = (p.mover && (p.mover.kind === 'swing' || p.mover.kind === 'slide')) || p.piece;
    if (!opener) continue;
    // the opener's corners in the box's frame
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const c = apply(o.R, [(sx * p.size[0]) / 2, (sy * p.size[1]) / 2, (sz * p.size[2]) / 2]);
      const l = apply(q.Rt, [o.o[0] + c[0] - q.o[0], o.o[1] + c[1] - q.o[1], o.o[2] + c[2] - q.o[2]]);
      for (let i = 0; i < 3; i++) {
        lo[i] = Math.min(lo[i], l[i]);
        hi[i] = Math.max(hi[i], l[i]);
      }
    }
    const centre = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2);
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [-1, 1]) {
        // it must cover part of that face, and sit at it (not deep inside or far out)
        const others = [0, 1, 2].filter((i) => i !== axis);
        if (others.some((i) => hi[i] < -half[i] || lo[i] > half[i])) continue;
        const d = Math.abs(centre[axis] - sign * half[axis]);
        const thick = hi[axis] - lo[axis];
        if (d > Math.max(thick, 0.15 * Math.min(...q.part.size))) continue;
        onFace.push({ axis, sign, lo, hi });
        if (!best || d < best.d) best = { axis, sign, d, lo, hi };
      }
    }
  }
  if (!best) return null;
  // every opener on that face (a box's two flaps, a cupboard's pair of doors) opens it together
  const others = [0, 1, 2].filter((i) => i !== best.axis);
  const rect = others.map((i) => [best.lo[i], best.hi[i]] as [number, number]) as [[number, number], [number, number]];
  for (const o of onFace) {
    if (o.axis !== best.axis || o.sign !== best.sign) continue;
    others.forEach((i, k) => {
      rect[k][0] = Math.min(rect[k][0], o.lo[i]);
      rect[k][1] = Math.max(rect[k][1], o.hi[i]);
    });
  }
  return { axis: best.axis, sign: best.sign, rect };
}

/**
 * Turn one solid box into a lined shell open on `face` (closed when null). Returns the new parts (the box keeps its
 * name, joint and children as the back wall; the rest hang off it) and the cavity's floor height in its frame.
 */
function shell(q: Placed, face: ReturnType<typeof openFace>, frames: Map<string, Frame>): { parts: FigPart[]; floor: number } {
  const p = q.part;
  const size = p.size;
  const half = size.map((v) => v / 2);
  const t = Math.max(0.004, Math.min(0.08, 0.07 * Math.min(...size)));
  const wall = t * 0.65;
  const lining = t - wall;
  const inner = darken(p.color, 0.55);
  const f = frames.get(p.name)!;
  const S = euler(p.srot);
  const axis = face?.axis ?? 2;
  const sign = face?.sign ?? 1;
  // slab boxes in the box's own frame: [centre, size]
  const slabs: Array<{ c: Vec3; s: Vec3; color: string; ink: boolean; name: string }> = [];
  const slab = (lo: Vec3, hi: Vec3, color: string, ink: boolean, name: string) => {
    if ([0, 1, 2].some((i) => hi[i] - lo[i] < 1e-4)) return;
    slabs.push({ c: [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2) as Vec3, s: [0, 1, 2].map((i) => hi[i] - lo[i]) as Vec3, color, ink, name });
  };
  const box = (a: number, sgn: number, depth: number, inset: number): [Vec3, Vec3] => {
    const lo: Vec3 = [-half[0] + inset, -half[1] + inset, -half[2] + inset];
    const hi: Vec3 = [half[0] - inset, half[1] - inset, half[2] - inset];
    if (sgn > 0) lo[a] = half[a] - inset - depth;
    else hi[a] = -half[a] + inset + depth;
    return [lo, hi];
  };
  // the back wall (opposite the opening) is the original part: it spans the whole face
  const faces: Array<[number, number]> = [];
  for (let a = 0; a < 3; a++) for (const s of [-1, 1]) if (!(face && a === axis && s === sign)) faces.push([a, s]);
  const back: [number, number] = [axis, -sign];
  for (const [a, s] of faces) {
    const [lo, hi] = box(a, s, wall, 0);
    slab(lo, hi, p.color, true, a === back[0] && s === back[1] ? p.name : `${p.name}~${'xyz'[a]}${s > 0 ? '+' : '-'}`);
    // the lining just inside it, darker (no ink: it reads as the inside of the same wall)
    const [llo, lhi] = box(a, s, lining, wall);
    slab(llo, lhi, inner, false, `${p.name}~in${'xyz'[a]}${s > 0 ? '+' : '-'}`);
  }
  if (face) {
    // a frame round the opening, where the door does not reach
    const [u, v] = [0, 1, 2].filter((i) => i !== axis);
    const rect = face.rect ?? [[-half[u], half[u]], [-half[v], half[v]]];
    const ru: [number, number] = [Math.max(-half[u] + t, rect[0][0]), Math.min(half[u] - t, rect[0][1])];
    const rv: [number, number] = [Math.max(-half[v] + t, rect[1][0]), Math.min(half[v] - t, rect[1][1])];
    const [flo, fhi] = box(axis, sign, t, 0);
    const piece = (u0: number, u1: number, v0: number, v1: number, k: number) => {
      const lo: Vec3 = [...flo] as Vec3;
      const hi: Vec3 = [...fhi] as Vec3;
      lo[u] = u0;
      hi[u] = u1;
      lo[v] = v0;
      hi[v] = v1;
      slab(lo, hi, p.color, true, `${p.name}~rim${k}`);
    };
    if (ru[1] - ru[0] > 0.01 && rv[1] - rv[0] > 0.01) {
      piece(-half[u], ru[0], -half[v], half[v], 0);
      piece(ru[1], half[u], -half[v], half[v], 1);
      piece(ru[0], ru[1], -half[v], rv[0], 2);
      piece(ru[0], ru[1], rv[1], half[v], 3);
    } else {
      // the opener covers none of it: leave the face closed
      piece(-half[u], half[u], -half[v], half[v], 0);
    }
  }
  const parts: FigPart[] = slabs.map((sl) => {
    if (sl.name === p.name) {
      const c = apply(S, sl.c);
      const off = p.off ?? [0, 0, 0];
      return { ...p, size: sl.s, off: [off[0] + c[0], off[1] + c[1], off[2] + c[2]], round: Math.min(p.round ?? 0, 0.3) };
    }
    // a child of the box, at the slab's centre in the box's joint frame, turned the way the box's solid is
    const w = apply(q.R, sl.c);
    const at = apply(transpose(f.R), [q.o[0] + w[0] - f.T[0], q.o[1] + w[1] - f.T[1], q.o[2] + w[2] - f.T[2]]);
    const out: FigPart = { name: sl.name, parent: p.name, at, shape: 'box', size: sl.s, color: sl.color, round: Math.min(p.round ?? 0, 0.3) };
    if (p.srot) out.srot = p.srot;
    if (p.edge) out.edge = p.edge;
    if (!sl.ink) out.noInk = true;
    if (p.layer !== undefined) out.layer = p.layer;
    if (p.only) out.only = p.only;
    return out;
  });
  return { parts, floor: -half[1] + t };
}

/** A plate through the box `q` (a band round it) as four strips round its outside, or null when it is not one. */
function hoop(p: FigPart, q: Placed, placed: Placed[], frames: Map<string, Frame>): FigPart[] | null {
  if (p.shape !== 'box' || p.mover || p.piece || p === q.part) return null;
  const o = placed.find((x) => x.part === p);
  if (!o) return null;
  // upright the same way as the box, and through it: wider and deeper than it, thin, within its height
  const R = mul(q.Rt, o.R);
  if (Math.abs(Math.abs(R[4]) - 1) > 1e-3) return null;
  const local = apply(q.Rt, [o.o[0] - q.o[0], o.o[1] - q.o[1], o.o[2] - q.o[2]]);
  // the plate's extent along the box's axes
  const ext = [0, 1, 2].map((i) => Math.abs(R[i * 3]) * p.size[0] + Math.abs(R[i * 3 + 1]) * p.size[1] + Math.abs(R[i * 3 + 2]) * p.size[2]);
  const half = q.part.size.map((v) => v / 2);
  if (!(ext[0] >= q.part.size[0] - 1e-4 && ext[2] >= q.part.size[2] - 1e-4 && ext[1] < 0.4 * q.part.size[1])) return null;
  if (Math.abs(local[0]) > 0.02 * q.part.size[0] + 1e-4 || Math.abs(local[2]) > 0.02 * q.part.size[2] + 1e-4 || Math.abs(local[1]) > half[1]) return null;
  const tx = Math.max(0.003, (ext[0] - q.part.size[0]) / 2), tz = Math.max(0.003, (ext[2] - q.part.size[2]) / 2);
  const f = frames.get(p.name)!;
  const strip = (k: number, c: Vec3, size: Vec3): FigPart => {
    const w = apply(q.R, c);
    const at = apply(transpose(f.R), [q.o[0] + w[0] - f.T[0], q.o[1] + w[1] - f.T[1], q.o[2] + w[2] - f.T[2]]);
    const srot = toEuler(mul(transpose(f.R), q.R));
    const part: FigPart = { ...p, name: k ? `${p.name}~hoop${k}` : p.name, size, off: undefined, srot };
    if (k) {
      part.parent = p.name;
      part.at = at;
      delete part.rot;
    } else {
      // the first strip stays the part itself: same joint, its solid moved
      part.off = apply(transpose(f.R), [q.o[0] + w[0] - f.T[0], q.o[1] + w[1] - f.T[1], q.o[2] + w[2] - f.T[2]]);
    }
    return part;
  };
  const y = local[1];
  const h = ext[1];
  return [
    strip(0, [half[0] + tx / 2, y, 0], [tx, h, q.part.size[2] + 2 * tz]),
    strip(1, [-half[0] - tx / 2, y, 0], [tx, h, q.part.size[2] + 2 * tz]),
    strip(2, [0, y, half[2] + tz / 2], [q.part.size[0], h, tz]),
    strip(3, [0, y, -half[2] - tz / 2], [q.part.size[0], h, tz]),
  ];
}

/** A disc through the cylinder `q` (a hoop round a barrel or a hamper) as a flat ring round its outside, or null. */
function ring(p: FigPart, q: Placed, placed: Placed[]): FigPart | null {
  if (p.shape !== 'cyl' || p.mover || p.piece || p === q.part) return null;
  const o = placed.find((x) => x.part === p);
  if (!o) return null;
  const R = mul(q.Rt, o.R);
  if (Math.abs(Math.abs(R[4]) - 1) > 1e-3) return null;
  const local = apply(q.Rt, [o.o[0] - q.o[0], o.o[1] - q.o[1], o.o[2] - q.o[2]]);
  const [w, h, d] = p.size;
  if (!(w >= q.part.size[0] - 1e-4 && d >= q.part.size[2] - 1e-4 && h < 0.4 * q.part.size[1])) return null;
  if (Math.hypot(local[0], local[2]) > 0.02 * q.part.size[0] + 1e-4 || Math.abs(local[1]) > q.part.size[1] / 2) return null;
  // a torus lying flat: from the cylinder's wall out to the disc's rim, as tall as the disc
  const tube = Math.max(0.006, (w - q.part.size[0]) / 2 + 0.006);
  return { ...p, shape: 'torus', size: [w, d, h], tube: Math.min(0.5, tube / (w / 2)), srot: toEuler(mul(euler(p.srot), euler([90, 0, 0]))), taper: undefined, segs: undefined };
}

/**
 * Turn one solid cylinder (a bin, a pot, a hamper, a tub) into staves round a floor, with a darker lining, open at
 * the end its lid is on (or the top). Returns null when it cannot (its opener is on its side, or it is too thin).
 */
function staves(fig: Figure, q: Placed, placed: Placed[], frames: Map<string, Frame>, voids: Placed[]): { parts: FigPart[]; floor: number } | null {
  const p = q.part;
  const [w, h, d] = p.size;
  const taper = p.taper ?? 1;
  if (taper < 0.6 || taper > 1.4 || Math.min(w, d) < 0.06 || h < 0.04) return null;
  // the open end: the one its lid or door is at, else the one that is up
  let sign = Math.sign(q.R[4]) || 1;
  const face = openFace(fig, { ...q, part: { ...p, shape: 'box' } }, placed, { name: '', kind: 'inside', at: [0, 0, 0] });
  if (face && face.axis !== 1) return null;
  if (face) sign = face.sign;
  const t = Math.max(0.004, Math.min(0.06, 0.07 * Math.min(w, h, d)));
  const wall = t * 0.65;
  const lining = t - wall;
  const inner = darken(p.color, 0.55);
  const f = frames.get(p.name)!;
  const n = Math.max(8, Math.min(24, p.segs ?? 16));
  const hw = h - t;
  // the walls run from the floor to the open end; y in the solid's frame
  const yc = sign > 0 ? t / 2 : -t / 2;
  const out: FigPart[] = [];
  const child = (name: string, c: Vec3, size: Vec3, turn: number, color: string, ink: boolean, shape: FigPart['shape'] = 'box'): FigPart => {
    const wc = apply(q.R, c);
    const at = apply(transpose(f.R), [q.o[0] + wc[0] - f.T[0], q.o[1] + wc[1] - f.T[1], q.o[2] + wc[2] - f.T[2]]);
    const part: FigPart = { name, parent: p.name, at, shape, size, color, srot: toEuler(mul(euler(p.srot), euler([0, turn, 0]))) };
    if (shape === 'box') part.round = 0;
    if (p.edge) part.edge = p.edge;
    if (!ink) part.noInk = true;
    if (p.only) part.only = p.only;
    return part;
  };
  for (let k = 0; k < n; k++) {
    const a = ((k + 0.5) / n) * Math.PI * 2;
    // the point on the ellipse and the way out from it
    const ex = Math.cos(a) * (w / 2), ez = Math.sin(a) * (d / 2);
    const nx = Math.cos(a) / (w / 2), nz = Math.sin(a) / (d / 2);
    const nl = Math.hypot(nx, nz);
    const out2: [number, number] = [nx / nl, nz / nl];
    const a2 = ((k + 1.5) / n) * Math.PI * 2;
    const chord = Math.hypot(Math.cos(a2) * (w / 2) - ex, Math.sin(a2) * (d / 2) - ez) * 1.08;
    const turn = (Math.atan2(out2[0], out2[1]) * 180) / Math.PI;
    for (const [depth, thick, color, ink, tag] of [[wall / 2, wall, p.color, true, ''], [wall + lining / 2, lining, inner, false, 'in']] as const) {
      const c: Vec3 = [ex - out2[0] * depth, yc, ez - out2[1] * depth];
      // a stave inside a cavity already opened (a mailbox's round top over its box) would wall it off
      const wc = apply(q.R, c);
      if (voids.some((v) => inBox(v, [q.o[0] + wc[0], q.o[1] + wc[1], q.o[2] + wc[2]], 0))) continue;
      out.push(child(`${p.name}~${tag}s${k}`, c, [chord, hw, thick], turn, color, ink));
    }
  }
  // the floor is the original part (a flat disc at the closed end), with a dark lining disc on it
  const fy = sign > 0 ? -h / 2 + wall / 2 : h / 2 - wall / 2;
  const off = p.off ?? [0, 0, 0];
  const S = euler(p.srot);
  const c = apply(S, [0, fy, 0]);
  const floor: FigPart = { ...p, size: [w, wall, d], off: [off[0] + c[0], off[1] + c[1], off[2] + c[2]], taper: 1 };
  out.unshift(floor);
  out.push(child(`${p.name}~infloor`, [0, sign > 0 ? -h / 2 + wall + lining / 2 : h / 2 - wall - lining / 2, 0], [w - 2 * t, lining, d - 2 * t], 0, inner, false, 'cyl'));
  return { parts: out, floor: -h / 2 + t };
}

/**
 * A figure whose containers have interiors: each solid box or cylinder that buries an `inside` socket (or a seat
 * behind a door) is hollowed (see the top of this file). The same figure when there is nothing to do.
 */
export function hollowContainers(fig: Figure): Figure {
  const holds = (s: Socket) => s.kind === 'inside' || s.kind === 'seat';
  if (!(fig.sockets ?? []).some(holds)) return fig;
  let out = fig;
  const done = new Set<string>();
  const voids: Placed[] = [];
  for (let round = 0; round < 10; round++) {
    const placed = placeParts(out);
    const frames = solve(out);
    let changed = false;
    for (const s of out.sockets ?? []) {
      if (!holds(s)) continue;
      const at = socketPoint(out, s, frames);
      // a seat: where the sitter's hips go, just above it
      const probe: Vec3 = [at[0], at[1] + (s.kind === 'seat' ? 0.15 : 0.004), at[2]];
      const vol = (q: Placed) => q.part.size[0] * q.part.size[1] * q.part.size[2];
      const field = (q: Placed) => {
        const l = apply(q.Rt, [probe[0] - q.o[0], probe[1] - q.o[1], probe[2] - q.o[2]]);
        return partSdf(q.part)(l[0], l[1], l[2]);
      };
      const burying = placed.filter((q) => (q.part.shape === 'box' || q.part.shape === 'cyl') && !q.part.glass && !done.has(q.part.name) && Math.min(...q.part.size) >= 0.03 && field(q) < 0);
      // the container round the socket first, boxes before round tops; a drawer's own box (it rides the
      // socket's part) after
      const rides = (q: Placed) => !!s.part && descends(out, q.part, s.part);
      const q = [...burying].sort((a, b) => Number(rides(a)) - Number(rides(b)) || Number(a.part.shape === 'cyl') - Number(b.part.shape === 'cyl') || vol(b) - vol(a))[0];
      if (!q) continue;
      done.add(q.part.name);
      let made: { parts: FigPart[]; floor: number } | null = null;
      if (q.part.shape === 'cyl') {
        if (s.kind === 'inside') made = staves(out, q, placed, frames, voids);
      } else {
        const face = openFace(out, q, placed, s);
        // a seat in a block with no door is not a cabin: leave it
        if (s.kind === 'inside' || face) made = shell(q, face, frames);
      }
      if (made) voids.push(q);
      if (!made) {
        // try the next solid burying it, if any
        changed = true;
        break;
      }
      const { parts, floor } = made;
      // what stood inside the block and now dips into the floor stands on it (only when the box is upright)
      const upright = Math.abs(q.R[4]) > 0.999;
      const floorY = q.o[1] + (q.R[4] > 0 ? floor : -floor);
      let list = out.parts.flatMap((p) => (p === q.part ? parts : [p]));
      // bands round it (hoops, trims, weave strips) drawn as plates straight through the block would now cut
      // across its inside: each becomes a hoop of four strips round the outside
      if (q.part.shape === 'box') list = list.flatMap((p) => hoop(p, q, placed, frames) ?? [p]);
      else list = list.map((p) => ring(p, q, placed) ?? p);
      if (upright) {
        const lifts = new Map<string, number>();
        for (const o of placed) {
          const p = o.part;
          if (p === q.part || descends(out, p, q.part.name) || p.mover?.kind === 'swing' || (p.parent && lifts.has(p.parent))) continue;
          if (!inBox(q, o.o, 0)) continue;
          // its lowest point, and whether it stands wholly within the walls (a band round the outside does not)
          let low = Infinity;
          let within = true;
          for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
            const c = apply(o.R, [(sx * p.size[0]) / 2, (sy * p.size[1]) / 2, (sz * p.size[2]) / 2]);
            low = Math.min(low, o.o[1] + c[1]);
            const l = apply(q.Rt, [o.o[0] + c[0] - q.o[0], o.o[1] + c[1] - q.o[1], o.o[2] + c[2] - q.o[2]]);
            if (Math.abs(l[0]) > q.part.size[0] / 2 || Math.abs(l[2]) > q.part.size[2] / 2) within = false;
          }
          if (!within) continue;
          if (low < floorY - 1e-4 && low > floorY - 0.3 * q.part.size[1]) lifts.set(p.name, floorY - low);
        }
        if (lifts.size) {
          list = list.map((p) => {
            const dy = lifts.get(p.name);
            if (!dy) return p;
            // up in the parent's frame
            const parent = p.parent ? frames.get(p.parent) : undefined;
            const d = parent ? apply(transpose(parent.R), [0, dy, 0]) : ([0, dy, 0] as Vec3);
            return { ...p, at: [p.at[0] + d[0], p.at[1] + d[1], p.at[2] + d[2]] };
          });
        }
      }
      let sockets = out.sockets;
      if (upright && !s.part && s.kind === 'inside') {
        // what is put in sits on the floor, not in mid-air or in it
        sockets = sockets!.map((x) => (x === s ? { ...x, at: [x.at[0], floorY, x.at[2]] as Vec3 } : x));
      }
      out = { ...out, parts: list, sockets };
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return out;
}
