/**
 * The solidity audit (solid.test.ts; docs/universal-rules.md row 12): render-free geometric checks that solid
 * things are solid and that containers and buildings have defined interiors.
 *
 * Figures (every word in the demo and the code-drawn catalog), against the solid field of their parts:
 * - **flat**: no part is a plane with no thickness (it would vanish edge-on and from behind);
 * - **buried**: the spot of every `inside` socket is in open space, not inside a solid (a thing put in a block is
 *   lost in it), and a seat's sitter (hips just above it) is not inside the body (a car's seats);
 * - **interior**: from inside a container, the floor is under the spot and walls close it round (rays down and at
 *   least four of the other five directions hit the thing), and with its openers open the inside can be seen from
 *   some side (a ray out escapes): a cavity, not a void and not a sealed block.
 *
 * Buildings (every building kind and shape), against their mesh triangles, from the middle of each storey: a floor
 * under foot (not the meadow), a ceiling over head at the storey's top (and one that is a ceiling: not the
 * underside of the roof tiles), and walls on every side.
 */
import '../../src/shared/figure/catalog/index';
import type { Figure, Socket } from '../../src/shared/figure/types';
import { openPose, placeParts, socketPoint, solidField } from '../../src/shared/figure/solid';
import { solve } from '../../src/shared/figure/math';
import { buildStructureMesh } from '../../src/shared/structure/geometry';
import type { Structure } from '../../src/shared/structure/types';
import type { Vec3 } from '../../src/shared/types';

export interface Finding {
  word: string;
  check: 'flat' | 'buried' | 'interior' | 'sealed' | 'floor' | 'ceiling' | 'ceiling look' | 'walls';
  detail: string;
}

const DIRS: Vec3[] = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** Directions spread evenly over the sphere (a Fibonacci lattice). */
const ALL_DIRS: Vec3[] = Array.from({ length: 1000 }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / 1000;
  const r = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});

/** Distance along a ray to the first solid, or Infinity when it leaves the figure's reach. */
function march(field: (p: Vec3) => number, from: Vec3, dir: Vec3, far: number): number {
  let t = 0.002;
  for (let i = 0; i < 400 && t < far; i++) {
    const d = field([from[0] + dir[0] * t, from[1] + dir[1] * t, from[2] + dir[2] * t]);
    if (d < 5e-4) return t;
    t += Math.max(d * 0.9, 0.001);
  }
  return Infinity;
}

const reach = (fig: Figure) => 2 * Math.hypot(fig.heightM, fig.halfW * 2, fig.halfD * 2) + 1;

export function auditFigure(word: string, fig: Figure): Finding[] {
  const out: Finding[] = [];
  for (const p of fig.parts) {
    if (p.only === 'paper' || p.role === 'face' || p.scale === 0) continue;
    if (Math.min(...p.size) < 1e-5) out.push({ word, check: 'flat', detail: `${p.name} is ${p.size.join(' x ')}` });
  }
  const sockets = (fig.sockets ?? []).filter((s) => s.kind === 'inside' || s.kind === 'seat');
  if (!sockets.length) return out;
  const frames = solve(fig);
  const openFrames = solve(fig, openPose(fig));
  const closed = solidField(placeParts(fig));
  // opened: doors and lids swung, drawers out, pieces (a loose lid) off
  const loose = new Set(fig.parts.filter((p) => p.piece).map((p) => p.name));
  const offPiece = (name: string | undefined): boolean => {
    for (let n = name; n; n = fig.parts.find((x) => x.name === n)?.parent) if (loose.has(n)) return true;
    return false;
  };
  const open = solidField(placeParts(fig, openPose(fig)).filter((q) => !offPiece(q.part.name)));
  const far = reach(fig);
  const openers = fig.parts.some((p) => p.piece || (p.mover && (p.mover.kind === 'swing' || p.mover.kind === 'slide')));
  for (const s of sockets) {
    const at = socketPoint(fig, s, frames);
    const probe: Vec3 = s.kind === 'seat' ? [at[0], at[1] + 0.15, at[2]] : [at[0], at[1] + 0.01, at[2]];
    if (closed(probe) < 0) {
      out.push({ word, check: 'buried', detail: `${s.kind} ${s.name} is inside a solid` });
      continue;
    }
    if (s.kind !== 'inside') continue;
    const hits = DIRS.map((d) => march(closed, probe, d, far));
    const size = Math.max(0.05, (s as Socket).size ?? 0.1);
    if (!(hits[0] < size + 0.05)) out.push({ word, check: 'interior', detail: `${s.name}: no floor under it` });
    else if (hits.slice(1).filter((h) => h < Infinity).length < 4) out.push({ word, check: 'interior', detail: `${s.name}: open on ${hits.slice(1).filter((h) => h === Infinity).length} sides` });
    // the spot where it is with the openers open (a drawer's comes out with it)
    const oat = socketPoint(fig, s, openFrames);
    const oprobe: Vec3 = [oat[0], oat[1] + 0.01, oat[2]];
    if (openers && ALL_DIRS.every((d) => march(open, oprobe, d, far) < Infinity)) out.push({ word, check: 'sealed', detail: `${s.name}: cannot be seen into with its openers open` });
  }
  return out;
}

