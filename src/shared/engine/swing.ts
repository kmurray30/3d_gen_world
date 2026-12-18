/**
 * Swinging what is held (universal rule 20; design "As built (a free swing, and its arc is physical)"). Anything in a
 * hand can be swung, at once, where its holder faces, with nothing targeted: the arm sweeps a fan from the shoulder
 * (right to left, then left to right, an overhead chop when looking down) and the held thing runs on along the
 * swing's line (figure/hold.ts: a blade points along it, a thing held by its middle leads the fist along it), so the
 * arm's arc is the thing's.
 *
 * The arc is physical. Each logic step the held thing's business segment (its grip to its tip, as thick as the
 * thing: `toolSegment`) is swept from where it was to where it is, in sub-steps no longer than its thickness, and
 * tested against what stands within reach: a code-drawn thing's parts as posed, a building's solid parts, a
 * picture's box. Nearest the grip first, each thing once a swing, never the holder nor what they hold or wear.
 * What happens (`meet`) comes from what the two are (flags, material, mass, the speed of the point that met it),
 * never from the caller:
 *
 *  | the held thing            | meets                              | then                                              |
 *  |---------------------------|------------------------------------|---------------------------------------------------|
 *  | anything                  | a hat on a head                    | the hat is knocked off                            |
 *  | an edge (a flat blade)    | a limb, a head, a tail             | it comes off (a vital part: dead, death.ts)       |
 *  | an edge                   | a plant, paper, cloth, rope, food  | a piece comes off, else it is cut (`cut`)         |
 *  | soft, or too light to hurt| someone alive                      | they flinch, annoyed                              |
 *  | hard, by mass and speed   | someone alive                      | ow; staggered; knocked out                        |
 *  | hard, hard enough         | a breakable thing that cannot fly  | it breaks (shatters, `becomes.break`, `broken`):  |
 *  |                           | off (heavy, fixed, hit from above) | a light one hit from the side is knocked away     |
 *  | anything, hard enough     | a light loose thing                | knocked away along the swing: an arc and a tumble |
 *  | anything                  | a heavy or fixed thing, a building | the swing stops and rebounds: CLANG (sparks: metal|
 *  |                           |                                    | on metal or stone) or thud; a brittle thing held  |
 *  |                           |                                    | breaks                                            |
 *
 * A lit thing swung carries its flame through the arc and the kernel's heat does what it does (rule 13: a brief pass
 * lights nothing); a full open container swung spills (a puddle in front, and it is empty).
 *
 * Everyone hit reacts through the reaction table (program/mischief.ts), so they remember it (mind/memory.ts: "the
 * player hit me with the sword") and a repeat escalates; people near someone hurt react too; a death is death.ts's.
 *
 * The player's swing is a logged input (`Engine.swing`, the log's `swing`): the engine gives them their body, plays
 * the arm as steps of theirs and runs the sweep beside it, so a replay does the same at the same tick. A scripted
 * `strike` (program/verbs-things.ts) runs the same sweep on its own swing, on its target only and without cutting a
 * part off someone (which part a scripted blow takes is its caller's to say, with `detach`).
 */
import type { Entity, Vec3 } from '../types';
import type { Step2 } from '../program/schema';
import type { ResolvedStep } from '../schema';
import type { Engine } from './index';
import type { Channel, Script, Task } from './scheduler';
import type { Figure } from '../figure/types';
import type { Props } from '../props/schema';
import { PLAYER_BODY } from './body';
import { figureOfEntity, parentAnchor } from './transform';
import { footprintRadius, renderHeight } from './sizing';
import { FallTask } from './tasks';
import { isDown } from './death';
import { handsOf } from './hands';
import { anchorWorld, applyBodyTerms, framesOf, toWorldAxes } from '../figure/pose';
import { limbReach, limbsOf, twoBone, upperJoint, v3unit, type BodyPose } from '../figure/limbs';
import { apply } from '../figure/math';
import { boxCentre, boxSize, kindOf, restGeometry } from '../figure/kinds';
import { heldPlacement, holdSpec } from '../figure/hold';
import { itemExtents, massOf } from '../program/rel';
import { bystanders, reactionSteps } from '../program/mischief';
import { fillOf, isLiquidContainer } from '../sim/liquids';
import { partSpan, structureLocal } from '../structure/collide';

const DEG = Math.PI / 180;

/** A swing's beats, seconds: the wind-up, the sweep across, a held beat at its end, and the arm coming back. */
export const SWING_S = { wind: 0.12, sweep: 0.2, hold: 0.05, back: 0.25 } as const;
/** How soon after a swing the next may start (seconds): once its sweep is done, so presses chain into each other. */
export const SWING_COOLDOWN_S = SWING_S.wind + SWING_S.sweep + SWING_S.hold;
/** Presses this close together (seconds) are one chain: the swings alternate; later, it starts over. */
export const SWING_CHAIN_S = 1.2;
/** How far out along the arm's reach the hand goes. */
const ARM_SHARE = 0.88;
/** A slash's fan, degrees about the shoulder from straight ahead (+ toward the holder's left): from, to. */
const FAN: readonly [number, number] = [-80, 62];
/** How far ahead (metres, for a 1.75 m body) the swing is aimed when nothing says where. */
const AIM_M = 1.2;
/** Looking down past this (radians), or aiming at something this low (a share of the body's height): a chop. */
const CHOP_PITCH = -0.7;
const CHOP_LOW = 0.3;
/** How far a chop bends the body forward at its end, degrees. */
const CHOP_LEAN = 38;
/** The fastest a point of the held thing counts as going (m/s), and the slowest that is a blow at all. */
const SPEED_MAX = 14;
const SPEED_MIN = 2.5;
/** How far a swing's candidates are gathered from (metres, plus their own size). */
const GATHER_M = 4.5;

