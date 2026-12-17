import type { Entity, Vec3 } from '../types';
import { renderHeight } from './sizing';
import { structureTopAt } from '../structure/collide';
import { figureFor } from '../figure/items';
import { anchorWorld, framesOf, restFacing, toWorldAxes } from '../figure/pose';
import { anchorByName, anchorPosed, sinkDepth, type FigAnchor } from '../figure/anchors';
import { apply, type M3 } from '../figure/math';
import { HOLDS, fistTop, heldPlacement } from '../figure/hold';
import type { FigPart, Figure } from '../figure/types';
import { boxCentre, kindOf, restGeometry } from '../figure/kinds';
import { structureAnchors } from '../structure/anchors';
import { rotPlacement } from '../props/units';

/**
 * A thing the engine simulates as a solid model: its yaw is simply the way it faces (no turning its face to the
 * viewer). The viewer's Look is drawing only (decision 12): every client simulates the same models, and the paper
 * look turns its cutouts to read from the camera as it draws them. Only a look of the thing's own (the visuals
 * demo's rows, shared like the rest of it) makes a flat cutout of it here.
 */
export function isSolidFigure(e: Entity): boolean {
  if (!figureOfEntity(e)) return false;
  return e.look !== 'paper';
}

/** The code-drawn figure an entity is simulated as (null for buildings, things forced to be pictures and words
 *  without one), whatever Look a client draws it in. */
export function figureOfEntity(e: Entity): Figure | null {
  if (e.structure || e.look === 'sprite') return null;
  // the same lookup the client draws with (a "pony" is drawn as the horse, so it moves as the horse)
  return figureFor(e.word);
}

export type EntityLookup = (id: string) => Entity | undefined;

/** The anchor an attachment's `@name` means on a code-drawn parent: its canonical name, else (v1) a socket name. */
export function parentAnchor(parent: Entity, name: string): { fig: Figure; a: FigAnchor } | null {
  const fig = figureOfEntity(parent);
  const a = fig ? anchorByName(fig, name) : undefined;
  return fig && a ? { fig, a } : null;
}

/** The derived top's point relative to an entity's feet, in world axes (null for structures and pictures). */
export function topPoint(e: Entity): Vec3 | null {
  if (e.structure) return null;
  const fig = figureOfEntity(e);
  const a = fig ? anchorByName(fig, 'top') : undefined;
  return fig && a ? anchorWorld(e, fig, a).at : null;
}

/** Height of an entity's derived top above its feet (its render height when it has no figure). */
export function topHeight(e: Entity): number {
  return topPoint(e)?.[1] ?? renderHeight(e);
}

/**
 * Where a held child's feet go for a holding anchor at `at` (normal `n`) when it has no handle: its centre half its
 * extent out along the normal, so a football rests against the chest rather than in it. A thing with a handle is
 * held by it, pointing the way it is held (figure/hold.ts, heldPlacement).
 */
export function holdOffset(at: Vec3, n: Vec3 | undefined, child: Entity): Vec3 {
  const fig = figureOfEntity(child);
  const dir = n ?? [0, 0, 1];
  if (!fig) {
    const h = renderHeight(child);
    return [at[0] + (dir[0] * h) / 2, at[1] + (dir[1] * h) / 2 - h / 2, at[2] + (dir[2] * h) / 2];
  }
  // its box's middle out along the normal by as far as the box reaches that way, so it rests against the anchor
  const all = restGeometry(fig).all;
  const mid = toWorldAxes(child, fig, boxCentre(all));
  const out = reachOut(fig, child, all, dir);
  return [at[0] + dir[0] * out - mid[0], at[1] + dir[1] * out - mid[1], at[2] + dir[2] * out - mid[2]];
}

/**
 * A thing held in a hand by its middle kept beside the holder's body, not in it: pushed out along the holder's side
 * (the hand's side of the body) until the side of its box nearest the body is clear of the widest of the holder's
 * head, torso and hips (a laptop or a skateboard in a hand hanging at the side, a bottle in a hand raised by the head).
 * One held out in front of the body or behind it (a bottle handed over) is already clear and stays where it is.
 */
function besideBody(holder: Entity, hfig: Figure, child: Entity, fig: Figure, feet: Vec3): Vec3 {
  const body = bodyHalf(hfig);
  const k = holder.scale || 1;
  const half = body.half * k;
  if (!half) return feet;
  const a = (restFacing(holder, hfig) * Math.PI) / 180;
  const left: Vec3 = [Math.cos(a), 0, -Math.sin(a)];
  const fwd: Vec3 = [Math.sin(a), 0, Math.cos(a)];
  const all = restGeometry(fig).all;
  const mid = toWorldAxes(child, fig, boxCentre(all));
  const f = (feet[0] + mid[0]) * fwd[0] + (feet[2] + mid[2]) * fwd[2];
  const deep = reachOut(fig, child, all, fwd);
  if (f - deep >= body.front * k || f + deep <= body.back * k) return feet;
  const c = (feet[0] + mid[0]) * left[0] + (feet[2] + mid[2]) * left[2];
  const sgn = c >= 0 ? 1 : -1;
  const inward = reachOut(fig, child, all, [-left[0] * sgn, 0, -left[2] * sgn]);
  const push = Math.max(0, half - (Math.abs(c) - inward));
  return [feet[0] + left[0] * sgn * push, feet[1], feet[2] + left[2] * sgn * push];
}

