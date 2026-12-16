import { figureOfEntity } from './transform';
import { restFacing } from '../figure/pose';
import type { Entity, Vec3 } from '../types';
import { PLAYER_RADIUS } from '../types';
import { blocksPlayer, footprintRadius, renderHeight } from './sizing';
import type { WorldModel } from './world';
import { STEP_UP_M, resolveBodyVsStructure, structureRadius, type BodyContact } from '../structure/collide';
import { PLAYER_BODY } from './body';

export interface Bump {
  id: string;
  /** Unit normal from the entity centre toward the player. */
  nx: number;
  nz: number;
  depth: number;
  blocked: boolean;
}

/** The player's body for structure collision: feet to head, minus a little so low ceilings do not snag. */
export const PLAYER_BODY_H = 1.5;

/**
 * Circle-vs-circle in the ground plane. Big solid things push the player out along the contact normal, which
 * gives sliding for free; everything else is only reported so the rules layer can react. Structures are skipped
 * here and handled wall by wall in `resolvePlayerVsStructures`. A car passes its own radius (one circle of its
 * footprint) and the things near it.
 */
export function resolvePlayerCollisions(world: WorldModel, pos: Vec3, radius = PLAYER_RADIUS, among: Iterable<Entity> = world.entities.values()): Bump[] {
  const bumps: Bump[] = [];
  for (const e of among) {
    // what the player carries rides in front of them; their body (body.ts) is them
    if (e.hidden || e.parent || e.structure || e.id === world.player.held || e.id === PLAYER_BODY) continue;
    // things on the meadow only bump a player on the meadow; a player up on a roof walks over them
    if (Math.abs(e.pos[1] - pos[1]) > 0.5) continue;
    // a code-drawn thing has its real outline: a rectangle as long and wide as it is, turned the way it faces
    const box = boxOf(e);
    if (box) {
      const c = circleVsBox(pos[0], pos[2], radius, e.pos[0], e.pos[2], box);
      if (!c) continue;
      const blocked = blocksPlayer(e);
      bumps.push({ id: e.id, nx: c.nx, nz: c.nz, depth: c.depth, blocked });
      if (blocked) {
        pos[0] += c.nx * c.depth;
        pos[2] += c.nz * c.depth;
      }
      continue;
    }
    const r = footprintRadius(e) + radius;
    const dx = pos[0] - e.pos[0];
    const dz = pos[2] - e.pos[2];
    const d = Math.hypot(dx, dz);
    if (d >= r) continue;
    const nx = d > 1e-6 ? dx / d : 1;
    const nz = d > 1e-6 ? dz / d : 0;
    const blocked = blocksPlayer(e);
    bumps.push({ id: e.id, nx, nz, depth: r - d, blocked });
    if (blocked) {
      pos[0] = e.pos[0] + nx * r;
      pos[2] = e.pos[2] + nz * r;
    }
  }
  return bumps;
}

/** Walls push the player out; patios, stairs and roofs within a step become the ground under them. */
export function resolvePlayerVsStructures(world: WorldModel, pos: Vec3, ground = 0, radius = PLAYER_RADIUS, bodyH = PLAYER_BODY_H, among: Iterable<Entity> = world.entities.values()): BodyContact {
  let support = ground;
  let blocked = false;
  for (const e of among) {
    if (!e.structure || e.hidden) continue;
    const reach = structureRadius(e.structure, e.scale) + radius + 1;
    if (Math.hypot(pos[0] - e.pos[0], pos[2] - e.pos[2]) > reach) continue;
    const c = resolveBodyVsStructure(e.structure, e, e.pos, pos, radius, bodyH, support);
    support = c.support;
    blocked = blocked || c.blocked;
  }
  return { support, blocked };
}

/* ----- the outline things collide by ----- */

/** A code-drawn thing's ground outline: its box's half sizes, turned by its facing (`c`, `s`: cos and sin). */
export interface Box {
  hx: number;
  hz: number;
  c: number;
  s: number;
}

/** A code-drawn thing's outline (null for pictures and structures). */
export function boxOf(e: Entity): Box | null {
  const fig = figureOfEntity(e);
  if (!fig) return null;
  const a = (restFacing(e, fig) * Math.PI) / 180;
  return { hx: fig.halfW * e.scale, hz: fig.halfD * e.scale, c: Math.cos(a), s: Math.sin(a) };
}

/** A circle (centre px, pz, radius r) against a box centred at (cx, cz): the unit normal that frees it and how far,
 *  or null when they do not touch. A centre inside goes out the nearer side. */
