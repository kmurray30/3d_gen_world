/**
 * The world line (design §6.1): what the command LLM is told about each thing near the player, beyond its id, word
 * and place. The client's `compactWorld` fills these fields and the server's prompt prints them:
 *
 *   size 0.21x0.36x0.18m | anchors: slot(slot, free), slot2(slot, free), sliderL(slider, 0, lever), base, top
 *   | is: conductive, electric | does: insert, toast, pick_up
 *
 *  - `size`: height, width and depth in metres (the figure's box or the structure's bounds, at its scale);
 *  - `anchors`: up to 16, `name(type[, free|n/m][, 0..1][, part])`: places first (seats, slots, insides...) with
 *    how many of their slots are taken (`free`, else taken/slots), then mechanisms (a door's hinge before a
 *    window's) with their mover's state (0 shut, off or up; 1 open, on or down) and the moving part's name, then
 *    `base` and `top`. The type is left out when the name is the type and there is no state to show. Grips on
 *    movers (`operate` on the mover's anchor works the same part) and body points (the prompt lists them per body
 *    plan) are left out;
 *  - `flags`: up to 8 of its props' flags, leaving out those the size and anchors already say (holdable from the
 *    size, sittable from a seat, openable from a hinge or slider, rideable, container);
 *  - `does`: up to three verbs a person could do with it now (offers that are ok, best first, §2.6).
 */
import type { Entity } from '../types';
import type { Engine } from './index';
import type { FigAnchor } from '../figure/anchors';
import { anchorSetOf } from '../program/rel';
import { figureOfEntity } from './transform';
import { renderHeight, renderWidth } from './sizing';
import { slotsOf } from './occupancy';
import { OFFER_VERBS, moverOf, moverOn, openerRank, queryOffers } from './offers';

/** Anchors that hold things, whose slots the line counts. */
const PLACES = new Set(['seat', 'stand', 'slot', 'inside', 'pocket', 'hook']);
/** Anchors of things that move, which show their state and their part. */
const MECHANISMS = new Set(['hinge', 'slider', 'spinner', 'light']);
/** Body points: the prompt lists them per body plan, so the line leaves them out. */
const BODY = new Set(['hand', 'foot', 'hip', 'chest', 'head', 'face']);
/** Flags the size and the anchors already say (§2.2 derives them from the shape). */
const SHAPE_FLAGS = new Set(['holdable', 'sittable', 'openable', 'rideable', 'container']);

export const MAX_LINE_ANCHORS = 16;
export const MAX_ANCHOR_CHARS = 40;
export const MAX_LINE_FLAGS = 8;
export const MAX_LINE_VERBS = 3;

/** Two significant digits, as the line prints sizes. */
export function sig2(v: number): number {
  return v > 0 ? Number(v.toPrecision(2)) : 0;
}

/** Height, width and depth in metres at its scale: a figure's box, a structure's bounds, a picture's size. */
export function sizeOf(e: Entity): [number, number, number] {
  const k = e.scale;
  if (e.structure) return [sig2(e.structure.bounds.h * k), sig2(e.structure.bounds.w * k), sig2(e.structure.bounds.d * k)];
  const fig = figureOfEntity(e);
  if (fig) return [sig2(fig.heightM * k), sig2(2 * fig.halfW * k), sig2(2 * fig.halfD * k)];
  const w = renderWidth(e);
  return [sig2(renderHeight(e)), sig2(w), sig2(Math.min(w, 0.05))];
}

/** Whether a grip belongs to a mover (its part or one above it moves, or it is a derived mechanism's). */
function gripOnMover(e: Entity, list: readonly FigAnchor[], a: FigAnchor): boolean {
  if (e.structure) return a.on !== '';
  const fig = figureOfEntity(e);
  if (!fig) return false;
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  for (let p = byName.get(a.on); p; p = p.parent ? byName.get(p.parent) : undefined) {
    if (p.mover) return true;
    if (list.some((x) => (x.type === 'hinge' || x.type === 'slider') && x.on === p!.name)) return true;
  }
  return false;
}

/** The anchors as the line prints them (at most 16, each at most 40 characters). */
export function anchorLine(engine: Engine, e: Entity): string[] {
  const got = anchorSetOf(e);
  if (!got) return [];
  const fig = got.fig;
  const creature = !!fig && fig.rig !== 'prop';
  const list = got.set.list;
  const shown = list.filter((a) => !BODY.has(a.type) && !(a.type === 'mouth' && creature) && !(a.type === 'grip' && gripOnMover(e, list, a)));
  const group = (a: FigAnchor) => (a.name === 'base' || a.name === 'top' ? 2 : PLACES.has(a.type) || a.type === 'top' || a.type === 'mouth' ? 0 : 1);
  const rank = (a: FigAnchor) => (group(a) === 1 ? openerRank(e, fig, a) : 0);
  // canonical order within each group (the list's), a door's hinge before a window's, base before top
  const order = shown
    .map((a, i) => ({ a, i }))
    .sort((x, y) => group(x.a) - group(y.a) || rank(x.a) - rank(y.a) || (group(x.a) === 2 ? (x.a.name === 'base' ? -1 : 1) : x.i - y.i))
    .map((x) => x.a);
  const tail = order.filter((a) => group(a) === 2);
  const head = order.filter((a) => group(a) !== 2).slice(0, MAX_LINE_ANCHORS - tail.length);
  return [...head, ...tail].map((a) => anchorText(engine, e, a).slice(0, MAX_ANCHOR_CHARS));
}

function anchorText(engine: Engine, e: Entity, a: FigAnchor): string {
  const bits: string[] = [];
  if (PLACES.has(a.type)) {
    const slots = slotsOf(a);
    const n = engine.occupancy.taken(e.id, a.name).length;
    bits.push(n ? `${n}/${slots}` : 'free');
  }
  if (MECHANISMS.has(a.type)) {
    const m = moverOf(e, e.structure ? null : figureOfEntity(e), a);
    bits.push(moverOn(e, m) ? '1' : '0');
    if (m.part) bits.push(m.part);
  }
  return bits.length || a.name !== a.type ? `${a.name}(${[a.type, ...bits].join(', ')})` : a.name;
}

/** The flags the line prints: the props' own, but those the size and anchors already say. */
export function flagLine(engine: Engine, e: Entity): string[] {
  return (engine.props(e)?.flags ?? []).filter((f) => !SHAPE_FLAGS.has(f)).slice(0, MAX_LINE_FLAGS);
}

/** Up to three verbs a person could do with the thing now: the player's ok offers, best first. */
export function doesLine(engine: Engine, e: Entity): string[] {
  const out: string[] = [];
  for (const o of queryOffers(engine, 'player', { target: e.id })) {
    if (!o.ok || out.includes(o.verb) || OFFER_VERBS[o.verb]?.generic) continue;
    out.push(o.verb);
    if (out.length >= MAX_LINE_VERBS) break;
  }
  return out;
}

/** The world line's fields for a thing, the empty ones left out. */
export function entityLine(engine: Engine, e: Entity): { size: [number, number, number]; anchors?: string[]; flags?: string[]; does?: string[] } {
  const anchors = anchorLine(engine, e);
  const flags = flagLine(engine, e);
  const does = doesLine(engine, e);
  return { size: sizeOf(e), ...(anchors.length ? { anchors } : {}), ...(flags.length ? { flags } : {}), ...(does.length ? { does } : {}) };
}
