/**
 * The runtime side of v2 references (design §3.1-§3.4): what a reference names in the live world when its step
 * starts, where that is, how big it is, and whether a condition holds. Binding (bind.ts) checks references once
 * against figures; this resolves them again each time a step starts, because occupancy, attachments, poses and
 * scales change while a script runs.
 *
 * A reference's role part is looked up in the running script's names (roles, refs of things the program spawned or
 * took off, names bound by `pick`, `use … as` and `each … as`); `player` is the player; in a streamed step, an
 * entity id names that entity. Measures become metres here, at the entity's current scale.
 */
import { hasWater, isWaterSource } from '../sim/liquids';
import { flameLit } from '../sim/flame';
import type { Props } from '../props/schema';
import type { Entity, Vec3 } from '../types';
import type { Engine } from '../engine';
import type { Bound, Script } from '../engine/scheduler';
import type { WarnCode } from '../engine/codes';
import { anchorsOf, parseAnchorRef, resolveIn, fitsAnchor, partsOfKind, type AnchorSet, type FieldClass, type FigAnchor } from '../figure/anchors';
import { anchorWorld, framesOf, restFacing, toWorldAxes } from '../figure/pose';
import { boxCentre, boxSize, restGeometry, type Box } from '../figure/kinds';
import { apply } from '../figure/math';
import { crownHeight, renderHeight } from '../engine/sizing';
import { figureOfEntity, thingAnchorWorld } from '../engine/transform';
import { structureAnchors, structureAnchorLocal } from '../structure/anchors';
import { findMovers, findPieceName } from '../structure/joints';
import type { Structure } from '../structure/types';
import { DEG, rotateY } from '../engine/math';
import type { Figure } from '../figure/types';
import { slotsOf } from '../engine/occupancy';
import { principalExtents } from '../props/units';
import { getFigure } from '../figure/items';
import type { Cond, Len, Rel } from './schema';
import { handFree, isOpen, mountedOn, shutIn, standing } from '../engine/hands';

/**
 * The props a program's needs and conditions read (§2.1): flags, material, unit. The engine's `props` hook
 * supplies them from props/figureProps.ts (figure props, or a structure's thingProps).
 */
export interface ThingProps {
  flags?: readonly string[];
  mat?: string;
  /** The part name of one unit (§2.7), e.g. `slice`; the unit's own key is `<word>#<unit>`. */
  unit?: string;
  /** kg at the figure's own size (§2.2). */
  mass?: number;
}

/** What a reference names in the world. */
export type Target =
  | { k: 'ent'; id: string }
  | { k: 'player' }
  /** An anchor of a code-drawn figure, or of a structure (its host `on` is then a mover's name). */
  | { k: 'anchor'; id: string; a: FigAnchor }
  /** Parts of a code-drawn figure: a part named in a thing program, or a kind's group (a hat's parts). */
  | { k: 'part'; id: string; parts: string[] };

export type RefResult = { ok: true; targets: Target[]; hint?: string } | { ok: false; code: WarnCode; msg: string };

/** A thing's anchors: its figure's, or its structure's (no parts to name); null for pictures. */
export function anchorSetOf(e: Entity): { fig: Figure | null; set: AnchorSet } | null {
  if (e.structure) return { fig: null, set: structureAnchors(e.structure) };
  const fig = figureOfEntity(e);
  return fig ? { fig, set: anchorsOf(fig) } : null;
}

/**
 * What a name means on a structure, which has no parts to name (§1.9): for `operate`, the joints `findMovers`
 * reaches by that name (`door`, `windows`, `flag`); for `detach` and `reattach`, the piece of that name (`roof`).
 * Empty when it names neither, or when the op names no part.
 */
export function structureNamed(s: Structure, name: string, op: string | undefined): string[] {
  if (op === 'operate') return findMovers(s, name).map((m) => m.name);
  if (op === 'detach' || op === 'reattach') {
    const piece = findPieceName(s, name);
    return piece ? [piece] : [];
  }
  return [];
}