/** A thing carried at the chest that reaches up past the chin kept in front of the face, not in it: pushed forward
 *  until the side of its box nearest the holder is clear of the front of the head (a chair carried in both arms). */
function clearOfFace(holder: Entity, hfig: Figure, child: Entity, fig: Figure, feet: Vec3): Vec3 {
  const head = headBox(hfig);
  if (!head) return feet;
  const k = holder.scale || 1;
  const all = restGeometry(fig).all;
  const top = feet[1] + (all.max[1] - 0) * child.scale;
  if (top < head.min * k) return feet;
  const a = (restFacing(holder, hfig) * Math.PI) / 180;
  const fwd: Vec3 = [Math.sin(a), 0, Math.cos(a)];
  const mid = toWorldAxes(child, fig, boxCentre(all));
  const c = (feet[0] + mid[0]) * fwd[0] + (feet[2] + mid[2]) * fwd[2];
  const back = reachOut(fig, child, all, [-fwd[0], 0, -fwd[2]]);
  const push = Math.max(0, head.front * k - (c - back));
  return [feet[0] + fwd[0] * push, feet[1], feet[2] + fwd[2] * push];
}

const heads = new WeakMap<Figure, { min: number; front: number } | null>();
/** The bottom and the front of a figure's head (its head parts together), figure units at rest. */
function headBox(fig: Figure): { min: number; front: number } | null {
  let h = heads.get(fig);
  if (h === undefined) {
    const g = restGeometry(fig);
    h = null;
    for (const p of fig.parts) {
      const b = g.world.get(p.name);
      if (!b || kindOf(fig, p.name) !== 'head') continue;
      h = h ? { min: Math.min(h.min, b.min[1]), front: Math.max(h.front, b.max[2]) } : { min: b.min[1], front: b.max[2] };
    }
    heads.set(fig, h);
  }
  return h;
}

const halves = new WeakMap<Figure, { half: number; front: number; back: number }>();
/** Half the width of a body (its head, torso or hips, the widest), and how far they come forward (front) and back
 *  (back, negative) of its origin, figure units at rest; all 0 for none. */
function bodyHalf(fig: Figure): { half: number; front: number; back: number } {
  let h = halves.get(fig);
  if (h === undefined) {
    const g = restGeometry(fig);
    h = { half: 0, front: 0, back: 0 };
    for (const p of fig.parts) {
      const k = kindOf(fig, p.name);
      const b = g.world.get(p.name);
      if (b && (k === 'torso' || k === 'pelvis' || k === 'head')) {
        h.half = Math.max(h.half, Math.abs(b.min[0]), Math.abs(b.max[0]));
        h.front = Math.max(h.front, b.max[2]);
        h.back = Math.min(h.back, b.min[2]);
      }
    }
    halves.set(fig, h);
  }
  return h;
}

/** How far a thing's box reaches from its middle along a world direction: as the ellipsoid it holds for a round
 *  thing (a watermelon), else as the box, turned by its own facing; a melon held crosswise rests against the
 *  chest by its depth, not its length. */
function reachOut(fig: Figure, child: Entity, all: { min: Vec3; max: Vec3 }, d: Vec3): number {
  // the direction in the thing's own axes (toWorldAxes undone, unscaled)
  const local = fromWorldAxes(child, fig, d);
  const k = child.scale || 1;
  const e = [0, 1, 2].map((i) => ((all.max[i] - all.min[i]) / 2) * k * local[i]);
  return roundOf(fig) ? Math.hypot(e[0], e[1], e[2]) : Math.abs(e[0]) + Math.abs(e[1]) + Math.abs(e[2]);
}

/** A world direction in a thing's own figure axes (toWorldAxes undone, unscaled). */
function fromWorldAxes(e: Entity, fig: Figure, d: Vec3): Vec3 {
  const a = (restFacing(e, fig) * Math.PI) / 180;
  return [d[0] * Math.cos(a) - d[2] * Math.sin(a), d[1], d[0] * Math.sin(a) + d[2] * Math.cos(a)];
}

/** Whether a figure's biggest part is round (a ball, a capsule, a dome), not a box. */
function roundOf(fig: Figure): boolean {
  let r = rounds.get(fig);
  if (r === undefined) {
    const big = fig.parts.reduce<FigPart | undefined>((b, p) => (!b || p.size[0] * p.size[1] * p.size[2] > b.size[0] * b.size[1] * b.size[2] ? p : b), undefined);
    rounds.set(fig, (r = !!big && big.shape !== 'box' && big.shape !== 'wedge'));
  }
  return r;
}
const rounds = new WeakMap<Figure, boolean>();

