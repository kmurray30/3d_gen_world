/**
 * Offers (design §2.6): what an actor can do to the things around it, as one query. Jev's console buttons, minds
 * (§5) and the LLM's world line (`does:`, §6.1) all read it.
 *
 * The work is split by what changes. Each verb's needs are compiled once, per figure (or structure, or picture
 * word), against its anchors and props into a static table: for every program of the verb, in the order the
 * library tries them (rig-restricted first, §3.6), whether the thing can play `self` and whether it can play the
 * verb's other role (`target` when the verb has one, else its first other role: `item` in `eat`). A query then
 * looks up which role the offered thing fills:
 *
 *  - when the actor can be `self` (a person and `sit`, `eat`, `open`), the thing fills that other role;
 *  - otherwise the thing fills `self` (the toaster's `insert` and `toast`): the actor only starts the verb, and an
 *    `item` role takes what the actor holds. With nothing held, the offer stands only when the item needs nothing
 *    (anything can be put in a toaster; only food can be fed to a dog);
 *
 * and checks only what changes: free slots (occupancy, §1.8), open or closed, on fire, held by someone else,
 * distance, and the actor's own state (carried off, knocked out, hands full). A failed check keeps the offer with
 * `ok: false` and a `why`; a static need that fails makes no offer at all.
 *
 * Results sort by score (descending), then distance, then id. The player stands in as a person (a biped with
 * hands, holding what they carry), so the world line can say what a person could do with each thing, and the
 * player's action buttons what they can do with what they look at.
 */
import type { Entity, Vec3 } from '../types';
import type { Engine } from './index';
import type { Figure } from '../figure/types';
import type { Structure } from '../structure/types';
import type { Need, Program } from '../program/schema';
import { anchorRest, fitsAnchor, type FigAnchor } from '../figure/anchors';
import { canonicalCompare, partKinds } from '../figure/kinds';
import { getFigure } from '../figure/items';
import { toWorldAxes } from '../figure/pose';
import { principalExtents } from '../props/units';
import { movers, stateKey } from '../structure/joints';
import { rigOf } from '../program/bind';
import { anchorSetOf, canLift, itemExtents } from '../program/rel';
import { figureOfEntity } from './transform';
import { slotsOf } from './occupancy';
import { crownHeight } from './sizing';
import { DEG, rotateY } from './math';
import { PRIMARY_KINDS } from './tasks';

export type OfferClass = 'act' | 'interact' | 'evil';
export type OfferWhy = 'no_slot' | 'too_big' | 'too_heavy' | 'unreachable' | 'busy' | 'state';

export interface Offer {
  /** Stable: `${verb}:${target}:${anchor ?? ''}`. */
  id: string;
  target: string;
  verb: string;
  /** The anchor the verb would use on the target: the seat it would take, the grip it would pull, the slot. */
  anchor?: string;
  /** The slot of that anchor it would take (occupancy, §1.8). */
  slot?: number;
  /** A motion aimed at something (swing, stab, throw); open, use, sit, talk; harming or stealing. */
  class: OfferClass;
  ok: boolean;
  why?: OfferWhy;
  /** Metres from the actor, along the ground. */
  dist: number;
  /** The static value of the verb for this actor and target. */
  utility: number;
  /** Utility in context: distance, the target's state, what the actor holds, recent commands. */
  score: number;
  /** Who plays which role when the offer is taken (role -> entity id, `player` for the player): `call` or
   *  `runProgram` with these. An `item` the actor does not hold yet is left out. */
  roles: Record<string, string>;
}

export interface OfferQuery {
  /** One thing (the radius is ignored). */
  target?: string;
  /** Everything within this many metres of the actor (default 8). */
  radius?: number;
  verbs?: string[];
  classes?: OfferClass[];
  /** A mind's reflex: only offers that are ok, at most 8 unless `limit` says otherwise. */
  reflex?: boolean;
  limit?: number;
}