/** An anchor of a thing by canonical name. */
export function anchorNamed(e: Entity, name: string): FigAnchor | undefined {
  return anchorSetOf(e)?.set.list.find((a) => a.name === name);
}

/** The entities a role or bound name stands for, without any anchor suffix. */
function baseOf(engine: Engine, script: Script | null, role: string): { b: Bound | null; player?: true } | null {
  const b = script?.lookup(role);
  if (b) return { b };
  if (role === 'player') return { b: null, player: true };
  if (engine.world.has(role)) return { b: { k: 'ent', ids: [role] } };
  return null;
}

/**
 * Resolve a reference in a field class. Place, test and set fields get every match in canonical order (the caller
 * applies occupancy and fit); point and part fields get exactly one (else ANCHOR_AMBIGUOUS or ANCHOR_MISSING).
 */
export function resolveRef(engine: Engine, script: Script | null, ref: string, field: FieldClass | 'place', cls: 'thing' | 'shared' = script?.programClass ?? 'thing'): RefResult {
  const r = parseAnchorRef(ref);
  if (!r) return { ok: false, code: 'ANCHOR_MISSING', msg: `"${ref}" is not a reference` };
  const base = baseOf(engine, script, r.role);
  if (!base) return { ok: false, code: 'STEP_SKIPPED', msg: `"${r.role}" is not there` };
  const suffix = r.name !== undefined || r.type !== undefined || r.kind !== undefined;
  if (base.player) return suffix ? { ok: false, code: 'ANCHOR_MISSING', msg: `the player has no anchors (${ref})` } : { ok: true, targets: [{ k: 'player' }] };
  const b = base.b!;
  if (b.k === 'anchor') {
    const e = engine.world.get(b.ent);
    const a = e ? anchorNamed(e, b.name) : undefined;
    if (!e || !a) return { ok: false, code: 'ANCHOR_MISSING', msg: `${r.role} (${b.ent}.${b.name}) is gone` };
    return { ok: true, targets: [{ k: 'anchor', id: e.id, a }] };
  }
  if (b.k === 'part') return engine.world.has(b.ent) ? { ok: true, targets: [{ k: 'part', id: b.ent, parts: [...b.parts] }] } : { ok: false, code: 'ANCHOR_MISSING', msg: `${r.role} is gone` };
  const ids = b.ids.filter((id) => engine.world.has(id));
  if (!suffix) return ids.length || !b.ids.length ? { ok: true, targets: ids.map((id) => ({ k: 'ent', id })), ...(b.hint ? { hint: b.hint } : {}) } : { ok: false, code: 'STEP_SKIPPED', msg: `${r.role} (${b.ids.join(', ')}) is gone` };
  const targets: Target[] = [];
  const many = field === 'test' || field === 'set' || field === 'place';
  for (const id of ids) {
    const e = engine.world.get(id)!;
    const got = anchorSetOf(e);
    if (!got) {
      if (!many) return { ok: false, code: 'ANCHOR_MISSING', msg: `${e.word} (${id}) has no anchors for ${ref}` };
      continue;
    }
    const res = resolveIn(got.fig, got.set, ref, many ? 'set' : field === 'part' ? 'part' : 'point', { cls, strict: false });
    if (!res.ok) {
      if (many && res.code === 'ANCHOR_MISSING') continue;
      return { ok: false, code: res.code, msg: `${e.word} (${id}): ${res.msg}` };
    }
    let anchors = res.anchors;
    // in place and point fields, @top is the derived top alone (§3.2)
    if (field === 'place' && r.type === 'top') anchors = anchors.filter((a) => a.name === 'top');
    for (const a of anchors) targets.push({ k: 'anchor', id, a });
    if (!anchors.length && (res.parts?.length || res.part)) targets.push({ k: 'part', id, parts: res.parts?.length ? res.parts : [res.part!] });
  }
  if (!many && !targets.length) return { ok: false, code: 'ANCHOR_MISSING', msg: `nothing matches ${ref}` };
  return { ok: true, targets, ...(b.hint ? { hint: b.hint } : {}) };
}

