import type { Entity, Kind, MassClass, SpriteRef } from '../types';
import type { Structure } from '../structure/types';
import type { Figure } from '../figure/types';
import { figureFor } from '../figure/items';
import { add, apply, shapePoints, solve } from '../figure/math';

export const HEIGHT_MIN_M = 0.1;
/** Code-drawn things are their real size (a jet, a tower); sprite words are clamped lower by the manifest. */
export const HEIGHT_MAX_M = 120;
export const HUGE_FROM_M = 12;

export const DEFAULT_HEIGHT_M: Record<Kind, number> = { object: 0.5, human: 1.7, humanoid: 1.7, animal: 0.6, other: 1.0 };
export const DEFAULT_ASPECT: Record<Kind, number> = { object: 1.0, human: 0.5, humanoid: 0.55, animal: 1.2, other: 1.0 };

export function clampHeight(kind: Kind, heightM: number | null | undefined): number {
  if (!heightM || heightM <= 0 || !Number.isFinite(heightM)) return DEFAULT_HEIGHT_M[kind] ?? 1;
  return Math.min(HEIGHT_MAX_M, Math.max(HEIGHT_MIN_M, heightM));
}

export function defaultSprite(kind: Kind): SpriteRef {
  const aspect = DEFAULT_ASPECT[kind] ?? 1;
  return aspect <= 1 ? { file: null, w: Math.round(512 * aspect), h: 512 } : { file: null, w: 512, h: Math.round(512 / aspect) };
}

/** Rendered height in metres. */
export function renderHeight(e: Pick<Entity, 'heightM' | 'scale'>): number {
  return e.heightM * e.scale;
}

/** What the engine sizes a thing by: its word's code-drawn figure, whatever look draws it (the look is the
 *  renderer's business, design §7.6); none for structures and words without one. */
type Sized = Pick<Entity, 'heightM' | 'scale' | 'sprite'> & { word?: string; structure?: Structure };
function figureOf(e: Sized): Figure | null {
  return e.structure || !e.word ? null : figureFor(e.word);
}

const crowns = new WeakMap<Figure, number>();
/**
 * A figure's height for measuring by (design §3.1): its crown, the top of its head at rest, when it has a head,
 * so a farmer's pitchfork, an angel's wings or a stag's antlers do not make them taller; else the top of its box.
 * A head is the kit's (its role), or a creature's part named so; a prop's "head" (a mallet's) is not one.
 */
export function crownHeight(fig: Figure): number {
  const hit = crowns.get(fig);
  if (hit !== undefined) return hit;
  const head = fig.parts.find((p) => p.role === 'head') ?? (fig.rig !== 'prop' ? fig.parts.find((p) => p.name === 'head') : undefined);
  let h = fig.heightM;
  if (head && head.scale !== 0) {
    const f = solve(fig).get(head.name)!;
    const top = Math.max(...shapePoints(head).map((q) => add(f.T, apply(f.R, q))[1]));
    if (top > 0 && top <= fig.heightM) h = top;
  }
  crowns.set(fig, h);
  return h;
}

/** A thing's height h in metres, as whole-body moves scale with it (a hop is 0.4 h): its figure's crown (or box)
 *  height times its scale, else its height as drawn. */
export function bodyHeight(e: Sized): number {
  const fig = figureOf(e);
  return fig ? crownHeight(fig) * e.scale : renderHeight(e);
}

/** A picture's drawn width in metres, from the sprite's aspect ratio (the sprites look, puppets, cards). */
export function spriteWidth(e: Pick<Entity, 'heightM' | 'scale' | 'sprite'>): number {
  const aspect = e.sprite.h > 0 ? e.sprite.w / e.sprite.h : 1;
  return renderHeight(e) * aspect;
}

/** Width in metres across the thing: its figure's box, else its picture's. */
export function renderWidth(e: Sized): number {
  const fig = figureOf(e);
  return fig ? 2 * fig.halfW * e.scale : spriteWidth(e);
}

/**
 * Footprint circle radius on the ground. A code-drawn thing's is the circle of its box's area (a lamp post's is
 * its base, not its height; a bus's is long); a picture's comes from its width, since sprites are wider than what
 * stands on the ground; structures use their bounds.
 */
export function footprintRadius(e: Sized): number {
  if (e.structure) {
    // fences and yards are hollow: things may be placed inside them
    if (e.structure.gen === 'fence' || e.structure.gen === 'yard') return 0.4;
    return (Math.hypot(e.structure.bounds.w, e.structure.bounds.d) / 2) * e.scale;
  }
  const fig = figureOf(e);
  if (fig) return Math.max(0.05 * e.scale, 2 * Math.sqrt((fig.halfW * fig.halfD) / Math.PI) * e.scale);
  return Math.min(4, Math.max(0.1, spriteWidth(e) * 0.35));
}

export function massClassFor(kind: Kind, heightM: number): MassClass {
  if (kind === 'animal') return 'animal';
  if (kind === 'human' || kind === 'humanoid') return 'person';
  if (heightM < 0.5) return 'light';
  if (heightM < 0.9) return 'medium';
  return 'heavy';
}

/** Objects the player cannot walk through. Structures collide part by part instead (see structure/collide). */
export function blocksPlayer(e: Entity): boolean {
  return !e.structure && e.solid && !e.parent && !e.hidden && e.massClass === 'heavy' && renderHeight(e) >= 0.9;
}
