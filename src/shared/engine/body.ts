/**
 * The player's body (design §2.6): the player is no entity, so when a command makes them do something ("I pick up
 * the cheese", "I sit on the chair") the engine gives them one for as long as it runs. It is a code-drawn person
 * (the avatar's word when it has a figure, else a man) at the player's size, standing where they stand and facing
 * where they look, with what they carry in its right hand; the command's steps run on it as on anyone. While it is
 * there the player is drawn as it and goes where it goes; when its commands end and it sits on nothing, the player
 * gets their place back where it stands, carrying what its hands hold, and it is gone.
 *
 * The body stays where the player stands (it is "rooted"): the player does things from there, within REACH_M, and
 * its arms gesture at what they do (a reach that cannot get there points at it), with no walking over and no
 * camera taking them anywhere. It only goes somewhere for what takes the player there: onto a seat or a mount
 * (it is put there at once), off it again, and a command's own walk to something out of reach ("I walk to the
 * barn"); `TRAVEL_VERBS` are the verbs whose walks it does.
 *
 * This file says which of a step's references to the player the body takes over, makes the body, and finds where
 * its eyes and hands are for the camera. Engine (index.ts) embodies, drives and hands back.
 */
import type { Entity, Vec3 } from '../types';
import type { Program, Step2 } from '../program/schema';
import { ACTS_ON_THING, roleOf, walkStep, withRole } from '../program/streamed';
import { resolveFigureWord } from '../props/units';
import { getFigure } from '../figure/items';
import { bindPoseHost, framesOf, poseHostOf, restFacing, toWorldAxes, type PoseState } from '../figure/pose';
import { clipDuration, clipForGesture } from '../figure/anim';
import { apply } from '../figure/math';
import { figureOfEntity } from './transform';
import { massClassFor } from './sizing';

/** The body's id: one at a time, and never a word a command or the LLM would give a thing. */
export const PLAYER_BODY = 'player_body';
/** The person a body is when the avatar has no figure (and the server's stand-in for the player). */
export const BODY_WORD = 'man';

/** How far (metres) the player does things from where they stand: the action buttons offer what is within it,
 *  and a command's walk up to something within it is not walked (they do it from there). */
export const REACH_M = 4;

/** The verbs that are about going somewhere: the body walks theirs (the rest do it from where it stands). */
export const TRAVEL_VERBS: ReadonlySet<string> = new Set(['walk', 'run', 'carry', 'fetch', 'dismount', 'stand_up', 'float_up', 'push', 'follow', 'chase', 'go']);

/** The steps of the player's arm gesturing at a thing they do something to from where they stand: the right hand
 *  goes out toward it (pointing, when it is out of reach) and comes back. */
export function gestureSteps(id: string): Step2[] {
  return [
    { op: 'reach', id: 'player', limb: 'handR', to: id, dur: 0.3, hold: 0.2 },
    { op: 'reach', id: 'player', limb: 'handR', back: true, dur: 0.3 },
  ];
}

/** Whether a word is a code-drawn person (who could be the player). */
export const isPersonWord = (word: string): boolean => getFigure(word)?.rig === 'biped';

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

/** First person in the player's body: how far ahead of the eye its arms are drawn (metres). */
export const ARMS_AHEAD = 0.3;
/**
 * The body as it acts out a gesture now (a point, a wave, a shout): the engine only keeps a gesture's time, and each
 * figure drawn in the world plays its clip itself (scene.ts `gesture`), so the body's pose has none of it. This is
 * a copy posed in the clip at that time (a reach it holds still over it), for what draws the body's arms on their
 * own (first person) and the checks that they are seen; the body itself when it gestures at nothing.
 */
export function gestureBody(e: Entity): Entity {
  const host = poseHostOf(e);
  const tr = host?.transient.get(e.id) as (PoseState & { gesture?: { name: string; t: number } }) | undefined;
  const g = tr?.gesture;
  const fig = g ? figureOfEntity(e) : null;
  const name = g && fig ? clipForGesture(fig, g.name) : null;
  if (!host || !g || !fig || !name) return e;
  const len = clipDuration(fig, name);
  const clip = { name, t0: 0, rate: 1, phase: len > 0 ? (g.t % len) / len : 0 };
  const copy = { ...e };
  bindPoseHost(copy, { get: (id) => host.get(id), transient: { get: (id) => (id === e.id ? { ...tr, clip } : host.transient.get(id)) }, figureOf: (x) => host.figureOf(x) });
  return copy;
}

/** First person: how far a hand must move from where it hangs (metres) to count as doing something. */
const HAND_MOVED = 0.15;
/** First person: a hand that does something is kept at least this far ahead of the eye (metres), and within these
 *  shares of the way from the middle of the view to its edges: down, up and to the side. */
const HAND_AHEAD = 0.6;
const HAND_LOW = 0.6;
const HAND_HIGH = 0.5;
const HAND_SIDE = 0.1;

/** The eye and lens a first-person view looks through (yaw and pitch in radians, fov vertical in degrees). */
export interface ViewLens {
  pos: Vec3;
  yaw: number;
  pitch: number;
  fov: number;
  aspect: number;
}