export type SwingKind = 'slash_left' | 'slash_right' | 'chop';

/** One swing of an arm: where the hand goes about the shoulder, degrees (`az` from straight ahead, + toward the
 *  holder's left; `el` up from level), from the wind-up to the end of the sweep. */
export interface SwingPlan {
  kind: SwingKind;
  from: [number, number];
  to: [number, number];
  /** When the sweep can meet things, seconds from the start, and when the whole swing is over. */
  hitFrom: number;
  hitTo: number;
  total: number;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const smooth = (x: number) => x * x * (3 - 2 * x);

/** The body's pose with no reach held (its seat and part poses), for the arm to be solved from. */
function basePose(e: Entity, fig: Figure): BodyPose {
  const p = { j: {} as Record<string, Vec3>, t: {} as Record<string, Vec3>, root: [0, 0, 0] as Vec3, rootRot: [0, 0, 0] as Vec3 };
  applyBodyTerms(p, e, fig, 0, 0);
  return p;
}

/**
 * Swing number `n` of a chain by `body`: a fan from the shoulder at the height aimed at. `aim` is a point looked at
 * (within reach, the swing passes through its height); else the height comes from how far up or down they look
 * (`pitch`, radians, + up): level is neck height. Looking steeply down, or aiming at something low, it is a chop
 * from overhead. Null for a body with no right arm.
 */
export function planSwing(body: Entity, n: number, pitch: number, aim?: Vec3 | null): SwingPlan | null {
  const fig = figureOfEntity(body);
  const limb = fig ? limbsOf(fig).arms.R : null;
  if (!fig || !limb) return null;
  const k = body.scale;
  const tall = fig.heightM * k;
  const shoulderY = upperJoint(fig, limb, basePose(body, fig))[1] * k;
  let D = (AIM_M * tall) / 1.75;
  let y = 0.85 * tall + D * Math.tan(clamp(pitch, -1.2, 0.9));
  let chop = pitch < CHOP_PITCH;
  if (aim) {
    const d = Math.hypot(aim[0] - body.pos[0], aim[2] - body.pos[2]);
    if (d >= 0.3 && d <= 2.6) {
      D = d;
      y = aim[1] - body.pos[1];
      chop = y < CHOP_LOW * tall;
    }
  }
  const el = r4(clamp(Math.atan2(y - shoulderY, D) / DEG, -60, 50));
  const kind: SwingKind = chop ? 'chop' : n % 2 === 0 ? 'slash_left' : 'slash_right';
  const [a, b] = FAN;
  const from: [number, number] = kind === 'chop' ? [-5, 85] : [kind === 'slash_left' ? a : b, el + 8];
  const to: [number, number] = kind === 'chop' ? [-5, clamp(el - 8, -70, -32)] : [kind === 'slash_left' ? b : a, el - 4];
  return { kind, from, to, hitFrom: SWING_S.wind - 0.04, hitTo: SWING_S.wind + SWING_S.sweep + 0.04, total: SWING_S.wind + SWING_S.sweep + SWING_S.hold + SWING_S.back };
}

/** The joint turns that put `body`'s right wrist `u` (0..1) of the way along a swing's fan, and the way the swing
 *  points there from the shoulder (the figure's own frame), or null. */
function armAt(body: Entity, plan: SwingPlan, u: number): { pose: BodyPose; dir: Vec3 } | null {
  const fig = figureOfEntity(body);
  const limb = fig ? limbsOf(fig).arms.R : null;
  if (!fig || !limb) return null;
  const base = basePose(body, fig);
  // a chop bends the body into it, so a short thing gets down to what is chopped at
  const torso = plan.kind === 'chop' ? fig.parts.find((p) => kindOf(fig, p.name) === 'torso' && p.parent) : undefined;
  if (torso) base.j[torso.name] = [(base.j[torso.name]?.[0] ?? 0) + CHOP_LEAN * u, base.j[torso.name]?.[1] ?? 0, base.j[torso.name]?.[2] ?? 0];
  const az = (plan.from[0] + (plan.to[0] - plan.from[0]) * u) * DEG;
  const el = (plan.from[1] + (plan.to[1] - plan.from[1]) * u) * DEG;
  const S = upperJoint(fig, limb, base);
  const R = ARM_SHARE * limbReach(fig, limb, base);
  // the figure's own frame: +x its left, +y up, +z its front
  const dir: Vec3 = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const T: Vec3 = [S[0] + dir[0] * R, S[1] + dir[1] * R, S[2] + dir[2] * R];
  // the wrist on the line (the hand's own turn left as it is), the elbow down and a little back
  const sol = twoBone(fig, { ...limb, tip: [0, 0, 0] }, base, T, v3unit([limb.side * 0.3, -1, -0.25]));
  return { pose: { j: torso ? { ...sol.j, [torso.name]: base.j[torso.name] } : sol.j }, dir };
}

/* ----- what the held thing is ----- */

const SOFT_MATS = new Set(['cloth', 'foam', 'paper', 'leather', 'rubber', 'flesh', 'food', 'liquid', 'plant', 'wax']);
const BRITTLE = new Set(['glass', 'ceramic']);
/** What an edge cuts: plants, paper, cloth and rope, food, wax. */
const CUT_MATS = new Set(['plant', 'paper', 'cloth', 'food', 'wax', 'foam']);
const SPARK_MATS = new Set(['metal', 'stone']);
const LIVING = new Set(['human', 'humanoid', 'animal']);
/** The parts an edge takes off someone: a hit on a smaller part of one (an ear, the hair, a paw's claw) takes it. */
const LIMBS = new Set(['head', 'neck', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'tail', 'wing', 'fin', 'torso', 'horn', 'tentacle', 'antenna']);
/** What anything knocks off a head. */
const KNOCKED_OFF = new Set(['hat', 'eyewear']);

const propsOf = (engine: Engine, e: Entity): Props | null => engine.props(e) as Props | null;
const flag = (p: Props | null, f: string) => !!p?.flags.includes(f as never);

/** Whether a thing is soft to be hit with: flagged so, or made of something that gives. */
export function isSoft(engine: Engine, e: Entity): boolean {
  const p = propsOf(engine, e);
  return flag(p, 'soft') || SOFT_MATS.has(p?.mat ?? '');
}

const edges = new WeakMap<Figure, boolean>();
/**
 * Whether a thing has an edge that cuts: it is sharp, at least 30 cm long, and one of its blade parts is flat (its
 * thickness under a third of its width, and longer than it is wide): a sword, an axe, a knife; never a hammer (its
 * head is a block) or a nail.
 */
export function isEdged(engine: Engine, e: Entity): boolean {
  const fig = figureOfEntity(e);
  if (!fig || !flag(propsOf(engine, e), 'sharp') || Math.max(...itemExtents(e)) < 0.3) return false;
  let got = edges.get(fig);
  if (got === undefined) {
    const g = restGeometry(fig);
    got = fig.parts.some((p) => {
      const b = g.world.get(p.name);
      if (!b || kindOf(fig, p.name) !== 'blade') return false;
      const s = [...boxSize(b)].sort((x, y) => x - y);
      return s[0] <= 0.34 * s[1] && s[2] >= 1.2 * s[1];
    });
    edges.set(fig, got);
  }
  return got;
}

/**
 * The held thing's business segment in the world, as it is held now: from its grip to its tip (figure/hold.ts) for
 * a thing held by a handle and pointed, else from the hand to its far side; `r` is half its thickness.
 */
export function toolSegment(engine: Engine, holder: Entity, tool: Entity): { a: Vec3; b: Vec3; r: number } | null {
  const w = engine.world;
  const hfig = figureOfEntity(holder);
  const hit = hfig && tool.anchor?.startsWith('@') ? parentAnchor(holder, tool.anchor.slice(1)) : null;
  if (!hfig || !hit) return null;
  const hp = w.worldPos(holder);
  const hand = add(hp, anchorWorld(holder, hfig, hit.a).at);
  const ext = [...itemExtents(tool)].sort((x, y) => x - y);
  let r = clamp(ext[1] / 2, 0.03, 0.15);
  const tfig = figureOfEntity(tool);
  const k = tool.scale;
  const spec = tfig ? holdSpec(tfig) : null;
  if (tfig && spec?.end && spec.style !== 'up') {
    const held = heldPlacement(holder, hfig, hit.a, tool, tfig);
    if (held) {
      const a = add(hp, held.at);
      const d = apply(held.R, sub(spec.end, held.grip));
      if (isEdged(engine, tool)) r = Math.min(r, 0.045);
      return { a, b: [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k], r };
    }
  }
  const feet = w.worldPos(tool);
  const mid: Vec3 = tfig ? add(feet, toWorldAxes(tool, tfig, boxCentre(restGeometry(tfig).all))) : [feet[0], feet[1] + renderHeight(tool) / 2, feet[2]];
  const out = sub(mid, hand);
  const l = len(out);
  const dir: Vec3 = l > 1e-4 ? [out[0] / l, out[1] / l, out[2] / l] : [0, 1, 0];
  const far = l + ext[2] / 2;
  return { a: hand, b: [hand[0] + dir[0] * far, hand[1] + dir[1] * far, hand[2] + dir[2] * far], r };
}

/* ----- what it can meet ----- */

type Box = { name: string; lo: Vec3; hi: Vec3 };

/** The world box round each part of a code-drawn thing as posed (pieces taken off left out), by part name. */
function partBoxesOf(e: Entity, fig: Figure, at: Vec3): Box[] {
  const frames = framesOf(e, fig);
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const gone = (name: string): boolean => {
    for (let p = byName.get(name); p; p = p.parent ? byName.get(p.parent) : undefined) if (e.state[`off_${p.name}`] === true) return true;
    return false;
  };
  const out: Box[] = [];
  for (const p of fig.parts) {
    const f = frames.get(p.name);
    if (!f || p.scale === 0 || gone(p.name)) continue;
    const c = p.off ?? [0, 0, 0];
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 8; i++) {
      const q = apply(f.R, [c[0] + (i & 1 ? 0.5 : -0.5) * p.size[0], c[1] + (i & 2 ? 0.5 : -0.5) * p.size[1], c[2] + (i & 4 ? 0.5 : -0.5) * p.size[2]]);
      const v = toWorldAxes(e, fig, [f.T[0] + q[0], f.T[1] + q[1], f.T[2] + q[2]]);
      for (let j = 0; j < 3; j++) {
        lo[j] = Math.min(lo[j], at[j] + v[j]);
        hi[j] = Math.max(hi[j], at[j] + v[j]);
      }
    }
    out.push({ name: p.name, lo, hi });
  }
  return out;
}