/** The one target of a point reference, or null after a warning. */
export function pointRef(engine: Engine, script: Script | null, ref: string, what: string): Target | null {
  const res = resolveRef(engine, script, ref, 'point');
  if (!res.ok) {
    engine.warn(res.code, `${what}: ${res.msg}`);
    return null;
  }
  if (res.targets.length !== 1) {
    engine.warn(res.targets.length ? 'ANCHOR_AMBIGUOUS' : 'ANCHOR_MISSING', `${what}: ${ref} matches ${res.targets.length}`);
    return null;
  }
  return res.targets[0];
}

/** The things attached at an anchor (its occupants), in id order. */
export function occupantsOf(engine: Engine, id: string, a: FigAnchor): string[] {
  return engine.occupancy.attached(id, a.name);
}

/**
 * The entities an `Id` field names (§3.2): a role's entity (each member of a `many` role), the player, or, for a
 * reference to anchors, every occupant of every matching anchor as of now (`first` keeps only the first: `face`,
 * `rel.of`, `attach.to`, `use.for`). An empty list is EMPTY; null is a reference to nothing (warned by the caller).
 */
export function entitiesOf(engine: Engine, script: Script | null, ref: string, first = false): { ids: string[]; occupants: boolean } | { error: { code: WarnCode; msg: string } } {
  const res = resolveRef(engine, script, ref, 'set');
  if (!res.ok) return { error: { code: res.code, msg: res.msg } };
  const ids: string[] = [];
  let occupants = false;
  for (const t of res.targets) {
    if (t.k === 'ent') ids.push(t.id);
    else if (t.k === 'player') ids.push('player');
    else if (t.k === 'anchor') {
      occupants = true;
      for (const o of occupantsOf(engine, t.id, t.a)) if (!ids.includes(o)) ids.push(o);
    } else occupants = true;
  }
  return { ids: first ? ids.slice(0, 1) : ids, occupants };
}

/* ----- where things are ----- */

/** A figure-space point (or direction) of an entity into world space, and back. */
function figToWorld(e: Entity, fig: Figure | null, p: Vec3, scaled = true): Vec3 {
  if (fig) return toWorldAxes(e, fig, p, scaled);
  const k = scaled ? e.scale : 1;
  return rotateY([p[0] * k, p[1] * k, p[2] * k], (e.yaw ?? 0) * DEG);
}
/** A world-axes offset (metres) into an entity's own frame (+x left, +y up, +z front), unscaled metres. */
export function worldToFrame(e: Entity, v: Vec3): Vec3 {
  const fig = e.structure ? null : figureOfEntity(e);
  const a = (fig ? restFacing(e, fig) : (e.yaw ?? 0)) * DEG;
  return rotateY(v, -a);
}
/** An offset in an entity's own frame (metres) into world axes. */
export function frameToWorld(e: Entity, v: Vec3): Vec3 {
  const fig = e.structure ? null : figureOfEntity(e);
  return figToWorld(e, fig, v, false);
}

/** The posed box centres of parts, averaged, in figure space. */
export function partsCentre(e: Entity, fig: Figure, parts: readonly string[]): Vec3 {
  const frames = framesOf(e, fig);
  const g = restGeometry(fig);
  const sum: Vec3 = [0, 0, 0];
  let n = 0;
  for (const p of parts) {
    const f = frames.get(p);
    const b = g.local.get(p);
    if (!f || !b) continue;
    const c = apply(f.R, boxCentre(b));
    sum[0] += f.T[0] + c[0];
    sum[1] += f.T[1] + c[1];
    sum[2] += f.T[2] + c[2];
    n++;
  }
  return n ? [sum[0] / n, sum[1] / n, sum[2] / n] : [0, 0, 0];
}