/**
 * The body's hands that do something now (a reach, a gesture, a clip that moves an arm): those that are a hand's
 * width or more from where they hang with the body standing as it is made. `at` is where its feet point is drawn.
 */
export function busyHands(e: Entity, at: Vec3): Vec3[] {
  // a copy nobody bound poses from itself: no clip, no reach, no seat
  const rest = { ...e };
  const out: Vec3[] = [];
  for (const s of ['R', 'L']) {
    const hand = bodyPart(e, at, `hand${s}`);
    const still = bodyPart(rest, at, `hand${s}`);
    if (hand && still && Math.hypot(hand[0] - still[0], hand[1] - still[1], hand[2] - still[2]) >= HAND_MOVED) out.push(hand);
  }
  return out;
}

/**
 * First person: how far to move the body's arms as drawn (metres, in the world) so that a hand that does something
 * is in the view, away from its edges (a phone held upright is narrow, its buttons down its right side): the player
 * sees their own act, not only what it does to the other, even when the hand goes to a hip or a knee below the
 * view, or waves beside the head. The arms move together, as the view's own arms do in any game; a hand that hangs
 * is left where it hangs.
 */
export function handsIntoView(hands: readonly Vec3[], lens: ViewLens): Vec3 {
  const fwd: Vec3 = [-Math.sin(lens.yaw), 0, -Math.cos(lens.yaw)];
  const right: Vec3 = [Math.cos(lens.yaw), 0, -Math.sin(lens.yaw)];
  const half = (lens.fov * Math.PI) / 360;
  const side = Math.tan(half) * lens.aspect * HAND_SIDE;
  // the hand furthest out of place sets the move: the first one that is furthest ahead (the reaching one)
  let best: Vec3 | null = null;
  for (const h of hands) {
    const ahead = (h[0] - lens.pos[0]) * fwd[0] + (h[2] - lens.pos[2]) * fwd[2];
    if (!best || ahead > (best[0] - lens.pos[0]) * fwd[0] + (best[2] - lens.pos[2]) * fwd[2]) best = h;
  }
  if (!best) return [0, 0, 0];
  const ahead0 = (best[0] - lens.pos[0]) * fwd[0] + (best[2] - lens.pos[2]) * fwd[2];
  const push = Math.max(0, HAND_AHEAD - ahead0);
  const ahead = ahead0 + push;
  // the view's pitch counts: looking down at a hip, the hand is already in it
  const lo = lens.pos[1] + Math.tan(lens.pitch - half * HAND_LOW) * ahead;
  const hi = lens.pos[1] + Math.tan(lens.pitch + half * HAND_HIGH) * ahead;
  const lift = best[1] < lo ? lo - best[1] : best[1] > hi ? hi - best[1] : 0;
  const x = (best[0] - lens.pos[0]) * right[0] + (best[2] - lens.pos[2]) * right[2];
  const room = side * ahead;
  const across = x > room ? room - x : x < -room ? -room - x : 0;
  return [fwd[0] * push + right[0] * across, lift, fwd[2] * push + right[2] * across];
}

/**
 * First person: where the body's arms are drawn (its feet point, `at` being where the body is drawn): hung from the
 * eye as seen from where the body's eyes are (a body shorter or taller than the eye still has its hands where the
 * view expects them), `ahead` metres forward as any game's are, and moved so a hand that does something is in the
 * view (handsIntoView). On foot that is the eye as it stands, not where the body bends to: a reach that leans it
 * toward a hip would lift its arms by all the eye drops and swing the hand up above what it reaches for (seated and
 * riding, the view is from the body's real eye). `busy` says whether the body is doing something now (a clip, a
 * reach), so only then are its hands looked at.
 */
export function firstPersonAt(e: Entity, at: Vec3, lens: ViewLens, ahead: number, busy: boolean): Vec3 {
  const eye = bodyEye(e.parent ? e : { ...e }, at);
  const out: Vec3 = [
    at[0] + lens.pos[0] - eye[0] - Math.sin(lens.yaw) * ahead,
    at[1] + lens.pos[1] - eye[1],
    at[2] + lens.pos[2] - eye[2] - Math.cos(lens.yaw) * ahead,
  ];
  if (!busy) return out;
  const by = handsIntoView(busyHands(e, out), lens);
  return [out[0] + by[0], out[1] + by[1], out[2] + by[2]];
}

/**
 * Where a hand drawn so is on the screen (normalised device coords, -1..1 across and up), or null when it is behind
 * the eye: for checks that a first-person act is seen.
 */
export function onScreen(p: Vec3, lens: ViewLens): [number, number] | null {
  const d: Vec3 = [p[0] - lens.pos[0], p[1] - lens.pos[1], p[2] - lens.pos[2]];
  const fwd: Vec3 = [-Math.sin(lens.yaw), 0, -Math.cos(lens.yaw)];
  const right: Vec3 = [Math.cos(lens.yaw), 0, -Math.sin(lens.yaw)];
  const flat = d[0] * fwd[0] + d[2] * fwd[2];
  // pitched: forward and up turned about the right axis
  const c = Math.cos(lens.pitch), s = Math.sin(lens.pitch);
  const depth = flat * c + d[1] * s;
  const up = d[1] * c - flat * s;
  if (depth <= 0.01) return null;
  const t = Math.tan((lens.fov * Math.PI) / 360);
  return [(d[0] * right[0] + d[2] * right[2]) / depth / (t * lens.aspect), up / depth / t];
}