interface Cand {
  e: Entity;
  /** Its middle and the radius of a ball round it, as gathered. */
  r: number;
}

/** Whether a thing sits inside another (a slot, the room inside, a pocket): out of a swing's way. */
function tuckedIn(engine: Engine, e: Entity): boolean {
  if (!e.parent || !e.anchor?.startsWith('@')) return false;
  const p = engine.world.get(e.parent);
  const a = p ? parentAnchor(p, e.anchor.slice(1))?.a : undefined;
  return !!a && (a.type === 'slot' || a.type === 'inside' || a.type === 'pocket');
}

/** What a swing by `holder` could meet: shared things in sight within GATHER_M, not the holder, what they hold or
 *  wear, the player's body, what is inside something, nor a pool of liquid; in id order. */
function gather(engine: Engine, holder: Entity, only?: string): Cand[] {
  const w = engine.world;
  const at = w.worldPos(holder);
  const mine = new Set([holder.id, PLAYER_BODY, ...engine.descendants(holder.id)]);
  const out: Cand[] = [];
  for (const e of w.entities.values()) {
    if (only !== undefined ? e.id !== only : mine.has(e.id)) continue;
    if (e.hidden || e.local || propsOf(engine, e)?.mat === 'liquid' || tuckedIn(engine, e)) continue;
    const ext = itemExtents(e);
    const r = Math.hypot(ext[0], ext[1], ext[2]) / 2;
    const p = w.worldPos(e);
    // (a scripted blow's one target, however far its striker has yet to walk)
    if (only === undefined && Math.hypot(p[0] - at[0], p[2] - at[2]) > GATHER_M + r) continue;
    out.push({ e, r });
  }
  return out.sort((x, y) => (x.e.id < y.e.id ? -1 : x.e.id > y.e.id ? 1 : 0));
}

