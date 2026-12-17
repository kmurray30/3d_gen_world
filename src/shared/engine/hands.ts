/**
 * The two-hand model (design "As built (chains, preconditions and agendas)"). A body with hands holds at most one
 * thing in each (`@handR`, `@handL`) and one thing in both arms at the chest (`@chest`): a thing wider than the chest
 * is carried that way and takes both hands. The right hand is the working hand: picking up, swinging, throwing and
 * drinking use it, so "a hand free" means the right hand is empty (a small thing it held went to the left hand, or
 * was put down) and nothing is carried at the chest. A thing that takes both hands needs both empty.
 *
 * Hold state is the world's attachments (`parent` and `anchor`), so it is saved, replayed and digested with them;
 * nothing here keeps state of its own.
 */
import type { Entity } from '../types';
import type { Engine } from './index';
import { anchorSetOf, extentsOf } from '../program/rel';
import { moverOf, moverOn, openerRank } from './offers';

/** What a body holds: by its right hand, its left, in both arms at its chest, and in its mouth. */
export interface Hands {
  r?: string;
  l?: string;
  both?: string;
  mouth?: string;
  /** Its hand anchors' names (absent when it has no such hand). */
  rName?: string;
  lName?: string;
}

/** What `id` holds, from the world's attachments (the first by id where two share a hand). */
export function handsOf(engine: Engine, id: string): Hands {
  const w = engine.world;
  const e = w.get(id);
  const out: Hands = {};
  if (!e) return out;
  const list = anchorSetOf(e)?.set.list ?? [];
  const type = new Map(list.map((a) => [a.name, a] as const));
  out.rName = list.find((a) => a.type === 'hand' && a.side === 'r')?.name;
  out.lName = list.find((a) => a.type === 'hand' && a.side === 'l')?.name;
  const kids = w
    .children(id)
    .filter((c) => !c.hidden && c.anchor?.startsWith('@'))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const c of kids) {
    const a = type.get(c.anchor!.slice(1));
    if (!a) continue;
    if (a.type === 'hand' && a.side === 'r') out.r ??= c.id;
    else if (a.type === 'hand' && a.side === 'l') out.l ??= c.id;
    else if (a.type === 'chest') out.both ??= c.id;
    else if (a.type === 'mouth') out.mouth ??= c.id;
  }
  return out;
}

/** Whether a thing takes both hands for `by`: wider than their chest (carried in both arms, §10 example 12). */
export function twoHanded(engine: Engine, by: Entity, item: Entity): boolean {
  const chest = anchorSetOf(by)?.set.list.find((a) => a.type === 'chest');
  if (!chest) return false;
  const c = extentsOf(engine, { k: 'anchor', id: by.id, a: chest });
  const w = extentsOf(engine, { k: 'ent', id: item.id });
  return !!c && !!w && w.w > c.w;
}

/** Whether `by` has a hand free for `item` (any thing, when `item` is not given): the working (right) hand empty and
 *  nothing at the chest, and for a thing that takes both hands the left hand empty too. What they hold already
 *  counts as free for itself. A body with no hands has none. */
export function handFree(engine: Engine, by: string, item?: string): boolean {
  const h = handsOf(engine, by);
  if (!h.rName) return false;
  const busy = (x: string | undefined) => x !== undefined && x !== item;
  if (busy(h.both) || busy(h.r)) return false;
  const e = engine.world.get(by);
  const it = item ? engine.world.get(item) : undefined;
  if (e && it && twoHanded(engine, e, it) && busy(h.l)) return false;
  return true;
}

/* ----- the rest of a body's state the planner reads (engine/plan.ts) ----- */

/** What a thing sits or stands on that it rides (a horse, a scooter, a car's seat), else undefined. */
export function mountedOn(engine: Engine, id: string): Entity | undefined {
  const e = engine.world.get(id);
  const p = e?.parent ? engine.world.get(e.parent) : undefined;
  return p && engine.props(p)?.flags?.includes('rideable') ? p : undefined;
}

/** Anchor types a body is in rather than standing on its feet. */
const NOT_ON_FEET = new Set(['seat', 'inside', 'slot', 'hand', 'chest', 'mouth', 'pocket']);

/** Whether a body is on its own feet: not knocked out, not riding, not sitting or held. */
export function standing(engine: Engine, id: string): boolean {
  const e = engine.world.get(id);
  if (!e || e.state.knocked_out === true || e.state.dead === true) return false;
  if (!e.parent) return true;
  if (mountedOn(engine, id)) return false;
  const p = engine.world.get(e.parent);
  const a = p && e.anchor?.startsWith('@') ? anchorSetOf(p)?.set.list.find((x) => x.name === e.anchor!.slice(1)) : undefined;
  return !a || !NOT_ON_FEET.has(a.type);
}

/** Whether an openable thing is open: its primary door or lid (by `pick … primary`'s ranking) is on. A thing with
 *  nothing to open is open. */
export function isOpen(engine: Engine, id: string): boolean {
  const e = engine.world.get(id);
  if (!e) return false;
  const got = anchorSetOf(e);
  if (!got || !engine.props(e)?.flags?.includes('openable')) return true;
  const grips = got.set.list.filter((a) => a.type === 'grip').map((a) => ({ a, rank: openerRank(e, got.fig, a), m: moverOf(e, got.fig, a) }));
  const movable = grips.filter((g) => g.m.key || got.fig?.parts.some((p) => p.name === g.m.part && p.mover));
  if (!movable.length) return true;
  movable.sort((x, y) => x.rank - y.rank || (x.a.name < y.a.name ? -1 : 1));
  return moverOn(e, movable[0].m);
}

/** What a thing is shut in: the openable thing it is inside (attached at an `inside` anchor) while that is closed. */
export function shutIn(engine: Engine, id: string): Entity | undefined {
  const e = engine.world.get(id);
  const p = e?.parent ? engine.world.get(e.parent) : undefined;
  if (!e || !p || !e.anchor?.startsWith('@')) return undefined;
  const a = anchorSetOf(p)?.set.list.find((x) => x.name === e.anchor!.slice(1));
  if (!a || a.type !== 'inside') return undefined;
  return isOpen(engine, p.id) ? undefined : p;
}
