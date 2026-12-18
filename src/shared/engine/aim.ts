/**
 * Where the player looks (universal rule 19): whatever is aimed goes to the point the crosshair is on. DOM-free and
 * deterministic: the point comes from the client's pick (the world point the crosshair's ray hits, handed to
 * `planActions` as `at` and logged with the input it steers), or, looking at nothing, from the player's own pose
 * (`lookGround`: where their line of sight meets the ground).
 *
 *  - `spotOnTop`: the spot on a thing's top nearest the point where a thing can stand: on the top (never over its
 *    edge) and clear of what already stands there;
 *  - `lookGround`: the ground point looked at, no further than `reach` from the player;
 *  - `clampReach`: a point brought back to within `reach` of the player.
 */
import type { Entity, PlayerState, Vec3 } from '../types';
import { boxOf, circleVsBox } from './collide';
import { footprintRadius } from './sizing';
import { topPoint } from './transform';
import type { WorldModel } from './world';
import { structureTopAt } from '../structure/collide';

/** The height of the player's eyes over their feet (what they carry rides just under it: index.ts CARRY). */
export const EYE_M = 1.45;
/** How far in front a thing is put down when the player looks level or up (no ground point looked at). */
const FRONT_M = 1;

/** Whether the world point (x, z) is over a thing's top: a structure's top surface, a figure's turned box, else its
 *  footprint circle. */
export function overTop(world: WorldModel, host: Entity, x: number, z: number): boolean {
  const p = world.worldPos(host);
  if (host.structure) return structureTopAt(host.structure, host, p, x, z) !== null;
  const box = boxOf(host);
  if (box) return circleVsBox(x, z, 0, p[0], p[2], box) !== null && insideBox(x - p[0], z - p[2], box);
  return Math.hypot(x - p[0], z - p[2]) <= footprintRadius(host);
}

function insideBox(wx: number, wz: number, b: { hx: number; hz: number; c: number; s: number }): boolean {
  const lx = wx * b.c - wz * b.s, lz = wx * b.s + wz * b.c;
  return Math.abs(lx) <= b.hx && Math.abs(lz) <= b.hz;
}

/** The things standing on a thing's top (not `not`), as circles in the world: what is attached there, and what
 *  stands over it unattached (a world's maker sets things on a table by height alone), in id order. */
function occupants(world: WorldModel, host: Entity, not: string): Array<{ x: number; z: number; r: number }> {
  const base = world.worldPos(host)[1];
  const on = (c: Entity): boolean => {
    if (c.id === not || c.id === host.id || c.hidden || c.local) return false;
    if (c.parent) return c.parent === host.id && (c.anchor === '@top' || c.anchor === 'top');
    const q = c.pos;
    return q[1] > base + 0.1 && overTop(world, host, q[0], q[2]);
  };
  return world
    .list()
    .filter(on)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((c) => {
      const q = world.worldPos(c);
      return { x: q[0], z: q[2], r: footprintRadius(c) };
    });
}

/**
 * Where on `host`'s top `item` is set down when the player looks at `at`: the point itself when the thing stands
 * there (its middle and a little round it over the top, clear of what stands there already), else the nearest such
 * spot, looked for in rings round the point. Returns the spot as the offset an occupant of the top keeps (from a
 * structure's own place, or from a figure's top point), and in the world; null when the top has no room at all (the
 * caller puts it on the middle, as before there was a point).
 */
export function spotOnTop(world: WorldModel, host: Entity, item: Entity, at: Vec3): { rel: Vec3; x: number; z: number } | null {
  const r = footprintRadius(item);
  const inset = Math.min(r * 0.6, 0.15);
  const others = occupants(world, host, item.id);
  const fits = (x: number, z: number): boolean => {
    if (!overTop(world, host, x, z)) return false;
    for (const [dx, dz] of [[inset, 0], [-inset, 0], [0, inset], [0, -inset]] as const) if (!overTop(world, host, x + dx, z + dz)) return false;
    for (const o of others) if (Math.hypot(o.x - x, o.z - z) < (o.r + r) * 0.9) return false;
    return true;
  };
  const hp = world.worldPos(host);
  const top = host.structure ? [0, 0, 0] : (topPoint(host) ?? [0, 0, 0]);
  const out = (x: number, z: number) => ({ rel: [x - hp[0] - top[0], 0, z - hp[2] - top[2]] as Vec3, x, z });
  if (fits(at[0], at[2])) return out(at[0], at[2]);
  const N = 16;
  for (let ring = 0.05; ring <= 2.5; ring += 0.05) {
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const x = at[0] + Math.cos(a) * ring, z = at[2] + Math.sin(a) * ring;
      if (fits(x, z)) return out(x, z);
    }
  }
  return null;
}

/** A point no further than `reach` (along the ground) from the player: itself, or brought back along the line. */
export function clampReach(player: PlayerState, at: Vec3, reach: number): Vec3 {
  const dx = at[0] - player.pos[0], dz = at[2] - player.pos[2];
  const d = Math.hypot(dx, dz);
  if (d <= reach) return [at[0], at[1], at[2]];
  return [player.pos[0] + (dx / d) * reach, at[1], player.pos[2] + (dz / d) * reach];
}

/** The ground point the player looks at (their line of sight from their eyes, met with the ground they stand on),
 *  no further than `reach`; looking level or up, a step in front of them. */
export function lookGround(world: WorldModel, reach: number): Vec3 {
  const p = world.player;
  const fx = -Math.sin(p.yaw), fz = -Math.cos(p.yaw);
  const down = -Math.sin(p.pitch);
  const flat = Math.cos(p.pitch);
  const d = down > 0.05 ? Math.min(reach, (EYE_M * flat) / down) : FRONT_M;
  const x = p.pos[0] + fx * d, z = p.pos[2] + fz * d;
  return [x, world.ground(x, z), z];
}

/** The spot at the foot of a thing on the player's side of it (where a thing is put down "by" it), at the height
 *  it stands at. */
export function besideToward(world: WorldModel, thing: Entity, gap: number): Vec3 {
  const q = world.worldPos(thing);
  const p = world.player.pos;
  const dx = p[0] - q[0], dz = p[2] - q[2];
  const d = Math.hypot(dx, dz) || 1;
  const r = footprintRadius(thing) + gap;
  return [q[0] + (dx / d) * r, q[1], q[2] + (dz / d) * r];
}