export function circleVsBox(px: number, pz: number, r: number, cx: number, cz: number, b: Box): { nx: number; nz: number; depth: number } | null {
  const wx = px - cx, wz = pz - cz;
  if (wx * wx + wz * wz > (Math.hypot(b.hx, b.hz) + r) ** 2) return null;
  const lx = wx * b.c - wz * b.s, lz = wx * b.s + wz * b.c;
  const qx = Math.max(-b.hx, Math.min(b.hx, lx)), qz = Math.max(-b.hz, Math.min(b.hz, lz));
  let nx = lx - qx, nz = lz - qz;
  const d = Math.hypot(nx, nz);
  let depth: number;
  if (d < 1e-6) {
    const ox = b.hx - Math.abs(lx), oz = b.hz - Math.abs(lz);
    if (ox < oz) [nx, nz, depth] = [Math.sign(lx) || 1, 0, ox + r];
    else [nx, nz, depth] = [0, Math.sign(lz) || 1, oz + r];
  } else {
    if (d >= r) return null;
    nx /= d;
    nz /= d;
    depth = r - d;
  }
  return { nx: nx * b.c + nz * b.s, nz: -nx * b.s + nz * b.c, depth };
}

/** A circle against a circle: the unit normal that frees the first and how far, or null. */
function circleVsCircle(px: number, pz: number, r: number, cx: number, cz: number, rc: number): { nx: number; nz: number; depth: number } | null {
  const dx = px - cx, dz = pz - cz;
  const d = Math.hypot(dx, dz);
  if (d >= r + rc) return null;
  return d > 1e-6 ? { nx: dx / d, nz: dz / d, depth: r + rc - d } : { nx: 1, nz: 0, depth: r + rc };
}

/* ----- movers and things in flight (design: "As built (collision)") ----- */

/**
 * Whether a thing stands in the way of walkers, drivers, pushed and thrown things: anything standing free (not
 * attached, not hidden) that is a real thing, a code-drawn one or a solid picture, except what is walked on (a rug, a
 * garden path, a runway: low, and flat for its size). Structures collide part by part. How tall it must be to matter
 * is the mover's (`MoverBody.over`).
 */
export function blocksMovers(e: Entity): boolean {
  if (e.structure || e.parent || e.hidden) return false;
  const fig = figureOfEntity(e);
  if (!fig) return e.solid;
  const h = fig.heightM * e.scale;
  return !(h <= STEP_UP_M && h < 0.5 * Math.min(fig.halfW, fig.halfD) * e.scale);
}

/** How a moving thing collides: one circle, or three along its length for a long one that keeps the way it faces (a
 *  car rolling, a horse stepping aside). One that turns to face where it goes is one circle as big as its footprint:
 *  turning on the spot never swings its ends into a wall. */
export interface MoverBody {
  r: number;
  /** From the middle circle to an end one (0: just the one). */
  len: number;
  h: number;
  /** Things no taller than this above its feet it steps over (a walker) or flies over. */
  over: number;
  /** Structure parts no higher than this above its feet it steps up onto. */
  stepUp: number;
  /** What it passes through: what it is going to, what threw it. Itself and what it carries always. */
  skip: Set<string>;
  /** Whether the player is in its way. */
  player: boolean;
}

export function moverBody(e: Entity, opts: { skip?: Iterable<string>; player?: boolean; stepUp?: number; over?: number; turns?: boolean } = {}): MoverBody {
  const fig = figureOfEntity(e);
  const h = renderHeight(e);
  let r = footprintRadius(e);
  let len = 0;
  if (fig && !opts.turns) {
    const a = Math.min(fig.halfW, fig.halfD) * e.scale, b = Math.max(fig.halfW, fig.halfD) * e.scale;
    if (b > 1.6 * a) [r, len] = [a, b - a];
  }
  return {
    r: Math.max(0.04, r),
    len,
    h,
    over: opts.over ?? Math.min(0.45, Math.max(0.03, 0.3 * h)),
    stepUp: opts.stepUp ?? STEP_UP_M,
    skip: new Set(opts.skip ?? []),
    player: opts.player ?? true,
  };
}