/* ----- buildings ----- */

interface Tri {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  mat: string;
}

function triangles(s: Structure): Tri[] {
  const out: Tri[] = [];
  for (const g of buildStructureMesh(s).groups) {
    const P = g.mesh.pos;
    const I = g.mesh.idx;
    const v = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    for (let k = 0; k < I.length; k += 3) out.push({ a: v(I[k]), b: v(I[k + 1]), c: v(I[k + 2]), mat: g.decal ? 'decal' : g.mat });
  }
  return out;
}

/** Nearest triangle hit along a ray (both sides count): distance and material. */
function cast(tris: Tri[], o: Vec3, d: Vec3): { t: number; mat: string } {
  let best = { t: Infinity, mat: '' };
  for (const { a, b, c, mat } of tris) {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tv = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
    const u = (tv[0] * p[0] + tv[1] * p[1] + tv[2] * p[2]) * inv;
    if (u < 0 || u > 1) continue;
    const q = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]];
    const v = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
    if (t > 1e-4 && t < best.t) best = { t, mat };
  }
  return best;
}

/** A room to check: a spot in it, its floor and ceiling heights, and how far its walls are at most. */
export interface Room {
  at: Vec3;
  floor: number;
  ceiling: number;
  wall: number;
}

const ROOF_MATS = new Set(['shingle', 'thatch', 'icing']);

export function auditBuilding(name: string, s: Structure, rooms: Room[]): Finding[] {
  const tris = triangles(s);
  const out: Finding[] = [];
  rooms.forEach((r, i) => {
    const where = `${name} room ${i + 1}`;
    const down = cast(tris, r.at, [0, -1, 0]);
    if (Math.abs(r.at[1] - down.t - r.floor) > 0.25) out.push({ word: name, check: 'floor', detail: `${where}: floor at ${(r.at[1] - down.t).toFixed(2)}, want ${r.floor}` });
    const up = cast(tris, r.at, [0, 1, 0]);
    if (Math.abs(r.at[1] + up.t - r.ceiling) > 0.35) out.push({ word: name, check: 'ceiling', detail: `${where}: ceiling at ${(r.at[1] + up.t).toFixed(2)}, want ${r.ceiling}` });
    else if (ROOF_MATS.has(up.mat)) out.push({ word: name, check: 'ceiling look', detail: `${where}: the ceiling is the roof's ${up.mat} underside` });
    for (const d of DIRS.slice(2)) {
      const h = cast(tris, r.at, d);
      if (h.t > r.wall) out.push({ word: name, check: 'walls', detail: `${where}: nothing toward ${d.join(',')} within ${r.wall} m` });
    }
  });
  return out;
}

/* ----- every building kind, in the shapes it comes in ----- */

import { generate } from '../../src/shared/structure/index';
import { townBuilding } from '../../src/shared/structure/gen/house';
import { DEFAULT_HOUSE } from '../../src/shared/structure/gen/house';

/** Doors and windows have their drawings, so the holes behind them are cut as in the game. */
const DECALS = (w: string) => (w === 'door' || w === 'window' ? { file: `${w}.webp`, w: w === 'door' ? 100 : 120, h: w === 'door' ? 200 : 110 } : null);