/** The shape a candidate has this step: its part boxes, or a test of its own. */
type Shape = { boxes: Box[] } | { solid: (p: Vec3, r: number) => boolean };

function shapeOf(engine: Engine, e: Entity): Shape {
  const at = engine.world.worldPos(e);
  if (e.structure) {
    const s = e.structure;
    return {
      solid: (p, r) => {
        const l = structureLocal(e, at, p);
        const pad = r / (e.scale || 1);
        for (const part of s.parts) {
          for (const [dx, dz] of [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]] as const) {
            const span = partSpan(part, l[0] + dx, l[2] + dz);
            // (no thickness up and down: a swing just over a table top is over it)
            if (span && l[1] >= span.bottom && l[1] <= span.top) return true;
          }
        }
        return false;
      },
    };
  }
  const fig = figureOfEntity(e);
  // one lying knocked out or dead: a low slab where it lies
  if (!fig || (LIVING.has(e.kind) && isDown(e))) {
    const h = renderHeight(e);
    const down = LIVING.has(e.kind) && isDown(e);
    const r = down ? h / 2 : footprintRadius(e);
    return { boxes: [{ name: '', lo: [at[0] - r, at[1], at[2] - r], hi: [at[0] + r, at[1] + (down ? Math.min(h, 0.35) : h), at[2] + r] }] };
  }
  return { boxes: partBoxesOf(e, fig, at) };
}

/** The part of a shape the ball (p, r) is in: the smallest box that holds it (an ear before the head), '' for a
 *  shape with no parts, or null when it is in none. */
function partAt(s: Shape, p: Vec3, r: number): string | null {
  if ('solid' in s) return s.solid(p, r) ? '' : null;
  let best: Box | null = null;
  let vol = Infinity;
  for (const b of s.boxes) {
    if (p[0] < b.lo[0] - r || p[0] > b.hi[0] + r || p[1] < b.lo[1] - r || p[1] > b.hi[1] + r || p[2] < b.lo[2] - r || p[2] > b.hi[2] + r) continue;
    const v = (b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]) * (b.hi[2] - b.lo[2]);
    if (v < vol) {
      vol = v;
      best = b;
    }
  }
  return best ? best.name : null;
}

/* ----- what happens when they meet ----- */

/** Who swings, with what, and how the sweep is run. */
export interface SwingCtx {
  holder: string;
  tool: string;
  /** Who did it, as memories and steps name them: `player`, or the holder's id. */
  who: string;
  /** Whether an edge takes a part off someone it meets (a scripted strike's caller says that itself). */
  sever: boolean;
  /** A scripted strike: its target already remembers the blow (memory.ts onCall), and what an edge does to someone
   *  is its caller's to say. */
  scripted: boolean;
}

/** An engine script of v2 steps (not an input: a replay's swing makes the same), caused by whoever swung. */
function play(engine: Engine, ctx: SwingCtx, name: string, steps: Step2[]): Script {
  const s = engine.openMind(`rule_swing_${name}_${engine.nextKey()}`, ctx.who === 'player' ? 'player' : ctx.holder);
  s.cause = { ...s.cause, actor: ctx.who === 'player' ? 'player' : ctx.holder, verb: 'swing' };
  for (const st of steps) engine.append(s, st);
  engine.seal(s);
  return s;
}

/** The same for steps the engine knows whole (a part taken off by name). */
function playKnown(engine: Engine, ctx: SwingCtx, name: string, steps: ResolvedStep[]): Script {
  return engine.run(steps, `rule_swing_${name}_${engine.nextKey()}`, { actor: ctx.who === 'player' ? 'player' : ctx.holder, verb: 'swing' });
}