/**
 * Anchor offset of a child relative to its parent's feet point, in world axes. `@name` is an anchor of a
 * code-drawn parent by canonical name (v1 socket names still find theirs), riding its host part as posed: a slot
 * sinks the child (bread sticks out of a toaster), a hook hangs it below, a hand, chest or mouth holds it by its
 * grip. On a structure, `@top` and `top` are the surface under the child's own offset (a cat lands on the roof
 * slope, not at the chimney's height). Plain `top` is the derived top's point.
 */
export function anchorOffset(parent: Entity, anchor: Entity['anchor'], childRel?: Vec3, child?: Entity): Vec3 {
  if (parent.structure && (anchor === 'top' || anchor === '@top')) {
    const top = childRel ? structureTopAt(parent.structure, parent, [0, 0, 0], childRel[0], childRel[2]) : null;
    return [0, top ?? structureAnchors(parent.structure).list.find((a) => a.name === 'top')!.u[1] * (parent.scale || 1), 0];
  }
  if (anchor && anchor.startsWith('@')) {
    const hit = parentAnchor(parent, anchor.slice(1));
    if (!hit) return [0, topHeight(parent), 0];
    const { at, n } = anchorWorld(parent, hit.fig, hit.a);
    if (!child) return at;
    if (HOLDS.has(hit.a.type)) {
      const cf = figureOfEntity(child);
      const held = cf ? heldPlacement(parent, hit.fig, hit.a, child, cf) : null;
      if (held) return held.feet;
      const feet = holdOffset(at, (cf && fistTop(parent, hit.fig, hit.a)) || n, child);
      if (cf && hit.a.type === 'hand') return besideBody(parent, hit.fig, child, cf, feet);
      return cf && hit.a.type === 'chest' ? clearOfFace(parent, hit.fig, child, cf, feet) : feet;
    }
    // a thing turned to fit (a sheet on edge) sinks by its turned height
    const cf = child.rot ? figureOfEntity(child) : null;
    const h = cf && child.rot ? rotPlacement(cf, child.rot).height * child.scale : renderHeight(child);
    // (an inside's point is its floor: a mug stands on the microwave's turntable)
    if (hit.a.type === 'slot' || hit.a.type === 'pocket') return [at[0], at[1] - sinkDepth(hit.a, h, parent.scale), at[2]];
    if (hit.a.type === 'hook') return [at[0], at[1] - h, at[2]];
    return at;
  }
  switch (anchor) {
    case 'top':
      return topPoint(parent) ?? [0, renderHeight(parent), 0];
    case 'held':
      return [0, renderHeight(parent) * 0.45, 0];
    case 'front':
    case 'inside':
    default:
      return [0, 0, 0];
  }
}

/**
 * An anchor of an entity relative to its feet, in world axes, as it is drawn: a thing held by its handle is turned
 * the way it is held (figure/hold.ts), so its tip, its mouth or its grip is where the turned thing has it; anything
 * else as anchorWorld has it.
 */
export function thingAnchorWorld(e: Entity, fig: Figure, a: FigAnchor, lookup: EntityLookup): { at: Vec3; n?: Vec3 } {
  const turn = heldTurnOf(e, fig, lookup);
  if (!turn) return anchorWorld(e, fig, a);
  const p = anchorPosed(fig, a, framesOf(e, fig));
  const k = e.scale;
  const at = apply(turn, p.at);
  return { at: [at[0] * k, at[1] * k, at[2] * k], ...(p.n ? { n: apply(turn, p.n) } : {}) };
}

/** The turn (figure space to world axes) of a thing held by its handle, or null for anything else. */
export function heldTurnOf(e: Entity, fig: Figure, lookup: EntityLookup): M3 | null {
  if (!e.parent || !e.anchor?.startsWith('@')) return null;
  const parent = lookup(e.parent);
  const hit = parent ? parentAnchor(parent, e.anchor.slice(1)) : null;
  return parent && hit ? (heldPlacement(parent, hit.fig, hit.a, e, fig)?.R ?? null) : null;
}

/** World-space feet position, following the parent chain (cycles are rejected at attach time; depth is capped anyway). */
export function worldPos(e: Entity, lookup: EntityLookup): Vec3 {
  let x = e.pos[0];
  let y = e.pos[1];
  let z = e.pos[2];
  let cur = e;
  for (let depth = 0; depth < 6 && cur.parent; depth++) {
    const parent = lookup(cur.parent);
    if (!parent) break;
    const [ax, ay, az] = anchorOffset(parent, cur.anchor, cur.pos, cur);
    x += parent.pos[0] + ax;
    y += parent.pos[1] + ay;
    z += parent.pos[2] + az;
    cur = parent;
  }
  return [x, y, z];
}

/** World height of an entity's derived top (its render height above its feet when it has no figure). */
export function topOf(e: Entity, lookup: EntityLookup): number {
  return worldPos(e, lookup)[1] + topHeight(e);
}

export function dist2D(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dz = a[2] - b[2];
  return Math.hypot(dx, dz);
}