/** Where a target is in the world now, and its outward normal (world axes) when it has one. */
export function pointOf(engine: Engine, t: Target): { at: Vec3; n?: Vec3 } | null {
  const w = engine.world;
  if (t.k === 'player') return { at: [...w.player.pos] };
  const e = w.get(t.id);
  if (!e) return null;
  const base = w.worldPos(e);
  const add = (v: Vec3): Vec3 => [base[0] + v[0], base[1] + v[1], base[2] + v[2]];
  if (t.k === 'ent') return { at: base };
  if (t.k === 'anchor') {
    if (e.structure) {
      const at = figToWorld(e, null, structureAnchorLocal(t.a));
      return { at: add(at), ...(t.a.n ? { n: figToWorld(e, null, t.a.n, false) } : {}) };
    }
    const fig = figureOfEntity(e);
    if (!fig) return { at: base };
    const aw = thingAnchorWorld(e, fig, t.a, (id) => w.get(id));
    return { at: add(aw.at), ...(aw.n ? { n: aw.n } : {}) };
  }
  const fig = figureOfEntity(e);
  if (!fig) return { at: base };
  return { at: add(figToWorld(e, fig, partsCentre(e, fig, t.parts))) };
}

/** The height of a target above the ground under its entity (`{y: ref}`, §3.1). */
export function heightOf(engine: Engine, t: Target): number {
  const p = pointOf(engine, t);
  if (!p) return 0;
  const id = t.k === 'player' ? null : t.id;
  const e = id ? engine.world.get(id) : undefined;
  const at = e ? engine.world.worldPos(e) : p.at;
  return p.at[1] - engine.world.ground(at[0], at[2]);
}

/* ----- how big things are (§3.1) ----- */

export interface Extents {
  w: number;
  h: number;
  d: number;
  s: number;
  r: number;
  travel: number;
  leg: number;
  reach: number;
}

const union = (a: Box, b: Box): Box => ({ min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])], max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])] });

/** An entity's body measures at its scale: crown height when it has a head, box width and depth, its wheels' or
 *  ball's radius, its slider's travel, its leg (half its body length when it has none) and its arm reach. */
function bodyExtents(e: Entity): Extents {
  const k = e.scale;
  if (e.structure) {
    const b = e.structure.bounds;
    const w = b.w * k, h = b.h * k, d = b.d * k;
    return { w, h, d, s: Math.max(w, h, d), r: h / 2, travel: 0, leg: Math.max(w, d) / 2, reach: h * 0.4 };
  }
  const fig = figureOfEntity(e);
  if (!fig) {
    const h = renderHeight(e);
    return { w: h, h, d: h, s: h, r: h / 2, travel: 0, leg: h / 2, reach: h * 0.4 };
  }
  const list = anchorsOf(fig).list;
  const w = 2 * fig.halfW * k, d = 2 * fig.halfD * k;
  const h = crownHeight(fig) * k;
  const s = Math.max(w, fig.heightM * k, d);
  const of = (type: string, key: 'r' | 'travel' | 'len' | 'reach') => {
    const v = list.filter((a) => a.type === type && a.m?.[key] !== undefined).map((a) => Math.abs(a.m![key]!));
    return v.length ? Math.max(...v) : undefined;
  };
  const wr = of('wheel', 'r');
  const r = wr !== undefined ? wr * k : s / 2;
  const leg = (of('hip', 'len') ?? of('foot', 'len') ?? Math.max(fig.halfW, fig.halfD)) * k;
  const reach = (of('hand', 'reach') ?? of('chest', 'reach') ?? fig.heightM * 0.4) * k;
  const travel = (of('slider', 'travel') ?? 0) * k;
  return { w, h, d, s, r, travel, leg, reach };
}

/** The measures of a target: a body, an anchor's `ext` (w across, d along, h depth) else its host part's box, or
 *  parts' rest boxes. Everything but metres scales with the entity. */