/** The part an edge takes off for a hit on `part`: it, or the limb it belongs to (the head for an ear); null when
 *  that is the body's root, already off, or no limb at all. */
function limbFor(e: Entity, fig: Figure, part: string): string | null {
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  for (let p = byName.get(part); p; p = p.parent ? byName.get(p.parent) : undefined) {
    const kind = kindOf(fig, p.name);
    if (kind && LIMBS.has(kind)) return p.parent && e.state[`off_${p.name}`] !== true ? p.name : null;
  }
  return null;
}

/** A thing breaks: a brittle one shatters to scraps, one that becomes something does, else it is broken for good. */
function breakSteps(engine: Engine, e: Entity): Step2[] {
  const p = propsOf(engine, e);
  const id = e.id;
  const to = p?.becomes?.break;
  if (to) return [{ op: 'par', do: [{ op: 'effect', name: 'dust', id, dur: 0.8 }, { op: 'set', id, state: { broken: true }, word: to }] }];
  if (BRITTLE.has(p?.mat ?? '')) return [{ op: 'par', do: [{ op: 'effect', name: 'dust', id, dur: 0.8 }, { op: 'set', id, state: { broken: true } }] }, { op: 'remove', id, how: 'explode' }];
  return [{ op: 'par', do: [{ op: 'effect', name: p?.mat === 'electronic' ? 'sparks' : 'dust', id, dur: 0.8 }, { op: 'set', id, state: { broken: true } }, { op: 'anim', id, name: 'shake', times: 1 }] }];
}

const breaksAtAll = (p: Props | null) => flag(p, 'breakable') || BRITTLE.has(p?.mat ?? '') || p?.mat === 'electronic';

/** A thing knocked away: off whatever it was on, flying along `dir` (flat) at `speed`, tumbling. */
function knockAway(engine: Engine, ctx: SwingCtx, e: Entity, dir: Vec3, speed: number): void {
  const w = engine.world;
  const at = w.worldPos(e);
  // whatever was moving it stops (its holder's carry, an act of its own)
  for (const s of [...engine.scheduler.scripts.values()]) for (const t of s.running) if (t.entity === e.id && (t.channel === 'xz' || t.channel === 'y')) engine.scheduler.cancel(s.id);
  if (e.parent) {
    w.detach(e.id);
    e.pos = [at[0], at[1], at[2]];
  }
  const s = playKnown(engine, ctx, 'knock', []);
  s.running.push(new FallTask(e.id, engine, 0, undefined, [r4(dir[0] * speed), r4(2 + 0.25 * speed), r4(dir[2] * speed)]));
  playKnown(engine, ctx, 'tumble', [{ op: 'anim', id: e.id, name: 'spin', times: 1 }]);
}

/** Someone hurt: those near see it (two at most), a beat after. */
function onlookers(engine: Engine, ctx: SwingCtx, v: Entity): Step2[] {
  const seen = bystanders(engine, v, [ctx.holder, ctx.tool]);
  return seen.map((e, n): Step2 => ({ op: 'par', do: reactionSteps(engine, e, 'fear', 2, 'swing', undefined, 0.4 + 0.3 * n, v.id).filter((s) => s.op !== 'call') }));
}

/**
 * The held thing meets `e` (at `part` of it, '' for none) with the point that met it going `vel` (m/s): what
 * happens, from what the two are. Returns whether the swing stops there.
 */
