/**
 * Liquids (owner: "add a watering can so I can put stuff out; have it actually need to be filled and be able to
 * be emptied"; universal rule 14). A liquid container (a bucket, a cup, a bottle, a watering can, a kettle, a bowl:
 * any holdable container with a rim that does not burn) carries an amount of water, `state.fill`, 0..1 of it full.
 * It fills at a water source (a well, a fountain, a pond, a sink, a puddle: see `isWaterSource`), carries it, and
 * pours it out (the library's `fill`, `pour` and `extinguish`, verbs-liquid.ts), and from empty it cannot pour.
 *
 * With no `fill` state a container is as it is drawn: one drawn with liquid in it (a part of kind `liquid`: the
 * bucket's water) is full, one drawn dry is empty. Its liquid parts show only while it holds some (`showFill`, run
 * by the engine's rules on every change of `fill`), so the level is seen in every view.
 */
import type { Entity } from '../types';
import type { Engine } from '../engine/index';
import type { Props } from '../props/schema';
import { figureOfEntity } from '../engine/transform';
import { partKinds } from '../figure/kinds';
import { anchorSetOf } from '../program/rel';

/** The state key of how full a container is (0..1). */
export const FILL = 'fill';
/** How much of a full container one pour uses: a pour empties it. */
export const POUR_SHARE = 1;

/** Words of things that are water sources whatever their props say (structures and scenery). */
const WATER_WORDS = new Set([
  'well', 'fountain', 'pond', 'lake', 'sea', 'ocean', 'river', 'stream', 'sink', 'tap', 'faucet', 'hose', 'bathtub', 'bath', 'pool',
  'swimming pool', 'water tower', 'rain barrel', 'water pump', 'pump', 'spring', 'puddle', 'waterfall', 'trough', 'water trough',
  'birdbath', 'kitchen sink', 'garden hose', 'water fountain', 'drinking fountain', 'hot tub', 'jacuzzi', 'shower',
]);

const props = (engine: Engine, e: Entity): Props | null => engine.props(e) as Props | null;

/** Whether a thing is somewhere water is got from: a well, a fountain, a pond, a sink, a hose, a puddle (a thing
 *  that gives water off, is water, or is one of WATER_WORDS), never a thing one carries (a water bottle). */
export function isWaterSource(engine: Engine, e: Entity): boolean {
  if (e.hidden || e.local) return false;
  const p = props(engine, e);
  const word = (e.structure ? e.label || e.word : e.word).toLowerCase();
  if (WATER_WORDS.has(word) || WATER_WORDS.has(e.word.toLowerCase())) return true;
  if (!p || p.flags.includes('holdable') || p.flags.includes('alive')) return false;
  return !!p.emits?.some((x) => x.event === 'wet') || p.flags.includes('liquid') || p.mat === 'liquid';
}

/** Whether a thing carries liquid: a holdable container with a rim (its mouth) that does not burn and is not alive
 *  (a bucket, a cup, a bottle, a watering can; not a paper bag, a cereal box or a backpack). */
export function isLiquidContainer(engine: Engine, e: Entity): boolean {
  const p = props(engine, e);
  if (!p || e.structure) return false;
  const f = p.flags;
  if (!f.includes('container') || !f.includes('holdable') || f.includes('alive') || f.includes('flammable')) return false;
  if (p.mat === 'paper' || p.mat === 'cloth' || p.mat === 'food') return false;
  return !!anchorSetOf(e)?.set.list.some((a) => a.type === 'mouth');
}

/** The liquid parts drawn in a thing (a bucket's water). */
export function liquidParts(e: Entity): string[] {
  const fig = e.structure ? null : figureOfEntity(e);
  if (!fig) return [];
  const out: string[] = [];
  for (const [name, k] of partKinds(fig)) if (k.kind === 'liquid') out.push(name);
  return out.sort();
}

/** How full a container is, 0..1: its `fill` state, else as drawn (full when drawn with liquid in it). */
export function fillOf(e: Entity): number {
  const v = e.state[FILL];
  if (typeof v === 'number') return Math.max(0, Math.min(1, v));
  return liquidParts(e).length ? 1 : 0;
}

/** Whether a container has water to pour. */
export const hasWater = (e: Entity): boolean => fillOf(e) > 0;

/** Show a container's level: its liquid parts drawn while it holds some, shrunk away when it is empty. */
export function showFill(e: Entity): void {
  const parts = liquidParts(e);
  if (!parts.length) return;
  const full = fillOf(e) > 0;
  for (const name of parts) {
    const pose = e.pose?.[name];
    if (full) {
      if (pose && pose.s !== undefined) {
        const { s: _s, ...rest } = pose;
        if (Object.keys(rest).length) e.pose![name] = rest;
        else delete e.pose![name];
      }
    } else (e.pose ??= {})[name] = { ...(pose ?? {}), s: 0.001 };
  }
}

/** The nearest water source to a thing within `within` metres (by its ground distance to the source's edge), or
 *  undefined. Deterministic: ties go to the lower id. */
export function nearestWater(engine: Engine, from: Entity | { pos: [number, number, number] }, within: number): Entity | undefined {
  const w = engine.world;
  const p = 'id' in from ? w.worldPos(from as Entity) : from.pos;
  let best: Entity | undefined;
  let bd = within;
  for (const e of w.entities.values()) {
    if (('id' in from && e.id === (from as Entity).id) || !isWaterSource(engine, e)) continue;
    const q = w.worldPos(e);
    const r = e.structure ? Math.min(e.structure.bounds.w, e.structure.bounds.d) * 0.5 * e.scale : 0;
    const d = Math.max(0, Math.hypot(q[0] - p[0], q[2] - p[2]) - r);
    if (d < bd || (d === bd && best && e.id < best.id)) {
      bd = d;
      best = e;
    }
  }
  return best;
}
