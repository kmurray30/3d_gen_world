/**
 * The request's world on the server (design §4.8): a headless engine made from the world line the client sent (and
 * the things a command spawns before a step), so the ladder can dry-bind a `call` against it before streaming it.
 * It holds what binding reads: each thing's word (its figure and anchors), kind, scale, state and, for a building,
 * its structure. Positions are the world line's, rounded; attachments are not rebuilt. A person stands in for the
 * player where they stand (the body a command that makes them do something gives them, engine/body.ts), so a call
 * whose actor is the player binds here as it will there: `bodyRoles` names it for them.
 */
import { getFigure } from '../../shared/figure/items';
import { labEngine, labThing } from '../../shared/engine/lab';
import type { Engine } from '../../shared/engine/index';
import type { CompactWorld } from '../../shared/schema';
import type { Structure } from '../../shared/structure/types';
import type { Entity, Kind, Vec3 } from '../../shared/types';
import { BODY_WORD, PLAYER_BODY } from '../../shared/engine/body';

/** What the server knows about one thing in a request. */
export interface Fact {
  id: string;
  word: string;
  kind: Kind;
  pos?: Vec3;
  state?: Entity['state'];
  /** Height, width and depth in metres, at its scale (the world line's size). */
  size?: [number, number, number];
  /** The world line's height, for a picture. */
  h?: number;
  structure?: Structure;
}

/** The facts of a request's world line. */
export function factsOf(ctx: CompactWorld): Fact[] {
  return ctx.entities.filter((e) => e.id !== PLAYER_BODY).map((e) => ({ id: e.id, word: e.word, kind: e.kind, pos: e.pos, ...(e.state ? { state: e.state } : {}), ...(e.size ? { size: e.size } : {}), h: e.h }));
}

/** One thing as an entity: a code-drawn figure at the scale its size says, a building, or a picture. */
export function entityOf(f: Fact, near: Vec3 = [0, 0, 0]): Entity {
  const pos: Vec3 = f.pos ? [f.pos[0], 0, f.pos[2]] : [near[0] + 1, 0, near[2] - 2];
  const state = { ...(f.state ?? {}) };
  if (f.structure) {
    return { id: f.id, word: f.word, label: f.word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.structure.bounds.h, tilt: 0, state, effects: [], kind: 'object', solid: true, massClass: 'heavy', huge: true, createdAt: 0, yaw: 0, structure: f.structure };
  }
  const fig = getFigure(f.word);
  if (fig) {
    const k = f.size && fig.heightM > 0 ? Math.min(20, Math.max(0.05, f.size[0] / fig.heightM)) : 1;
    return labThing(f.id, f.word, pos, { scale: Math.abs(k - 1) < 0.05 ? 1 : Number(k.toFixed(3)), state, kind: f.kind });
  }
  return { id: f.id, word: f.word, label: f.word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.h ?? f.size?.[0] ?? 1, tilt: 0, state, effects: [], kind: f.kind, solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0 };
}

/** A headless engine holding the request's things (its verb library only: cached programs are bound one by one). */
export function requestEngine(facts: readonly Fact[], player: Vec3 = [0, 0, 0]): Engine {
  return labEngine(
    [...facts.map((f) => entityOf(f, player)), labThing(PLAYER_BODY, BODY_WORD, [player[0], 0, player[2]], { label: 'you' })],
    { player: [player[0], 1.6, player[2]] },
  );
}

/** A call's roles with the player's body playing the player's (`player`, `player.hint`), for binding on a request
 *  engine; the step itself keeps `player`, which the client's engine gives its own body. */
export function bodyRoles(roles: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [r, v] of Object.entries(roles)) out[r] = v === 'player' || v.startsWith('player.') ? PLAYER_BODY + v.slice(6) : v;
  return out;
}