/** Each building kind, built, with the rooms inside it to check. */
export function buildingCases(): Array<{ name: string; s: Structure; rooms: Room[] }> {
  const out: Array<{ name: string; s: Structure; rooms: Room[] }> = [];
  const houseRooms = (s: Structure, p: { w: number; d: number; stories: number; floorH: number }): Room[] =>
    Array.from({ length: p.stories }, (_, k) => ({ at: [p.w * 0.2, k * p.floorH + 1.3, p.d * 0.12] as Vec3, floor: k * p.floorH + (k ? 0 : 0.06), ceiling: (k + 1) * p.floorH - (k + 1 < p.stories ? 0.14 : 0.17), wall: Math.max(p.w, p.d) * 0.8 }));
  for (const roof of ['gable', 'hip', 'flat'] as const)
    for (const stories of [1, 2, 3]) {
      const params = { w: 7, d: 6, stories, roof };
      const s = generate('house', params, 1, DECALS)!;
      out.push({ name: `house ${roof} ${stories}`, s, rooms: houseRooms(s, { ...DEFAULT_HOUSE, ...params }) });
    }
  {
    const s = generate('house', { w: 6, d: 5, stories: 1, wallMat: 'plank', roof: 'gable', roofMat: 'shingle', pitch: 0.7, chimney: true }, 1, DECALS)!;
    out.push({ name: 'demo house', s, rooms: houseRooms(s, { w: 6, d: 5, stories: 1, floorH: DEFAULT_HOUSE.floorH }) });
  }
  {
    const s = generate('gingerbread', {}, 1, DECALS)!;
    out.push({ name: 'gingerbread', s, rooms: houseRooms(s, { w: 5.5, d: 4.5, stories: 1, floorH: DEFAULT_HOUSE.floorH }) });
  }
  for (const roof of ['gable', 'hip', 'flat'] as const) {
    const p = { w: 20, d: 14, stories: 1, floorH: 4, roof };
    const s = townBuilding(p, DECALS);
    out.push({ name: `town building ${roof}`, s, rooms: houseRooms(s, p) });
  }
  {
    const s = generate('witch_hut', {}, 1, DECALS)!;
    out.push({ name: 'witch hut', s, rooms: [{ at: [0.4, 1.3, 0.2], floor: 0.14, ceiling: 2.56, wall: 3 }] });
  }
  {
    const s = generate('bunker', {}, 1, DECALS)!;
    // its levels' rooms: the ground one is centred, each above toward the back-left (bunker.ts)
    const rooms: Room[] = [];
    let L = { x: 0, z: 0, w: 14, d: 10, y: 0 };
    for (let i = 0; i < 3; i++) {
      rooms.push({ at: [L.x + L.w * 0.2, L.y + 1.3, L.z + L.d * 0.1], floor: L.y + (i ? 0 : 0.06), ceiling: L.y + 3, wall: Math.max(L.w, L.d) * 0.8 });
      const nw = L.w * 0.65, nd = L.d * 0.72;
      L = { x: L.x - (L.w - nw) / 2, z: L.z - (L.d - nd) / 2, w: nw, d: nd, y: L.y + 3 + 0.35 };
    }
    // bounds were centred on the footprint: shift the rooms with it
    const b = buildStructureMeshBounds(s);
    out.push({ name: 'bunker', s, rooms: rooms.map((r) => ({ ...r, at: [r.at[0] + b[0], r.at[1], r.at[2] + b[1]] as Vec3 })) });
  }
  for (const cap of ['cone', 'battlements', 'flat'] as const) {
    const s = generate('tower', { cap, h: 8, r: 2.2 }, 1, DECALS)!;
    out.push({ name: `tower ${cap}`, s, rooms: [{ at: [0.3, 1.5, 0.2], floor: 0.35, ceiling: 7.95, wall: 2.6 }] });
  }
  {
    const s = generate('lighthouse', { cottage: false }, 1, DECALS)!;
    out.push({ name: 'lighthouse', s, rooms: [{ at: [0.3, 1.5, 0.2], floor: 0.45, ceiling: 11, wall: 3 }] });
  }
  return out;
}

/** How far a generator's footprint was shifted to centre it: the offset of the ground level's walls. */
function buildStructureMeshBounds(s: Structure): [number, number] {
  const walls = s.parts.filter((p) => p.t === 'wall' && p.pos[1] === 0);
  const xs = walls.map((p) => p.pos[0]);
  const zs = walls.map((p) => p.pos[2]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
}