export function extentsOf(engine: Engine, t: Target): Extents | null {
  if (t.k === 'player') return { w: 0.5, h: 1.7, d: 0.3, s: 1.7, r: 0.25, travel: 0, leg: 0.8, reach: 0.7 };
  const e = engine.world.get(t.id);
  if (!e) return null;
  const body = bodyExtents(e);
  if (t.k === 'ent') return body;
  const k = e.scale;
  const fig = e.structure ? null : figureOfEntity(e);
  const boxOf = (parts: readonly string[]): Vec3 | null => {
    if (!fig || !parts.length) return null;
    const g = restGeometry(fig);
    let b: Box | undefined;
    for (const p of parts) {
      const pb = g.world.get(p);
      if (pb) b = b ? union(b, pb) : pb;
    }
    return b ? boxSize(b) : null;
  };
  if (t.k === 'part') {
    const sz = boxOf(t.parts) ?? [0, 0, 0];
    const [w, h, d] = [sz[0] * k, sz[1] * k, sz[2] * k];
    const s = Math.max(w, h, d);
    return { ...body, w, h, d, s, r: s / 2 };
  }
  const a = t.a;
  let w: number, h: number, d: number;
  if (a.ext) [w, d, h] = [a.ext[0] * k, a.ext[1] * k, a.ext[2] * k];
  else {
    const sz = (a.on ? boxOf([a.on]) : null) ?? [body.w, body.h, body.d].map((v) => v / k);
    [w, h, d] = [sz[0] * k, sz[1] * k, sz[2] * k];
  }
  const s = Math.max(w, h, d);
  const m = a.m ?? {};
  return {
    w,
    h,
    d,
    s,
    r: m.r !== undefined ? m.r * k : s / 2,
    travel: m.travel !== undefined ? Math.abs(m.travel) * k : body.travel,
    leg: m.len !== undefined ? m.len * k : body.leg,
    reach: m.reach !== undefined ? m.reach * k : body.reach,
  };
}

/** A measure in metres, now (§3.1): `of`, else the default target (the anchor or part the step acts on, else its
 *  role). Null after a warning when what it is measured on is not there. */
export function measure(engine: Engine, script: Script | null, rel: Rel, dflt: Target | null): number | null {
  if (rel.u === 'm') return rel.v;
  const t = rel.of ? pointRef(engine, script, rel.of, 'a measure') : dflt;
  if (!t) {
    if (!rel.of) engine.warn('ANCHOR_MISSING', `a measure in ${rel.u} has nothing to be measured on`);
    return null;
  }
  const x = extentsOf(engine, t);
  return x ? rel.v * x[rel.u] : null;
}

/** A length in metres, now: a measure, the height of an anchor above the ground under its entity, or 0. */
export function lenOf(engine: Engine, script: Script | null, len: Len, dflt: Target | null): number {
  if (len === 0) return 0;
  if ('y' in len) {
    const t = pointRef(engine, script, len.y, 'a height');
    return t ? heightOf(engine, t) : 0;
  }
  return measure(engine, script, len, dflt) ?? 0;
}

/* ----- fit (§3.4, §2.7) ----- */

/** A thing's principal extents in metres (its figure's box at its scale, else its picture). */
export function itemExtents(e: Entity): Vec3 {
  const fig = e.structure ? null : figureOfEntity(e);
  if (fig) return [2 * fig.halfW * e.scale, fig.heightM * e.scale, 2 * fig.halfD * e.scale];
  if (e.structure) return [e.structure.bounds.w * e.scale, e.structure.bounds.h * e.scale, e.structure.bounds.d * e.scale];
  const h = renderHeight(e);
  return [h, h, h];
}

/** Whether a thing fits an anchor of an entity (only openings test it; anything fits a seat or a top). A unit
 *  taken off its owner (`cheese#slice`) is measured by its principal box, with its drawn turn removed (§2.7). */
export function fitsAt(engine: Engine, item: Entity, host: Entity, a: FigAnchor): boolean {
  const fig = item.word.includes('#') && !item.structure ? figureOfEntity(item) : null;
  return fitsAnchor(a, fig ? principalExtents(fig, item.scale) : itemExtents(item), host.scale);
}