/** Where a long body's end circles sit from its middle: along its length, the way it faces now. */
function bodyAxis(e: Entity, body: MoverBody): [number, number] {
  if (!body.len) return [0, 0];
  const fig = figureOfEntity(e);
  if (!fig) return [0, 0];
  const a = (restFacing(e, fig) * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  // its local z (the box's depth) or local x, in world axes (as circleVsBox turns them)
  return fig.halfD >= fig.halfW ? [s * body.len, c * body.len] : [c * body.len, -s * body.len];
}

export interface Push {
  x: number;
  z: number;
  /** The first thing that pushed. */
  hit: string | null;
}

const PLAYER_H = 1.7;

/** What a thing is to movers, worked out once a step: a structure, a box (turned by its facing, read live), a
 *  circle (the living, pictures), or nothing in the way. */
type Shape = { t: 'structure'; r: number } | { t: 'box'; h: number; hx: number; hz: number; side: boolean } | { t: 'circle'; h: number; r: number } | null;

function shapeOf(world: WorldModel, o: Entity): Shape {
  const memo = world.grid.memo as Map<Entity, Shape>;
  const had = memo.get(o);
  if (had !== undefined) return had;
  let s: Shape = null;
  if (o.structure) s = { t: 'structure', r: structureRadius(o.structure, o.scale) };
  else if (blocksMovers(o)) {
    const h = renderHeight(o);
    const fig = figureOfEntity(o);
    // the living are round to each other (as each walks: `moverBody`), things are their outline
    if (h < 0.05) s = null;
    else if (fig && !(o.kind === 'human' || o.kind === 'humanoid' || o.kind === 'animal')) s = { t: 'box', h, hx: fig.halfW * o.scale, hz: fig.halfD * o.scale, side: fig.view === 'side' };
    else s = { t: 'circle', h, r: footprintRadius(o) };
  }
  memo.set(o, s);
  return s;
}

/**
 * Push a moving thing standing at `pos` (its feet; `pos` is mutated) out of what is in its way: structure walls,
 * things standing free that reach above its step-over height and below its head, and the player. Each of its
 * circles is pushed and the whole body goes with it, so it slides along what it meets. Returns the push. One
 * client's own things (traffic) only stop its own, so a shared thing goes the same way on every client. `near` is
 * what to check, when the caller has already looked (it must reach the body's whole size round `pos`).
 */
export function pushOut(world: WorldModel, e: Entity, body: MoverBody, pos: Vec3, near?: readonly Entity[]): Push {
  const [ax, az] = bodyAxis(e, body);
  const offs = body.len ? [-1, 0, 1] : [0];
  const feet = pos[1], head = feet + body.h, low = feet + body.over;
  const among = near ?? world.grid.near(pos[0], pos[2], body.r + body.len);
  const held = world.player.held;
  const push: Push = { x: 0, z: 0, hit: null };
  const shove = (dx: number, dz: number, id: string) => {
    pos[0] += dx;
    pos[2] += dz;
    push.x += dx;
    push.z += dz;
    push.hit ??= id;
  };
  const playerIn = body.player && !body.skip.has('player') && e.id !== PLAYER_BODY && !world.has(PLAYER_BODY);
  const reach = body.r + body.len;
  for (let pass = 0; pass < 2; pass++) {
    const before = Math.abs(push.x) + Math.abs(push.z);
    for (const o of among) {
      if (o === e || o.id === held || body.skip.has(o.id) || (o.local && !e.local)) continue;
      const sh = shapeOf(world, o);
      if (!sh) continue;
      if (sh.t === 'structure') {
        if (Math.hypot(pos[0] - o.pos[0], pos[2] - o.pos[2]) > sh.r + reach) continue;
        for (const k of offs) {
          const q: Vec3 = [pos[0] + ax * k, feet, pos[2] + az * k];
          const qx = q[0], qz = q[2];
          resolveBodyVsStructure(o.structure!, o, o.pos, q, body.r, body.h, -Infinity, body.stepUp);
          if (q[0] !== qx || q[2] !== qz) shove(q[0] - qx, q[2] - qz, o.id);
        }
        continue;
      }
      if (o.pos[1] >= head || o.pos[1] + sh.h <= low) continue;
      if (sh.t === 'circle') {
        for (const k of offs) {
          const c = circleVsCircle(pos[0] + ax * k, pos[2] + az * k, body.r, o.pos[0], o.pos[2], sh.r);
          if (c) shove(c.nx * c.depth, c.nz * c.depth, o.id);
        }
        continue;
      }
      // quick reject on the box's bounding circle before turning it
      const bx = o.pos[0] - pos[0], bz = o.pos[2] - pos[2];
      const br = Math.hypot(sh.hx, sh.hz) + reach;
      if (bx * bx + bz * bz > br * br) continue;
      const a = (restFacing(o, { view: sh.side ? 'side' : 'front' }) * Math.PI) / 180;
      const box: Box = { hx: sh.hx, hz: sh.hz, c: Math.cos(a), s: Math.sin(a) };
      for (const k of offs) {
        const c = circleVsBox(pos[0] + ax * k, pos[2] + az * k, body.r, o.pos[0], o.pos[2], box);
        if (c) shove(c.nx * c.depth, c.nz * c.depth, o.id);
      }
    }
    const p = world.player.pos;
    if (playerIn && p[1] < head && p[1] + PLAYER_H > low)
      for (const k of offs) {
        const c = circleVsCircle(pos[0] + ax * k, pos[2] + az * k, body.r, p[0], p[2], PLAYER_RADIUS);
        if (c) shove(c.nx * c.depth, c.nz * c.depth, 'player');
      }
    if (Math.abs(push.x) + Math.abs(push.z) === before) break;
  }
  return push;
}