/** A box in the world: its low and high corners. */
export type Box3 = [Vec3, Vec3];

/**
 * How high an eye may be over the point (x, z) under a thing whose parts are `boxes` (partBoxes): the underside of
 * the lowest part that hangs over the point (within `r`) and is higher than `above` (the top bunk over the bottom
 * one, a canopy, a car's roof). Infinity when nothing does.
 */
export function headroom(boxes: readonly Box3[], x: number, z: number, above: number, r = 0.12): number {
  let low = Infinity;
  for (const [lo, hi] of boxes) {
    if (lo[1] <= above || lo[1] >= low) continue;
    if (x < lo[0] - r || x > hi[0] + r || z < lo[2] - r || z > hi[2] + r) continue;
    low = lo[1];
  }
  return low;
}

/** Whether the point `p` is in one of these boxes (within `r`). */
export function inBoxes(boxes: readonly Box3[], p: Vec3, r = 0.08): boolean {
  return boxes.some(([lo, hi]) => p[0] > lo[0] - r && p[0] < hi[0] + r && p[1] > lo[1] - r && p[1] < hi[1] + r && p[2] > lo[2] - r && p[2] < hi[2] + r);
}

/** The box round all of these. */
export function boxRound(boxes: readonly Box3[]): Box3 {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], b[0][k]);
      hi[k] = Math.max(hi[k], b[1][k]);
    }
  return [lo, hi];
}

/** The world box round each part's solid of a code-drawn thing, as it is posed now and drawn at `at`. */
export function partBoxes(thing: Entity, at: Vec3): Box3[] {
  const fig = figureOfEntity(thing);
  if (!fig) return [];
  const frames = framesOf(thing, fig);
  const out: Box3[] = [];
  for (const p of fig.parts) {
    const f = frames.get(p.name);
    if (!f || p.scale === 0) continue;
    const c = p.off ?? [0, 0, 0];
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 8; i++) {
      const loc: Vec3 = [c[0] + (i & 1 ? 0.5 : -0.5) * p.size[0], c[1] + (i & 2 ? 0.5 : -0.5) * p.size[1], c[2] + (i & 4 ? 0.5 : -0.5) * p.size[2]];
      const q = apply(f.R, loc);
      const w = toWorldAxes(thing, fig, [f.T[0] + q[0], f.T[1] + q[1], f.T[2] + q[2]]);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], at[k] + w[k]);
        hi[k] = Math.max(hi[k], at[k] + w[k]);
      }
    }
    out.push([lo, hi]);
  }
  return out;
}

/**
 * A thing's act that has someone get on it (the bunk bed's boy climbing to the top bunk, the chair's man sitting
 * down), as the player does it when they click the thing: they do it themselves, in their body, rather than a
 * stranger turning up who looks just like them. The act starts by making the person (`isPerson` says a word is
 * one), who then goes onto the thing (an attach to it, or made on it). The player is put on it from where they
 * stand (no walk over: a person made on it hops on), and every step of the person's is theirs; the person's going away is dropped (they stay up
 * there until they walk off, as when they sit). Returns the steps of the player's command, with the thing named
 * by its id `self`; null when the act is no such (or names anything but the thing).
 */
export function castPlayer(prog: Program, self: string, isPerson: (word: string) => boolean): Step2[] | null {
  const [first, ...rest] = prog.steps;
  if (!first || first.op !== 'spawn' || !isPerson(first.word) || Object.keys(prog.roles).some((r) => r !== 'self')) return null;
  const who = first.ref;
  const onSelf = (ref: string | undefined) => !!ref && roleOf(ref) === 'self';
  const at = first.at as { rel?: string; of?: string };
  const on = at.rel === 'on' && onSelf(at.of);
  const gets = (s: Step2): boolean => (s.op === 'attach' && roleOf(s.id) === who && onSelf(s.to)) || (s.op === 'par' && s.do.some(gets));
  if (!on && !rest.some(gets)) return null;
  const keep = (s: Step2): Step2 | null => {
    if (s.op === 'remove' && roleOf(s.id) === who) return null;
    if (s.op !== 'par') return s;
    const inner = s.do.map(keep).filter((x): x is Step2 => !!x);
    return inner.length ? { ...s, do: inner } : null;
  };
  const go: Step2[] = on ? [{ op: 'move', id: 'player', to: { ...first.at, of: self } as typeof first.at, style: 'hop' }] : [];
  const steps = rest.map(keep).filter((x): x is Step2 => !!x);
  const named = (ref: string) => (roleOf(ref) === who ? withRole(ref, 'player') : roleOf(ref) === 'self' ? withRole(ref, self) : ref);
  return [...go, ...steps.map((s) => walkStep(s, { ref: named }))];
}