/** What the stub verbs are worth and what class they are (§2.6). The 1d library fills in the rest. */
export const OFFER_VERBS: Readonly<Record<string, { cls: OfferClass; utility: number }>> = {
  insert: { cls: 'interact', utility: 0.8 },
  toast: { cls: 'interact', utility: 0.7 },
  sit: { cls: 'interact', utility: 0.6 },
  open: { cls: 'interact', utility: 0.6 },
  eat: { cls: 'interact', utility: 0.6 },
  close: { cls: 'interact', utility: 0.4 },
  pick_up: { cls: 'interact', utility: 0.4 },
};

/** Where a radius query looks when it is given none. */
export const DEFAULT_RADIUS = 8;
/** A thing a command touched this recently scores a little lower (minds don't redo what was just done). */
const RECENT_S = 10;
const HOLDING = new Set(['hand', 'chest', 'mouth']);

/* ----- the static table ----- */

/** What a thing has that needs ask for: anchor types (`slot`, and with side `hand:r`), flags, rig, part kinds. */
interface Caps {
  types: Set<string>;
  flags: Set<string>;
  rig: string;
  kinds: Set<string>;
}

function meets(c: Caps, need: Need | undefined): boolean {
  if (!need) return false;
  for (const sel of need.anchors ?? []) if (!c.types.has(sel)) return false;
  for (const f of need.flags ?? []) if (!c.flags.has(f)) return false;
  for (const f of need.not ?? []) if (c.flags.has(f)) return false;
  if (need.rig?.length && !(need.rig as string[]).includes(c.rig)) return false;
  for (const k of need.kinds ?? []) if (!c.kinds.has(k)) return false;
  return true;
}
const needsNothing = (n: Need | undefined) => !n || !(n.anchors?.length || n.flags?.length || n.not?.length || n.rig?.length || n.kinds?.length);

/** A mover an anchor works: a figure part's (`op_<part>`, its mover's `on` by default) or a structure's state key. */
export interface MoverRef {
  part: string;
  /** A structure's state key; absent for figures. */
  key?: string;
  on0: boolean;
}

interface GripInfo {
  a: FigAnchor;
  /** Where it ranks for `pick … primary`: by what it opens, door first (tasks.ts PRIMARY_KINDS). */
  rank: number;
  mover: MoverRef;
  /** Its rest point in the thing's own frame (figure space, or structure-local metres), at scale 1. */
  rest: Vec3;
}

/** A thing's compiled entry: its caps, which roles of each verb's programs it can play, and the anchors the
 *  dynamic checks read. */
interface ThingInfo {
  caps: Caps;
  /** Per offer verb, per program (in the library's order): can it be `self`, can it be the other role. */
  verbs: Map<string, { self: boolean[]; other: boolean[] }>;
  seats: FigAnchor[];
  slots: FigAnchor[];
  grips: GripInfo[];
  sliders: Array<{ a: FigAnchor; mover: MoverRef }>;
  /** The first grip's name (what `pick_up` holds it by). */
  grip?: string;
  /** Crown height and arm reach at scale 1 (what it can reach up to). */
  crown: number;
  reach: number;
  /** Its unit's principal extents at scale 1 (§2.7), when it has one. */
  unit?: Vec3;
}

interface VerbEntry {
  verb: string;
  cls: OfferClass;
  utility: number;
  progs: Program[];
  /** The role the thing fills when the actor is `self`: `target`, else the first other role; null for none, or
   *  when the program has more roles than self and that one. */
  other: Array<string | null>;
  /** Whether the thing can be `self` with the actor only starting it: every other role is `item`. */
  selfable: boolean[];
}

interface Table {
  version: number;
  verbs: VerbEntry[];
  byFig: WeakMap<Figure, ThingInfo>;
  byStruct: WeakMap<Structure, ThingInfo>;
  byPic: Map<string, ThingInfo>;
  player: ThingInfo;
}

const tables = new WeakMap<Engine, Table>();