export function meet(engine: Engine, ctx: SwingCtx, e: Entity, part: string, vel: Vec3, at: Vec3): boolean {
  const w = engine.world;
  const tool = w.get(ctx.tool);
  const holder = w.get(ctx.holder);
  if (!tool || !holder) return false;
  const tp = propsOf(engine, tool);
  const p = propsOf(engine, e);
  const speed = Math.min(SPEED_MAX, len(vel));
  const J = clamp(massOf(engine, tool), 0.05, 30) * speed;
  const soft = isSoft(engine, tool);
  const edged = isEdged(engine, tool);
  const fig = figureOfEntity(e);
  const id = e.id;
  // the way it was going along the ground; a blow coming straight down sends things the way the holder faces
  let flat: Vec3 = [vel[0], 0, vel[2]];
  if (len(flat) < 0.3 * len(vel)) {
    const hp = w.worldPos(holder);
    flat = [at[0] - hp[0], 0, at[2] - hp[2]];
  }
  const fl = len(flat) || 1;
  const dir: Vec3 = [flat[0] / fl, 0, flat[2] / fl];
  const toolBreaks = !soft && breaksAtAll(tp) && tp?.mat !== 'electronic' && speed >= 3;
  const breakTool = () => play(engine, ctx, 'snap', breakSteps(engine, tool));

  /* someone alive (or their body) */
  if (LIVING.has(e.kind) && flag(p, 'alive') && fig) {
    const kind = part ? kindOf(fig, part) : undefined;
    // a hat or glasses drawn on them: knocked off by anything
    const byName = new Map(fig.parts.map((q) => [q.name, q]));
    if (part && kind && KNOCKED_OFF.has(kind) && byName.get(part)?.parent && e.state[`off_${part}`] !== true) {
      playKnown(engine, ctx, 'off', [{ op: 'detach', id, part, newId: engine.uniqueId(`${id}_${part}`) }]);
      if (!isDown(e)) play(engine, ctx, 'react', reactionSteps(engine, e, 'annoyed', 1, 'swing', 'Hey! My hat!', 0, ctx.who, ctx.scripted ? { who: ctx.who } : { who: ctx.who, act: 'strike', item: ctx.tool }));
      return false;
    }
    // an edge takes off the limb it meets (a scripted blow's caller says which)
    const limb = edged && ctx.sever && part ? limbFor(e, fig, part) : null;
    if (limb) {
      const vital = ['head', 'neck', 'torso'].includes(kindOf(fig, limb) ?? '');
      playKnown(engine, ctx, 'cut', [{ op: 'detach', id, part: limb, newId: engine.uniqueId(`${id}_${limb}`) }]);
      if (!vital && !isDown(e)) {
        play(engine, ctx, 'react', reactionSteps(engine, e, 'pain', 2, 'swing', undefined, 0.1, ctx.who, { who: ctx.who, act: 'strike', item: ctx.tool }));
        const seen = onlookers(engine, ctx, e);
        if (seen.length) play(engine, ctx, 'seen', [{ op: 'par', do: seen }]);
      }
      return false;
    }
    // down already: the body is bumped
    if (isDown(e)) {
      playKnown(engine, ctx, 'bump', [{ op: 'anim', id, name: 'shake', times: 1 }]);
      return true;
    }
    // an edge in a scripted blow: what it does is the caller's to say
    if (edged && ctx.scripted) return true;
    const q = J / Math.max(0.5, massOf(engine, e));
    const tag = soft && q < 0.5 ? 'annoyed' : 'pain';
    const level = tag === 'annoyed' ? 1 : soft ? 2 : q >= 0.1 ? 3 : q >= 0.04 ? 2 : 1;
    play(engine, ctx, 'react', reactionSteps(engine, e, tag, level, 'swing', undefined, 0, ctx.who, ctx.scripted ? { who: ctx.who } : { who: ctx.who, act: 'strike', item: ctx.tool }));
    if (tag === 'pain' && level >= 2) {
      const seen = onlookers(engine, ctx, e);
      if (seen.length) play(engine, ctx, 'seen', [{ op: 'par', do: seen }]);
    }
    if (toolBreaks) breakTool();
    return true;
  }

  /* a thing */
  const m = massOf(engine, e);
  const fixed = !!e.structure || e.huge || (!flag(p, 'holdable') && m > 25);
  const cuts = edged && !e.structure && CUT_MATS.has(p?.mat ?? '') && e.state.cut !== true;
  const u = (0.35 * J) / Math.max(0.02, m);
  // a light thing flies before it breaks: it breaks when it cannot get out of the way (a kilo or more, fixed, or
  // caught from above against what it stands on)
  const pinned = fixed || m >= 1 || u < 4 || -vel[1] > 0.7 * len(vel);
  const breaks = !soft && !e.structure && breaksAtAll(p) && e.state.broken !== true && pinned && J >= 1.5 + 0.05 * m;
  let there = true;
  if (cuts) {
    // a piece of it comes off where the edge met it (a flower's head, a branch), else it is cut
    const piece = fig && part ? fig.parts.find((x) => x.name === part) : undefined;
    const got = piece?.parent && e.state[`off_${part}`] !== true ? engine.detachPiece(id, part, engine.uniqueId(`${id}_${part}`)) : null;
    if (got) {
      knockAway(engine, ctx, w.get(got)!, dir, clamp(u, 1.5, 4));
    } else play(engine, ctx, 'cut', [{ op: 'par', do: [{ op: 'set', id, state: { cut: true } }, { op: 'effect', name: 'dust', id, dur: 0.7 }, { op: 'anim', id, name: 'shake', times: 1 }] }]);
  }
  if (breaks) {
    play(engine, ctx, 'break', breakSteps(engine, e));
    there = !!p?.becomes?.break || !BRITTLE.has(p?.mat ?? '');
  }
  if (there && !fixed && u >= 1) {
    knockAway(engine, ctx, e, dir, clamp(u, 1.5, 7));
    return false;
  }
  if (!there || (cuts && !fixed)) return false;
  // it stays where it is: the swing stops on it
  const sparks = SPARK_MATS.has(tp?.mat ?? '') && SPARK_MATS.has(p?.mat ?? (e.structure ? 'stone' : ''));
  const hard = !soft && !isSoftThing(p);
  engine.emit({ type: 'effect', key: `swing:${id}:${engine.nextKey()}`, name: sparks ? 'sparks' : 'dust', pos: [r4(at[0]), r4(at[1]), r4(at[2])], dur: 0.5 });
  engine.emit({ type: 'say', id, text: sparks ? 'CLANG!' : hard ? 'Clonk!' : 'Thud.', dur: 0.8 });
  if (!e.structure && !e.huge && m < 200) playKnown(engine, ctx, 'jolt', [{ op: 'anim', id, name: !fixed && u >= 0.4 && itemExtents(e)[1] < 1.2 ? 'fall_over' : 'wobble', times: 1 }]);
  if (toolBreaks && hard) breakTool();
  return true;
}

const isSoftThing = (p: Props | null) => flag(p, 'soft') || SOFT_MATS.has(p?.mat ?? '');

/** A full open container swung: it spills (a puddle in front of who swung it, and it is empty). */
function spill(engine: Engine, ctx: SwingCtx, tool: Entity): void {
  if (!isLiquidContainer(engine, tool) || fillOf(tool) <= 0) return;
  play(engine, ctx, 'spill', [
    { op: 'par', do: [{ op: 'spawn', ref: 'spill', word: 'puddle', at: { rel: 'front', of: ctx.holder, dist: 'close', height: 'ground' }, scale: 0.4 }, { op: 'effect', name: 'water_spray', id: tool.id, dur: 0.8 }] },
    { op: 'set', id: tool.id, state: { fill: 0 } },
  ]);
}