/** The figure of one unit of a thing (props' `unit`, §2.7): the slice of a cheese wedge; null without one. */
export function unitFigure(engine: Engine, item: Entity): Figure | null {
  if (item.structure || item.word.includes('#')) return null;
  const unit = engine.props(item)?.unit;
  const fig = unit ? figureOfEntity(item) : null;
  return fig && unit ? (getFigure(`${fig.key}#${unit}`) ?? null) : null;
}

/** Whether one unit of a thing fits an anchor (its principal box at the thing's scale). */
export function unitFitsAt(engine: Engine, item: Entity, host: Entity, a: FigAnchor): boolean {
  // (once its unit has come off, there is no unit left to fit: the cheese's slice is already in the toaster)
  const unit = engine.props(item)?.unit;
  if (unit && item.state[`off_${unit}`] === true) return false;
  const u = unitFigure(engine, item);
  return !!u && fitsAnchor(a, principalExtents(u, item.scale), host.scale);
}

/** Whether a slot of the anchor is free for `holder` (it holds or sits in one, or one is free). */
export function freeFor(engine: Engine, holder: string | null, id: string, a: FigAnchor): boolean {
  const slots = slotsOf(a);
  return holder ? engine.occupancy.freeFor(holder, id, a.name, slots) : engine.occupancy.free(id, a.name, slots) > 0;
}

/* ----- conditions (§3.4), evaluated when their step starts ----- */

const HOLDING = new Set(['hand', 'chest', 'mouth']);

function entityOf(engine: Engine, script: Script | null, role: string): Entity | undefined {
  const got = entitiesOf(engine, script, role, true);
  if ('error' in got) return undefined;
  return got.ids[0] ? engine.world.get(got.ids[0]) : undefined;
}

/** How much a body can pick up and carry in its arms: this share of its own mass (a 78 kg man about 31 kg, a
 *  36 kg boy about 14 kg). */
export const LIFT_SHARE = 0.4;

/** An entity's mass in kg: its props' mass at its figure's own size, times the cube of how much bigger it is drawn
 *  (a watermelon drawn twice the size weighs 8 times as much). Unknown props weigh 1 kg. */
export function massOf(engine: Engine, e: Entity): number {
  const m = engine.props(e)?.mass ?? 1;
  const k = e.scale || 1;
  return m * k * k * k;
}

/** Whether `by` can pick `item` up: a holdable thing (one hand, or both arms when wider than the chest, §2.1)
 *  no heavier than LIFT_SHARE of `by`'s own mass. */
export function canLift(engine: Engine, by: Entity, item: Entity): boolean {
  if (by.id === item.id || !(engine.props(item)?.flags ?? []).includes('holdable')) return false;
  return massOf(engine, item) <= LIFT_SHARE * massOf(engine, by);
}

