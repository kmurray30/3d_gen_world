/**
 * What is inside a closed building (a shop's shelves and stock, a house's rooms) cannot be seen from the street,
 * so it is neither drawn nor sculpted until the camera comes near enough to see in: inside the building, or
 * within a few dozen metres of it (through its door and windows). Each building opens and closes with a margin,
 * so its contents do not flick on and off at the edge.
 *
 * Only drawing is affected: the things stay in the world, collide, act and answer commands as ever.
 * No Three.js here (unit tested in node).
 */
import type { Entity, Vec3 } from '../../shared/types';

/** Structures with walls and a roof all round, whose insides are hidden from outside. */
export const ENCLOSED_GENS = new Set(['house', 'gingerbread', 'witch_hut']);

export interface Building {
  id: string;
  x: number;
  z: number;
  /** Floor and top of the walls. */
  y0: number;
  y1: number;
  cos: number;
  sin: number;
  /** Half the footprint along the building's own x and z. */
  hw: number;
  hd: number;
}

/** The footprint and height of a closed building entity, or null for anything else. */
export function buildingOf(e: Entity): Building | null {
  const s = e.structure;
  if (!s || !ENCLOSED_GENS.has(s.gen) || e.parent) return null;
  const r = ((e.yaw ?? 0) * Math.PI) / 180;
  const k = e.scale || 1;
  const p = s.params as { floorH?: unknown; stories?: unknown; w?: unknown; d?: unknown } | undefined;
  // the walls' own footprint when known (the bounds also take in the eaves and the front steps)
  const w = typeof p?.w === 'number' && p.w > 0 ? Math.min(p.w, s.bounds.w) : s.bounds.w;
  const d = typeof p?.d === 'number' && p.d > 0 ? Math.min(p.d, s.bounds.d) : s.bounds.d;
  // up to the eaves when the walls are known (a thing on the roof is outside), else the whole height
  const walls = typeof p?.floorH === 'number' && typeof p?.stories === 'number' ? p.floorH * p.stories + 0.2 : s.bounds.h;
  return { id: e.id, x: e.pos[0], z: e.pos[2], y0: e.pos[1] - 0.6, y1: e.pos[1] + Math.min(s.bounds.h, walls) * k, cos: Math.cos(r), sin: Math.sin(r), hw: (w / 2) * k, hd: (d / 2) * k };
}

/** A point's place in the building's own frame (the inverse of the town's local-to-world turn). */
function local(b: Building, x: number, z: number): [number, number] {
  const dx = x - b.x, dz = z - b.z;
  return [dx * b.cos - dz * b.sin, dx * b.sin + dz * b.cos];
}

/** Whether a point is inside a building's walls (a little in from them) and below its eaves. */
export function insideBuilding(b: Building, p: Vec3, margin = 0.08): boolean {
  if (p[1] < b.y0 || p[1] > b.y1) return false;
  const [lx, lz] = local(b, p[0], p[2]);
  return Math.abs(lx) < b.hw - margin && Math.abs(lz) < b.hd - margin;
}

/** Ground distance from a point to a building's footprint (0 inside it). */
export function distanceToBuilding(b: Building, x: number, z: number): number {
  const [lx, lz] = local(b, x, z);
  return Math.hypot(Math.max(0, Math.abs(lx) - b.hw), Math.max(0, Math.abs(lz) - b.hd));
}

const CELL = 32;
const cellKey = (i: number, j: number) => i * 73856093 + j;

export class Interiors {
  /** A building opens when the camera comes this close to its footprint, and closes again beyond `closeBeyond`. */
  openWithin = 26;
  closeBeyond = 34;
  private buildings: Building[] = [];
  private readonly grid = new Map<number, Building[]>();
  private readonly open = new Set<string>();
  /** What each building was made from, to notice one being added, moved, rebuilt or removed. */
  private seen: Array<{ e: Entity; s: unknown; x: number; y: number; z: number; yaw: number | undefined; scale: number }> = [];

  get count(): number {
    return this.buildings.length;
  }

  /** The world's closed buildings, as found this frame; rebuilds the index only when they changed. */
  setBuildings(list: Entity[]): void {
    const same =
      list.length === this.seen.length &&
      list.every((e, i) => {
        const o = this.seen[i];
        return o.e === e && o.s === e.structure && o.x === e.pos[0] && o.y === e.pos[1] && o.z === e.pos[2] && o.yaw === e.yaw && o.scale === e.scale;
      });
    if (same) return;
    this.seen = list.map((e) => ({ e, s: e.structure, x: e.pos[0], y: e.pos[1], z: e.pos[2], yaw: e.yaw, scale: e.scale }));
    this.buildings = list.map(buildingOf).filter((b): b is Building => !!b);
    this.grid.clear();
    for (const b of this.buildings) {
      const r = Math.hypot(b.hw, b.hd);
      for (let i = Math.floor((b.x - r) / CELL); i <= Math.floor((b.x + r) / CELL); i++)
        for (let j = Math.floor((b.z - r) / CELL); j <= Math.floor((b.z + r) / CELL); j++) {
          const k = cellKey(i, j);
          const cell = this.grid.get(k);
          if (cell) cell.push(b);
          else this.grid.set(k, [b]);
        }
    }
    const ids = new Set(this.buildings.map((b) => b.id));
    for (const id of this.open) if (!ids.has(id)) this.open.delete(id);
  }

  /** Open the buildings the camera is near (or in), close the ones it left. Once a frame. */
  update(cam: Vec3): void {
    for (const b of this.buildings) {
      const d = distanceToBuilding(b, cam[0], cam[2]);
      if (this.open.has(b.id)) {
        if (d > this.closeBeyond) this.open.delete(b.id);
      } else if (d < this.openWithin) this.open.add(b.id);
    }
  }

  /** The building a point is inside, if any. */
  containing(p: Vec3): Building | null {
    const cell = this.grid.get(cellKey(Math.floor(p[0] / CELL), Math.floor(p[2] / CELL)));
    if (cell) for (const b of cell) if (insideBuilding(b, p)) return b;
    return null;
  }

  isOpen(id: string): boolean {
    return this.open.has(id);
  }

  /** Whether a thing at this point is shut away inside a building the camera is not near. `self` is the thing's
   *  own id (a building is never inside itself). */
  hides(p: Vec3, self?: string): boolean {
    const b = this.containing(p);
    return !!b && b.id !== self && !this.open.has(b.id);
  }

  /** The same for a structure with a footprint (a shop's shelves, a fence round a yard): only when all of it is
   *  inside the building. */
  hidesStructure(e: Entity, p: Vec3): boolean {
    const b = this.containing(p);
    if (!b || b.id === e.id || this.open.has(b.id) || !e.structure) return false;
    const r = ((e.yaw ?? 0) * Math.PI) / 180;
    const c = Math.cos(r), s = Math.sin(r);
    const hw = (e.structure.bounds.w / 2) * (e.scale || 1), hd = (e.structure.bounds.d / 2) * (e.scale || 1);
    for (const [x, z] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
      const corner: Vec3 = [p[0] + x * c + z * s, p[1], p[2] - x * s + z * c];
      // a hair of slack: fittings are built to the walls' inside faces
      if (!insideBuilding(b, corner, -0.3)) return false;
    }
    return true;
  }
}