/* ----- the sweep ----- */

export interface SweepOpts {
  /** When the sweep can meet things, seconds from its start (default: always). */
  from?: number;
  to?: number;
  /** When it is over: after this long, or once this says so. */
  total?: number;
  done?: () => boolean;
  /** Only this thing can be met (a scripted strike's target). */
  only?: string;
  /** A free swing: this task swings the holder's arm itself along the plan's fan (and the held thing runs on along
   *  the arm's line while it lasts); stopped by something solid, the arm is thrown back off it. */
  arm?: SwingPlan;
}

/** Whose sweep each swinger's `swing` look belongs to (the latest: an older one ending leaves it be). */
const owners = new WeakMap<Engine, Map<string, SweepTask>>();

/**
 * The sweep of one swing: each step, the held thing's segment from where it was to where it is against what is
 * near, in sub-steps; what it meets is `meet`'s. Holds no channel (it moves nothing itself).
 */
export class SweepTask implements Task {
  entity?: string;
  channel?: Channel;
  delay = 0;
  started = false;
  preempted = false;
  private t = 0;
  private prev: { a: Vec3; b: Vec3 } | null = null;
  private cands: Cand[] = [];
  private readonly hit = new Set<string>();
  private stopped = -1;
  /** What it met, in order (tests and traces read it). */
  readonly met: Array<{ id: string; part: string; speed: number }> = [];

  constructor(
    private readonly engine: Engine,
    private readonly ctx: SwingCtx,
    private readonly opts: SweepOpts = {},
  ) {
    // swinging the arm itself, it holds the body's reach (a reach step takes it over, as one reach does another)
    if (opts.arm) {
      this.entity = ctx.holder;
      this.channel = 'pose:@reach';
    }
  }
  /** How far along the fan the arm is (0..1), and how much of the pose is held, when it was stopped. */
  private u = 0;
  private w0 = 0;

  start(): boolean {
    const w = this.engine.world;
    const holder = w.get(this.ctx.holder);
    const tool = w.get(this.ctx.tool);
    if (!holder || !tool) return false;
    this.cands = gather(this.engine, holder, this.opts.only);
    if (this.opts.arm) {
      let m = owners.get(this.engine);
      if (!m) owners.set(this.engine, (m = new Map()));
      m.set(holder.id, this);
      const tr = w.trans(holder.id);
      // a chain's next swing starts from the arm as the last one left it
      this.w0 = tr.ik?.w ?? 0;
    }
    spill(this.engine, this.ctx, tool);
    return true;
  }

  update(dt: number): boolean {
    const engine = this.engine;
    const w = engine.world;
    const holder = w.get(this.ctx.holder);
    const tool = w.get(this.ctx.tool);
    this.t += dt;
    const over = !holder || !tool || tool.parent !== holder.id || (this.opts.total !== undefined && this.t >= this.opts.total) || !!this.opts.done?.() || (this.stopped >= 0 && this.t >= this.stopped + 0.45);
    if (over) {
      this.end();
      return true;
    }
    if (this.opts.arm && !this.swingArm(holder, this.opts.arm)) {
      this.end();
      return true;
    }
    const seg = toolSegment(engine, holder, tool);
    if (!seg) return false;
    const prev = this.prev;
    this.prev = { a: seg.a, b: seg.b };
    if (!prev || this.stopped >= 0 || this.t < (this.opts.from ?? 0) || this.t > (this.opts.to ?? Infinity)) return false;
    const travel = Math.max(len(sub(seg.a, prev.a)), len(sub(seg.b, prev.b)));
    if (travel / dt < SPEED_MIN) return false;
    // broad phase: what is within the swept segment's reach of the holder
    const hp = w.worldPos(holder);
    const mid: Vec3 = [hp[0], (seg.a[1] + seg.b[1]) / 2, hp[2]];
    const reach = Math.max(len(sub(seg.a, mid)), len(sub(seg.b, mid)), len(sub(prev.a, mid)), len(sub(prev.b, mid))) + seg.r;
    const near: Array<{ c: Cand; shape: Shape }> = [];
    for (const c of this.cands) {
      if (this.hit.has(c.e.id) || !w.has(c.e.id) || c.e.hidden) continue;
      const p = w.worldPos(c.e);
      const cy = p[1] + itemExtents(c.e)[1] / 2;
      if (Math.hypot(p[0] - mid[0], cy - mid[1], p[2] - mid[2]) > reach + c.r) continue;
      near.push({ c, shape: shapeOf(engine, c.e) });
    }
    if (!near.length) return false;
    const N = Math.min(16, Math.max(1, Math.ceil(travel / Math.max(0.04, seg.r))));
    const M = Math.min(24, Math.max(2, Math.ceil(len(sub(seg.b, seg.a)) / Math.max(0.04, seg.r))));
    for (let i = 1; i <= N; i++) {
      const a0 = mix(prev.a, seg.a, (i - 1) / N), b0 = mix(prev.b, seg.b, (i - 1) / N);
      const a1 = mix(prev.a, seg.a, i / N), b1 = mix(prev.b, seg.b, i / N);
      // what this sub-step meets, nearest the grip first
      const found: Array<{ c: Cand; part: string; j: number }> = [];
      for (const n of near) {
        if (this.hit.has(n.c.e.id)) continue;
        for (let j = 0; j <= M; j++) {
          const part = partAt(n.shape, mix(a1, b1, j / M), seg.r);
          if (part === null) continue;
          found.push({ c: n.c, part, j });
          break;
        }
      }
      found.sort((x, y) => x.j - y.j || (x.c.e.id < y.c.e.id ? -1 : 1));
      for (const f of found) {
        const p1 = mix(a1, b1, f.j / M), p0 = mix(a0, b0, f.j / M);
        const k = N / dt;
        const vel: Vec3 = [(p1[0] - p0[0]) * k, (p1[1] - p0[1]) * k, (p1[2] - p0[2]) * k];
        this.hit.add(f.c.e.id);
        this.met.push({ id: f.c.e.id, part: f.part, speed: r4(len(vel)) });
        if (meet(engine, this.ctx, f.c.e, f.part, vel, p1)) {
          this.stopped = this.t;
          return false;
        }
      }
    }
    return false;
  }