/** The engine's table, rebuilt when its verb library changes. */
function tableOf(engine: Engine): Table {
  const hit = tables.get(engine);
  if (hit && hit.version === engine.programs.version) return hit;
  const verbs: VerbEntry[] = [];
  for (const [verb, info] of Object.entries(OFFER_VERBS)) {
    const progs = engine.programs.candidates(verb);
    if (!progs.length) continue;
    const other = progs.map((p) => {
      const roles = Object.keys(p.roles).filter((r) => r !== 'self');
      const o = roles.includes('target') ? 'target' : (roles[0] ?? null);
      return o && roles.length === 1 ? o : null;
    });
    const selfable = progs.map((p) => Object.keys(p.roles).every((r) => r === 'self' || r === 'item'));
    verbs.push({ verb, cls: info.cls, utility: info.utility, progs, other, selfable });
  }
  const t: Table = { version: engine.programs.version, verbs, byFig: new WeakMap(), byStruct: new WeakMap(), byPic: new Map(), player: null as unknown as ThingInfo };
  t.player = compile(t, PLAYER_CAPS, [], null, null, 1.7, 0.7);
  tables.set(engine, t);
  return t;
}

/** The player, as offers see them: a person with hands, feet and a mouth, holding nothing. */
const PLAYER_CAPS: Caps = {
  types: new Set(['hand', 'hand:l', 'hand:r', 'foot', 'foot:l', 'foot:r', 'hip', 'chest', 'head', 'face', 'mouth', 'base', 'top']),
  flags: new Set(['alive']),
  rig: 'biped',
  kinds: new Set(['head', 'torso', 'pelvis', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot']),
};

function compile(t: Table, caps: Caps, list: readonly FigAnchor[], e: Entity | null, fig: Figure | null, crown: number, reach: number): ThingInfo {
  const verbs = new Map<string, { self: boolean[]; other: boolean[] }>();
  for (const v of t.verbs) {
    verbs.set(v.verb, {
      self: v.progs.map((p) => meets(caps, p.roles.self)),
      other: v.progs.map((p, i) => (v.other[i] ? meets(caps, p.roles[v.other[i]!]) : false)),
    });
  }
  const grips: GripInfo[] = [];
  const sliders: Array<{ a: FigAnchor; mover: MoverRef }> = [];
  if (e) {
    for (const a of list) {
      if (a.type === 'grip') grips.push({ a, rank: openerRank(e, fig, a), mover: moverOf(e, fig, a), rest: restOf(e, fig, a) });
      else if (a.type === 'slider') sliders.push({ a, mover: moverOf(e, fig, a) });
    }
    // canonical order is the list's; the rank comes first, as `pick … primary` has it (ties: nearest, at query)
    grips.sort((x, y) => x.rank - y.rank);
  }
  return {
    caps,
    verbs,
    seats: list.filter((a) => a.type === 'seat'),
    slots: list.filter((a) => a.type === 'slot'),
    grips,
    sliders,
    grip: list.find((a) => a.type === 'grip')?.name,
    crown,
    reach,
  };
}

/** A thing's entry: by figure, by structure, else by word and kind (a picture). */
function infoOf(engine: Engine, t: Table, e: Entity): ThingInfo {
  if (e.structure) {
    let info = t.byStruct.get(e.structure);
    if (!info) t.byStruct.set(e.structure, (info = compileEntity(engine, t, e, null)));
    return info;
  }
  const fig = figureOfEntity(e);
  if (fig) {
    let info = t.byFig.get(fig);
    if (!info) t.byFig.set(fig, (info = compileEntity(engine, t, e, fig)));
    return info;
  }
  const key = `${e.kind}|${e.word}`;
  let info = t.byPic.get(key);
  if (!info) t.byPic.set(key, (info = compileEntity(engine, t, e, null)));
  return info;
}

function compileEntity(engine: Engine, t: Table, e: Entity, fig: Figure | null): ThingInfo {
  const list = anchorSetOf(e)?.set.list ?? [];
  const types = new Set<string>();
  for (const a of list) {
    types.add(a.type);
    if (a.side) types.add(`${a.type}:${a.side}`);
  }
  const kinds = new Set<string>();
  if (fig) for (const tag of partKinds(fig).values()) kinds.add(tag.kind);
  const props = engine.props(e);
  const caps: Caps = { types, flags: new Set(props?.flags ?? []), rig: rigOf(e), kinds };
  const crown = fig ? crownHeight(fig) : e.structure ? e.structure.bounds.h : e.heightM;
  const reachOf = list.find((a) => a.type === 'hand' && a.m?.reach !== undefined)?.m?.reach;
  const info = compile(t, caps, list, e, fig, crown, reachOf ?? crown * 0.3);
  if (fig && props?.unit) {
    const unit = getFigure(`${fig.key}#${props.unit}`);
    if (unit) info.unit = principalExtents(unit);
  }
  return info;
}

/** The kind of what a grip opens, ranked as `pick … primary` ranks it (tasks.ts PickTask). */
export function openerRank(e: Entity, fig: Figure | null, a: FigAnchor): number {
  let k: string | undefined;
  if (e.structure) k = /^door/.test(a.on) ? 'door' : /^window/.test(a.on) ? 'hatch' : /^gate/.test(a.on) ? 'gate' : undefined;
  else if (fig) {
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    const kinds = partKinds(fig);
    for (let p = byName.get(a.on); p; p = p.parent ? byName.get(p.parent) : undefined) {
      const pk = kinds.get(p.name)?.kind;
      if (pk && PRIMARY_KINDS.includes(pk)) {
        k = pk;
        break;
      }
      if (p.mover) {
        k = pk;
        break;
      }
    }
  }
  const i = k ? PRIMARY_KINDS.indexOf(k) : -1;
  return i < 0 ? PRIMARY_KINDS.length : i;
}

/** The mover an anchor works (§3.2): the first part up its host's tree with a mover, else its host (a derived
 *  mechanism); on a structure, the mover or joint its `on` names. */
export function moverOf(e: Entity, fig: Figure | null, a: FigAnchor): MoverRef {
  if (e.structure) {
    const s = e.structure;
    const j = s.joints?.find((x) => x.id === a.on);
    const m = movers(s).find((x) => x.name === a.on);
    return { part: a.on, key: j ? stateKey(j.follow ?? j.id) : (m?.key ?? stateKey(a.on)), on0: false };
  }
  if (fig) {
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    for (let p = byName.get(a.on); p; p = p.parent ? byName.get(p.parent) : undefined) if (p.mover) return { part: p.name, on0: !!p.mover.on };
  }
  return { part: a.on, on0: false };
}

/** Whether a mover is on (open, down, lit) now. */
export function moverOn(e: Entity, m: MoverRef): boolean {
  if (m.key) return e.state[m.key] === true;
  const v = e.state[`op_${m.part}`];
  return typeof v === 'boolean' ? v : m.on0;
}

function restOf(e: Entity, fig: Figure | null, a: FigAnchor): Vec3 {
  return fig ? anchorRest(fig, a) : [a.u[0], a.u[1], a.u[2]];
}

/* ----- the query ----- */

interface Ctx {
  engine: Engine;
  table: Table;
  actor: Entity | null;
  ainfo: ThingInfo;
  apos: Vec3;
  /** What it can reach up to, metres above its ground: crown and arm reach for hands, crown for a mouth. */
  handTop: number;
  mouthTop: number;
  /** The actor's height (what is too big to pick up). */
  height: number;
  /** What the actor holds (in a hand, at the chest, in the mouth), in id order. */
  held: Entity[];
  /** The actor is carried off or knocked out: it can do nothing. */
  busy: boolean;
  kids: Map<string, Entity[]>;
}

function rootOf(engine: Engine, e: Entity): Entity {
  let r = e;
  for (let i = 0; i < 16 && r.parent; i++) {
    const p = engine.world.get(r.parent);
    if (!p) break;
    r = p;
  }
  return r;
}

/** The holder a thing is held by (attached at a hand, chest or mouth anchor), if any. */
function holderOf(engine: Engine, e: Entity): Entity | null {
  if (!e.parent || !e.anchor?.startsWith('@')) return null;
  const p = engine.world.get(e.parent);
  if (!p) return null;
  const name = e.anchor.slice(1);
  const a = anchorSetOf(p)?.set.list.find((x) => x.name === name);
  return a && HOLDING.has(a.type) ? p : null;
}

/** How many hold an anchor's slots, and whether `who` is one of them (reservations, then attached things). */
function occupants(c: Ctx, id: string, name: string): { n: number; mine: boolean } {
  const r = c.engine.occupancy.reserved(id, name);
  const at = `@${name}`;
  let n = r.length;
  let mine = !!c.actor && r.includes(c.actor.id);
  for (const k of c.kids.get(id) ?? []) {
    if (k.anchor !== at || r.includes(k.id)) continue;
    n++;
    if (c.actor && k.id === c.actor.id) mine = true;
  }
  return { n, mine };
}

/** A free slot of an anchor for the actor: the slot index it would take, or null when they are all taken. */
function freeSlot(c: Ctx, id: string, a: FigAnchor): number | null {
  const slots = slotsOf(a);
  const o = occupants(c, id, a.name);
  if (o.mine) return 0;
  return o.n < slots ? o.n : null;
}

/** Height above the ground under it, of a thing's feet (attached things: where they ride). */
function liftOf(engine: Engine, e: Entity): number {
  const w = engine.world;
  const p = e.parent ? w.worldPos(e) : e.pos;
  return p[1] - w.ground(p[0], p[2]);
}

/** Whether a held thing fits a free slot of the target, whole or one unit of it (§2.7): the slot, or null. */
function fitSlot(c: Ctx, target: Entity, slots: FigAnchor[], item: Entity): FigAnchor | null {
  const free = slots.filter((a) => freeSlot(c, target.id, a) !== null);
  const whole = itemExtents(item);
  for (const a of free) if (fitsAnchor(a, whole, target.scale)) return a;
  const unit = infoOf(c.engine, c.table, item).unit;
  if (unit) {
    const u: Vec3 = [unit[0] * item.scale, unit[1] * item.scale, unit[2] * item.scale];
    for (const a of free) if (fitsAnchor(a, u, target.scale)) return a;
  }
  return null;
}

interface Verdict {
  why?: OfferWhy;
  anchor?: string;
  slot?: number;
  /** Added to the utility for the score: what the actor holds, the thing's state. */
  bonus?: number;
  roles?: Record<string, string>;
}

/** The checks for what changes, verb by verb, with the thing in `role`. */
function check(c: Ctx, v: VerbEntry, role: string, thing: Entity, info: ThingInfo): Verdict {
  const engine = c.engine;
  const handReach = () => liftOf(engine, thing) > c.handTop;
  switch (v.verb) {
    case 'sit': {
      if (c.actor?.parent === thing.id && info.seats.some((a) => c.actor!.anchor === `@${a.name}`)) return { why: 'state' };
      for (const a of info.seats) {
        const s = freeSlot(c, thing.id, a);
        if (s !== null) return { anchor: a.name, slot: s };
      }
      return { why: 'no_slot', ...(info.seats[0] ? { anchor: info.seats[0].name } : {}) };
    }
    case 'open':
    case 'close': {
      const g = primaryGrip(c, thing, info);
      if (!g) return { why: 'state' };
      const open = moverOn(thing, g.mover);
      if (open === (v.verb === 'open')) return { why: 'state', anchor: g.a.name };
      const y = liftOf(engine, thing) + g.rest[1] * thing.scale;
      return y > c.handTop ? { why: 'unreachable', anchor: g.a.name } : { anchor: g.a.name };
    }
    case 'pick_up': {
      const at = { anchor: info.grip ?? 'top' };
      if ((thing.parent && c.actor && thing.parent === c.actor.id) || (!c.actor && thing.id === engine.world.player.held)) return { why: 'state', ...at };
      const holder = holderOf(engine, thing);
      if (holder && holder.id !== c.actor?.id) return { why: 'busy', ...at };
      if (c.held.length) return { why: 'busy', ...at };
      // too big to get the arms round (a chair is not, for a boy), else too heavy for them (§2.1: 0.4 of their mass)
      const ext = itemExtents(thing);
      if (Math.max(ext[0], ext[1], ext[2]) > 0.8 * c.height) return { why: 'too_big', ...at };
      if (c.actor && !canLift(engine, c.actor, thing)) return { why: 'too_heavy', ...at };
      return handReach() ? { why: 'unreachable', ...at } : at;
    }
    case 'eat': {
      if (role === 'self') return { bonus: 0.2 };
      const holder = holderOf(engine, thing);
      if (holder && holder.id !== c.actor?.id) return { why: 'busy' };
      const top = c.ainfo.caps.rig === 'quad' ? c.mouthTop : c.handTop;
      if (liftOf(engine, thing) > top) return { why: 'unreachable' };
      return holder ? { bonus: 0.2 } : {};
    }
    case 'insert': {
      const free = info.slots.filter((a) => freeSlot(c, thing.id, a) !== null);
      if (!free.length) return { why: 'no_slot', ...(info.slots[0] ? { anchor: info.slots[0].name } : {}) };
      const item = c.held[0];
      if (!item) return { anchor: free[0].name, slot: freeSlot(c, thing.id, free[0])!, bonus: -0.2 };
      const a = fitSlot(c, thing, info.slots, item);
      return a ? { anchor: a.name, slot: freeSlot(c, thing.id, a)!, bonus: 0.3 } : { why: 'too_big', anchor: free[0].name };
    }
    case 'toast': {
      const anchor = info.sliders.length ? { anchor: info.sliders[0].a.name } : {};
      // the lever is down: it is toasting now
      if (info.sliders.some((x) => moverOn(thing, x.mover))) return { why: 'busy', ...anchor };
      const full = info.slots.some((a) => occupants(c, thing.id, a.name).n > 0);
      return { ...anchor, bonus: full ? 0.3 : -0.2 };
    }
  }
  return {};
}

/** The grip `pick … primary` would choose: the best rank, ties the nearest to the actor, then canonical order. */
function primaryGrip(c: Ctx, thing: Entity, info: ThingInfo): GripInfo | undefined {
  const g = info.grips;
  if (g.length < 2 || g[1].rank !== g[0].rank) return g[0];
  const tied = g.filter((x) => x.rank === g[0].rank);
  const fig = thing.structure ? null : figureOfEntity(thing);
  const at = (x: GripInfo): Vec3 => {
    const v = fig ? toWorldAxes(thing, fig, x.rest) : rotateY([x.rest[0] * thing.scale, x.rest[1] * thing.scale, x.rest[2] * thing.scale], (thing.yaw ?? 0) * DEG);
    return [thing.pos[0] + v[0], thing.pos[1] + v[1], thing.pos[2] + v[2]];
  };
  const d = (x: GripInfo) => {
    const p = at(x);
    return Math.hypot(p[0] - c.apos[0], p[1] - c.apos[1], p[2] - c.apos[2]);
  };
  return [...tied].sort((x, y) => {
    const k = d(x) - d(y);
    return Math.abs(k) > 1e-3 ? k : canonicalCompare(x.rest, y.rest);
  })[0];
}

/** The offers on one thing. */
function offersOn(c: Ctx, thing: Entity, dist: number, verbs: VerbEntry[], out: Offer[]): void {
  const info = infoOf(c.engine, c.table, thing);
  const recent = c.engine.time - (c.engine.idle.lastScripted.get(thing.id) ?? -1e9) < RECENT_S;
  const burning = thing.state.on_fire === true;
  const actorId = c.actor?.id ?? 'player';
  for (const v of verbs) {
    const A = c.ainfo.verbs.get(v.verb)!;
    const T = info.verbs.get(v.verb)!;
    let role: string | null = null;
    let roles: Record<string, string> = {};
    // the actor plays self and the thing the verb's other role, in the first program whose needs they meet
    for (let i = 0; i < v.progs.length && !role; i++) {
      if (A.self[i] && T.other[i]) {
        role = v.other[i]!;
        roles = { self: actorId, [role]: thing.id };
      }
    }
    // else the thing plays self, the actor only starts it, and an item is what the actor holds
    for (let i = 0; i < v.progs.length && !role; i++) {
      if (!T.self[i] || !v.selfable[i]) continue;
      const need = v.progs[i].roles.item;
      if (!('item' in v.progs[i].roles)) {
        role = 'self';
        roles = { self: thing.id };
        continue;
      }
      const item = c.held[0];
      if (item ? meets(infoOf(c.engine, c.table, item).caps, need) : needsNothing(need)) {
        role = 'self';
        roles = { self: thing.id, ...(item ? { item: item.id } : {}) };
      }
    }
    if (!role) continue;
    const got: Verdict = c.busy ? { why: 'busy' } : burning ? { why: 'state' } : check(c, v, role, thing, info);
    const ok = !got.why;
    let score = (v.utility + (got.bonus ?? 0)) / (1 + dist / 10);
    if (recent) score *= 0.8;
    if (!ok) score *= 0.1;
    out.push({
      id: `${v.verb}:${thing.id}:${got.anchor ?? ''}`,
      target: thing.id,
      verb: v.verb,
      ...(got.anchor !== undefined ? { anchor: got.anchor } : {}),
      ...(got.slot !== undefined ? { slot: got.slot } : {}),
      class: v.cls,
      ok,
      ...(got.why ? { why: got.why } : {}),
      dist: Math.round(dist * 1000) / 1000,
      utility: v.utility,
      score: Math.round(score * 1e6) / 1e6,
      roles: { ...roles, ...got.roles },
    });
  }
}

/**
 * Compile the table entries of things not yet seen, for at most `budgetMs` of wall time (at least one thing a call),
 * so the first query near new things does not pay for them all at once (about 20 ms for a street on a desktop, more
 * on a phone). Read-only: the entries are caches, so calling it never changes the world. Returns how many it did.
 */
export function warmOffers(engine: Engine, budgetMs = 1): number {
  const t = tableOf(engine);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let n = 0;
  for (const e of engine.world.entities.values()) {
    if (e.local) continue;
    const fig = e.structure ? null : figureOfEntity(e);
    const done = e.structure ? t.byStruct.has(e.structure) : fig ? t.byFig.has(fig) : t.byPic.has(`${e.kind}|${e.word}`);
    if (done) continue;
    infoOf(engine, t, e);
    n++;
    if (now() - t0 >= budgetMs) break;
  }
  return n;
}

/**
 * What `actor` (an entity id, or `player`) can do: to one `target`, or to everything within `radius` metres. Sorted
 * by score, then distance, then id; cut to `limit`.
 */
export function queryOffers(engine: Engine, actor: string, o: OfferQuery = {}): Offer[] {
  const w = engine.world;
  const table = tableOf(engine);
  const a = actor === 'player' ? null : (w.get(actor) ?? null);
  if (actor !== 'player' && !a) return [];
  const ainfo = a ? infoOf(engine, table, a) : table.player;
  const apos = a ? rootOf(engine, a).pos : w.player.pos;
  const k = a?.scale ?? 1;
  const kids = new Map<string, Entity[]>();
  for (const e of w.entities.values()) {
    if (!e.parent) continue;
    const list = kids.get(e.parent);
    if (list) list.push(e);
    else kids.set(e.parent, [e]);
  }
  // the player's hands hold what they carry (engine `hold`)
  const carried = a ? undefined : w.player.held ? w.get(w.player.held) : undefined;
  const held = a ? (kids.get(a.id) ?? []).filter((x) => holderOf(engine, x) === a).sort((x, y) => (x.id < y.id ? -1 : 1)) : carried ? [carried] : [];
  const c: Ctx = {
    engine,
    table,
    actor: a,
    ainfo,
    apos,
    handTop: (ainfo.crown + ainfo.reach) * k,
    mouthTop: ainfo.crown * k,
    height: ainfo.crown * k,
    held,
    busy: !!a && (!!holderOf(engine, a) || a.state.knocked_out === true),
    kids,
  };
  const verbs = table.verbs.filter((v) => (!o.verbs || o.verbs.includes(v.verb)) && (!o.classes || o.classes.includes(v.cls)));
  const out: Offer[] = [];
  const consider = (e: Entity, d: number) => {
    if (e.local || e.hidden || e.id === actor) return;
    offersOn(c, e, d, verbs, out);
  };
  const distTo = (e: Entity) => {
    const p = rootOf(engine, e).pos;
    return Math.hypot(p[0] - apos[0], p[2] - apos[2]);
  };
  if (o.target !== undefined) {
    const e = w.get(o.target);
    if (e) consider(e, distTo(e));
  } else {
    const r = o.radius ?? DEFAULT_RADIUS;
    for (const e of w.entities.values()) {
      const d = distTo(e);
      if (d <= r) consider(e, d);
    }
  }
  const list = o.reflex ? out.filter((x) => x.ok) : out;
  list.sort((x, y) => y.score - x.score || x.dist - y.dist || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const limit = o.limit ?? (o.reflex ? 8 : Infinity);
  return list.length > limit ? list.slice(0, limit) : list;
}