/** Whether a condition holds on the live world. A reference to nothing is false (test fields, §3.2). */
export function evalCond(engine: Engine, script: Script | null, c: Cond): boolean {
  if ('not' in c) return !evalCond(engine, script, c.not);
  if ('all' in c) return c.all.every((x) => evalCond(engine, script, x));
  if ('any' in c) return c.any.some((x) => evalCond(engine, script, x));
  if ('chance' in c) {
    const root = script?.root;
    const n = root ? root.draws++ : 0;
    const actor = root?.cause.actor ?? '';
    return engine.rngFor(`chance${n}`, actor, root?.id ?? '')() < c.chance;
  }
  if ('cmp' in c) {
    const [a, op, b] = c.cmp;
    const x = lenOf(engine, script, a, null);
    const y = lenOf(engine, script, b, null);
    return op === '<' ? x < y : op === '<=' ? x <= y : op === '>' ? x > y : x >= y;
  }
  if ('free' in c) {
    const res = resolveRef(engine, script, c.free, 'test');
    if (!res.ok) return false;
    return res.targets.some((t) => t.k === 'anchor' && freeFor(engine, null, t.id, t.a));
  }
  if ('fits' in c) {
    const item = entityOf(engine, script, c.fits);
    const res = resolveRef(engine, script, c.into, 'test');
    if (!item || !res.ok) return false;
    // with `unit`, the whole is tried first and then one unit of it (props' unit, §2.7)
    return res.targets.some((t) => {
      if (t.k !== 'anchor') return false;
      const host = engine.world.get(t.id);
      return !!host && freeFor(engine, item.id, t.id, t.a) && (fitsAt(engine, item, host, t.a) || (!!c.unit && unitFitsAt(engine, item, host, t.a)));
    });
  }
  if ('has' in c) {
    const e = entityOf(engine, script, c.has);
    if (!e) return false;
    if (c.flag && !(engine.props(e)?.flags ?? []).includes(c.flag)) return false;
    if (c.anchor) {
      const [type, side] = c.anchor.split(':');
      const set = anchorSetOf(e)?.set.list ?? [];
      if (!set.some((a) => a.type === type && (!side || a.side === side))) return false;
    }
    if (c.kind) {
      const fig = e.structure ? null : figureOfEntity(e);
      if (!fig || !partsOfKind(fig, c.kind).length) return false;
    }
    return true;
  }
  if ('filled' in c) {
    const e = entityOf(engine, script, c.filled);
    return !!e && hasWater(e);
  }
  if ('lit' in c) {
    const e = entityOf(engine, script, c.lit);
    return !!e && flameLit(e, engine.props(e) as Props | null);
  }
  if ('water' in c) {
    const e = entityOf(engine, script, c.water);
    return !!e && isWaterSource(engine, e);
  }
  if ('mat' in c) {
    const e = entityOf(engine, script, c.mat);
    return !!e && engine.props(e)?.mat === c.is;
  }
  if ('liftable' in c) {
    const item = entityOf(engine, script, c.liftable);
    const by = entityOf(engine, script, c.by);
    return !!item && !!by && canLift(engine, by, item);
  }
  if ('held' in c) {
    const item = entityOf(engine, script, c.held);
    const by = entityOf(engine, script, c.by);
    if (!item || !by || item.parent !== by.id || !item.anchor?.startsWith('@')) return false;
    const a = anchorNamed(by, item.anchor.slice(1));
    return !!a && HOLDING.has(a.type);
  }
  if ('state' in c) {
    const e = entityOf(engine, script, c.state);
    if (!e) return false;
    const v = e.state[c.key];
    return c.eq === undefined ? !!v : v === c.eq;
  }
  if ('meter' in c) {
    const e = entityOf(engine, script, c.meter);
    // MERGE: meters live on the entity once the 1d kernel lands (Entity.sim); until then every meter reads 0
    const v = Number((e as unknown as { sim?: Record<string, number> } | undefined)?.sim?.[c.key] ?? 0);
    return (c.gte === undefined || v >= c.gte) && (c.lt === undefined || v < c.lt);
  }
  if ('handfree' in c) {
    const by = entityOf(engine, script, c.handfree);
    const item = c.for !== undefined ? entityOf(engine, script, c.for) : undefined;
    return !!by && handFree(engine, by.id, item?.id);
  }
  if ('standing' in c) {
    const e = entityOf(engine, script, c.standing);
    return !!e && standing(engine, e.id);
  }
  if ('mounted' in c) {
    const e = entityOf(engine, script, c.mounted);
    return !!e && !!mountedOn(engine, e.id);
  }
  if ('open' in c) {
    const e = entityOf(engine, script, c.open);
    return !!e && isOpen(engine, e.id);
  }
  if ('loose' in c) {
    const e = entityOf(engine, script, c.loose);
    return !!e && !shutIn(engine, e.id);
  }
  if ('idle' in c) {
    const e = entityOf(engine, script, c.idle);
    return !!e && engine.actorIdle(e.id, script?.root.id);
  }
  if ('near' in c) {
    const a = entityOf(engine, script, c.near[0]);
    const b = entityOf(engine, script, c.near[1]);
    if (!a || !b) return false;
    const within = measure(engine, script, c.within, { k: 'ent', id: a.id });
    if (within === null) return false;
    const p = engine.world.worldPos(a), q = engine.world.worldPos(b);
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= within;
  }
  return false;
}