  /** The arm's pose this step: wound up, across the fan, held, and back down; thrown back a little off what
   *  stopped it. False when the body has no arm to swing. */
  private swingArm(holder: Entity, plan: SwingPlan): boolean {
    const tr = this.engine.world.trans(holder.id);
    const t = this.t;
    let w = 1;
    if (this.stopped >= 0) {
      const x = t - this.stopped;
      const back = clamp(x / 0.12, 0, 1);
      const u = Math.max(0, this.u - 0.22 * smooth(back));
      w = 1 - smooth(clamp((x - 0.12) / 0.3, 0, 1));
      const at = armAt(holder, plan, u);
      if (!at) return false;
      tr.ik = { pose: at.pose, w };
      tr.swing = at.dir;
      return true;
    }
    const sweepAt = t - SWING_S.wind;
    if (sweepAt < 0) w = Math.max(this.w0, smooth(clamp(t / SWING_S.wind, 0, 1)));
    this.u = smooth(clamp(sweepAt / SWING_S.sweep, 0, 1));
    const backAt = sweepAt - SWING_S.sweep - SWING_S.hold;
    if (backAt > 0) w = 1 - smooth(clamp(backAt / SWING_S.back, 0, 1));
    const at = armAt(holder, plan, this.u);
    if (!at) return false;
    tr.ik = { pose: at.pose, w };
    tr.swing = at.dir;
    return true;
  }

  cancel(): void {
    this.end();
  }

  private end(): void {
    const m = owners.get(this.engine);
    if (m?.get(this.ctx.holder) !== this) return;
    m.delete(this.ctx.holder);
    const tr = this.engine.world.trans(this.ctx.holder);
    delete tr.swing;
    // the arm is back down (another reach that took it over keeps its own hold)
    if (!this.preempted) delete tr.ik;
  }
}

/** Start a sweep as a script of the engine's own (it ends with the sweep). */
export function startSweep(engine: Engine, ctx: SwingCtx, opts: SweepOpts, id = `rule_swing_${engine.nextKey()}`): { task: SweepTask; script: Script } {
  const task = new SweepTask(engine, ctx, opts);
  const script = engine.run([], id, { actor: ctx.who === 'player' ? 'player' : ctx.holder, verb: 'swing' });
  script.running.push(task);
  return { task, script };
}

/**
 * A scripted `strike` (program/verbs-things.ts) whose body is starting: its own swing is swept too, on its target
 * only, for as long as its script runs, so what the blow does to the target comes from what the two are (a hammer
 * knocks someone out, a cup is knocked away, a vase breaks, an anvil clangs). An edge takes no part off someone
 * here: which part a scripted blow takes is its caller's to say, with `detach`.
 */
export function strikeSweep(engine: Engine, ids: Readonly<Record<string, string>>, body: Script): void {
  const holder = ids.self;
  const target = ids.target;
  if (!holder || !target || !engine.world.has(holder)) return;
  const tool = ids.tool ?? handsOf(engine, holder).r;
  if (!tool || tool === target) return;
  const who = holder === PLAYER_BODY ? 'player' : holder;
  startSweep(engine, { holder, tool, who, sever: false, scripted: true }, { only: target, done: () => body.finished, total: 30 });
}

/** What the player holds to swing: what they carry, or what their body's right hand has while a command runs. */
export function swingable(engine: Engine): Entity | undefined {
  const w = engine.world;
  const id = w.player.held ?? (w.has(PLAYER_BODY) ? handsOf(engine, PLAYER_BODY).r : undefined);
  const e = id ? w.get(id) : undefined;
  return e && !e.hidden ? e : undefined;
}

/**
 * The swing button (the action buttons' `use` when nothing more particular is to be done with what is held, a
 * left click, a key): "Swing sword". `at` is the point looked at, when there is one: the swing passes through its
 * height. Null with empty hands, or riding.
 */
export function swingAction(engine: Engine, at?: Vec3 | null): { label: string; run: { kind: 'swing'; at?: Vec3 } } | null {
  const held = swingable(engine);
  if (!held || engine.mount) return null;
  const l = (held.label || held.word).trim();
  const name = l === held.word || l.toLowerCase() === held.word.toLowerCase() ? l.toLowerCase() : l;
  return { label: `Swing ${name}`, run: { kind: 'swing', ...(at ? { at: [r4(at[0]), r4(at[1]), r4(at[2])] as Vec3 } : {}) } };
}
