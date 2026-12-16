/**
 * The player's body (design §2.6): the player is no entity, so when a command makes them do something ("I pick up
 * the cheese", "I sit on the chair") the engine gives them one for as long as it runs. It is a code-drawn person
 * (the avatar's word when it has a figure, else a man) at the player's size, standing where they stand and facing
 * where they look, with what they carry in its right hand; the command's steps run on it as on anyone. While it is
 * there the player is drawn as it and goes where it goes; when its commands end and it sits on nothing, the player
 * gets their place back where it stands, carrying what its hands hold, and it is gone.
 *
 * This file says which of a step's references to the player the body takes over, makes the body, and finds where
 * its eyes and hands are for the camera. Engine (index.ts) embodies, drives and hands back.
 */
import type { Entity, Vec3 } from '../types';
import type { Step2 } from '../program/schema';
import { ACTS_ON_THING, roleOf, walkStep, withRole } from '../program/streamed';
import { resolveFigureWord } from '../props/units';
import { getFigure } from '../figure/items';
import { framesOf, restFacing, toWorldAxes } from '../figure/pose';
import { apply } from '../figure/math';
import { figureOfEntity } from './transform';
import { massClassFor } from './sizing';

/** The body's id: one at a time, and never a word a command or the LLM would give a thing. */
export const PLAYER_BODY = 'player_body';
/** The person a body is when the avatar has no figure (and the server's stand-in for the player). */
export const BODY_WORD = 'man';

/** What the player's body is drawn as and how tall it stands. */
export interface BodySpec {
  word: string;
  heightM: number;
}

/** The body for an avatar: its word when that is a code-drawn person, else a man, at its height. */
export function bodySpecFor(word: string | undefined, heightM: number | undefined): BodySpec {
  const fig = word ? getFigure(word) : null;
  const w = fig && fig.rig === 'biped' ? word! : BODY_WORD;
  const h = heightM && heightM > 0.3 ? heightM : (getFigure(w)?.heightM ?? 1.75);
  return { word: w, heightM: Math.min(3, h) };
}

/**
 * Which of a step's references to the player the body takes over. A step makes the player an actor (`acts`) when
 * it names them as what a body op works on (`move`, `anim`, `reach`, `use`, `operate`...), as what is attached to
 * them, by one of their anchors (`player@hand:r`), or as a call's role that needs a body (`self`, or one the verb's
 * programs give needs). With a body there (or when the step acts), those references and every other one but a
 * place's `of`, a `face` and a `say`'s id name the body instead. `needsBody(verb, role)` says whether a verb's
 * role needs a body.
 */
export function bodyRefs(step: Step2, embodied: boolean, needsBody: (verb: string, role: string) => boolean): { step: Step2; acts: boolean } {
  let acts = false;
  let mapped = false;
  const scan = (map: boolean) =>
    walkStep(step, {
      ref: (ref, site) => {
        if (roleOf(ref) !== 'player' || site.names.has('player')) return ref;
        const acting = (site.cls === 'occupant' && ACTS_ON_THING.has(site.op)) || (site.op === 'attach' && site.field === 'to') || ref !== 'player';
        if (acting) acts = true;
        // a place near the player, the way they face and what they say stay theirs (they are where the body is)
        const keep = site.op === 'say' || site.field === 'face' || (site.field === 'of' && site.cls === 'entity') || site.cls === 'value';
        if (!map || keep) return ref;
        mapped = true;
        return withRole(ref, PLAYER_BODY);
      },
      done: (s) => {
        if (s.op !== 'call') return s;
        const roles = { ...s.roles };
        let changed = false;
        for (const [role, v] of Object.entries(roles)) {
          if (roleOf(v) !== 'player') continue;
          if (role === 'self' || needsBody(s.verb, role)) acts = true;
          if (map) {
            roles[role] = withRole(v, PLAYER_BODY);
            changed = mapped = true;
          }
        }
        return changed ? { ...s, roles } : s;
      },
    });
  scan(false);
  if (!acts && !embodied) return { step, acts: false };
  const out = scan(true);
  return { step: mapped ? out : step, acts };
}

/** The body as an entity: the spec's person at the player's feet, facing the way the player looks (`yaw`, radians,
 *  0 looking toward -z). */
export function bodyEntity(spec: BodySpec, pos: Vec3, yaw: number, time: number): Entity {
  const res = resolveFigureWord(spec.word) ?? resolveFigureWord(BODY_WORD)!;
  const fig = getFigure(res.word)!;
  const scale = Math.round((spec.heightM / res.heightM) * 1e4) / 1e4;
  const e: Entity = {
    id: PLAYER_BODY,
    word: res.word,
    label: 'you',
    sprite: { ...res.sprite },
    pos: [pos[0], pos[1], pos[2]],
    flip: false,
    scale,
    heightM: res.heightM,
    tilt: 0,
    state: {},
    effects: [],
    kind: 'human',
    solid: false,
    massClass: massClassFor('human', res.heightM * scale),
    huge: false,
    createdAt: time,
    yaw: 0,
  };
  e.yaw = bodyYawFor(yaw, fig.view);
  return e;
}

const DEG = Math.PI / 180;

/** The entity yaw (degrees) that faces where a player with this yaw looks. */
export function bodyYawFor(playerYaw: number, view: 'front' | 'side' = 'front'): number {
  // the player looks along (-sin, -cos); a figure turned `a` faces (sin a, cos a): a is the yaw plus a half turn
  let a = playerYaw / DEG + 180;
  if (view === 'side') a += 90;
  a = ((((a + 180) % 360) + 360) % 360) - 180;
  return Math.round(a * 1e4) / 1e4;
}

/** The player yaw (radians) looking the way the body faces. */
export function playerYawOf(e: Entity): number {
  const fig = figureOfEntity(e);
  const a = (fig ? restFacing(e, fig) : (e.yaw ?? 0)) * DEG + Math.PI;
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** Where the body's eyes are in the world (a little in front of the middle of its head, so the head never shows),
 *  as it is posed now: it bends with a stoop and sits down with it. `at` is where the body's feet point is drawn. */
export function bodyEye(e: Entity, at: Vec3): Vec3 {
  const fig = figureOfEntity(e);
  if (!fig) return [at[0], at[1] + e.heightM * e.scale * 0.92, at[2]];
  const f = framesOf(e, fig).get('head');
  const head = fig.parts.find((p) => p.name === 'head');
  const local: Vec3 = f ? apply(f.R, [0, 0, (head?.size[2] ?? 0.2) * 0.45]) : [0, fig.heightM * 0.92, 0];
  const p: Vec3 = f ? [f.T[0] + local[0], f.T[1] + local[1], f.T[2] + local[2]] : local;
  const w = toWorldAxes(e, fig, p);
  return [at[0] + w[0], at[1] + w[1], at[2] + w[2]];
}

/** Where a part of the body (`handR`) is in the world as it is posed now, or null when it has none. */
export function bodyPart(e: Entity, at: Vec3, part: string): Vec3 | null {
  const fig = figureOfEntity(e);
  const f = fig ? framesOf(e, fig).get(part) : undefined;
  if (!fig || !f) return null;
  const w = toWorldAxes(e, fig, f.T);
  return [at[0] + w[0], at[1] + w[1], at[2] + w[2]];
}
