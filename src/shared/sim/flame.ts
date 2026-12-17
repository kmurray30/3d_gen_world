/**
 * Flame sources (universal rule 13): a thing that makes a flame is one whose props emit heat at least FLAME_MIN_C
 * hot from somewhere other than a slot (a candle, a lantern, a torch, a lighter, a campfire, a fireplace). It is lit
 * while its emitter's `when` holds: always (no `when`), its state (`on_fire`, a candle or a lantern), or its flame's
 * light mover being on (a lighter, a torch). The kernel heats from its flames (kernel.ts flamePoints); the player's
 * "Light X" button and the `ignite` verb hold it to things.
 */
import type { Entity } from '../types';
import type { Emit, Props } from '../props/schema';
import { figureOfEntity } from '../engine/transform';
import { anchorsOf } from '../figure/anchors';
import { moverOf, moverOn } from '../engine/offers';
import { FLAME_C, FLAME_MIN_C } from './materials';
import { contained } from './reactions';

/** A thing's flame emitter, if it makes a flame. */
export function flameEmit(p: Pick<Props, 'emits'> | null): Emit | undefined {
  return p?.emits?.find((x) => x.event === 'heat' && (x.temp ?? FLAME_C) >= FLAME_MIN_C && x.at !== '@slot');
}

/** Whether a thing makes a flame at all. */
export const isFlameSource = (p: Pick<Props, 'emits'> | null): boolean => !!flameEmit(p);

/** Whether a flame source is lit now. */
export function flameLit(e: Entity, p: Pick<Props, 'emits'> | null): boolean {
  const em = flameEmit(p);
  if (!em) return false;
  if (!em.when) return true;
  if (!em.when.startsWith('@')) return e.state[em.when] === true;
  const fig = e.structure ? null : figureOfEntity(e);
  if (!fig) return false;
  const type = em.when.slice(1);
  return anchorsOf(fig).list.some((a) => a.type === type && moverOn(e, moverOf(e, fig, a)));
}

/** Whether a thing is ablaze: on fire and not a flame burning in its holder (a lit candle, a lantern), or showing a
 *  fire effect of its own (a command's). A lit candle is a flame, not a fire: it is picked up and carried, nobody
 *  runs from it and nobody puts it out with a bucket. */
export function ablaze(e: Entity, p: Props | null): boolean {
  if (contained(e, p)) return false;
  return e.state.on_fire === true || e.effects.includes('fire');
}

/** Whether a thing draws a flame of its own (a light anchor of kind flame: a candle's wick flame, a lantern's), which
 *  shows while it is lit: such a flame needs no fire effect over it. */
export function drawsFlame(e: Entity): boolean {
  const fig = e.structure ? null : figureOfEntity(e);
  return !!fig && anchorsOf(fig).list.some((x) => x.type === 'light' && x.kind === 'flame');
}
