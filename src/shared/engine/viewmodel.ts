/**
 * First person: the player's own arms as a viewmodel (design §2.6, universal rule 16: "first-person arms are always
 * sane"). One model for every moment, with or without a body (engine/body.ts):
 *
 * - The arms are the avatar's arms figure (figure/arm-stance.ts `armsFigure`), carried by the camera at a fixed
 *   size and place (`armStance`: scaled to the player's eye height, the shoulders below and either side of the eye,
 *   never in the view). Nothing else moves them: not the body's walk, lean, seat or turn, not where it stands.
 * - Each hand has a spot it goes to, in the camera's space. At rest an empty hand is down below the bottom of the
 *   view (out of sight); a hand that holds something is in the stance's spot, low at its side of the view, what it
 *   holds clear of the middle. A hand that does something (the body's reach, gesture or clip moves it) comes up into
 *   the view: the way the body's hand goes from its shoulder, against its chest (so a bow, a spin or a seat moves
 *   nothing), carried from the viewmodel's shoulder, then kept inside the view, at a comfortable depth, on its own
 *   side of the middle and within the arm's reach. What a hand holds goes with it (figure/arm-stance.ts
 *   `stanceHold`, on the hand as posed), and tips with it when the body's hand turns of its own (`handTip`: a pour).
 * - When something is done to the player themselves (a zap: an `anim` on `player`, who has no body to play it), both
 *   hands jolt up into the view and shake for a moment (`jolt`, `joltOf`).
 * - The arm reaches for its hand's spot by IK with three turns (forward, in, the elbow's bend) whose elbow only
 *   folds one way, so an arm never stretches, inverts or twists; and it eases into those turns on a critically damped
 *   spring with a top speed, so it never snaps.
 *
 * Pure figure math, deterministic for a given dt: the client draws exactly what this works out (first-person.ts),
 * and tests/unit/first-person-arms.test.ts records it over every act in the demo (scripts/lib/fp-arms.ts).
 */
import type { Entity, PartPose, Vec3 } from '../types';
import type { Figure } from '../figure/types';
import type { BodyPose } from '../figure/limbs';
import type { WorldModel as World } from './world';
import { itemExtents } from '../program/rel';
import { holdSpec } from '../figure/hold';
import { carryPose } from './ik';
import { PLAYER_BODY } from './body';
import { armRig, type ArmRig, type ArmStance, type ArmView } from '../figure/arm-stance';
import { bindPoseHost, framesOf, poseHostOf, type PoseState } from '../figure/pose';
import { clipDuration, clipForGesture } from '../figure/anim';
import { apply, transpose } from '../figure/math';
import { figureOfEntity } from './transform';

export type Side = 'L' | 'R';
const SIDES: readonly Side[] = ['L', 'R'];

/** Clips that only carry the body about (its arms swing with its legs): they are not the hands doing anything. */
const LOCOMOTION = new Set(['idle', 'walk', 'run', 'hover', 'fly', 'hopping', 'fluttering', 'swim', 'slither']);
/** How far (metres) a body's hand must be from where it hangs, against its chest, to count as doing something. */
const HAND_MOVED = 0.12;
/** A jolted hand's spot, against its chest as a share of its arm (x toward its own side, so in toward the middle; up; ahead), and how much
 *  its arm shakes there (degrees each way, on top of the spring, so it is not smoothed away) at JOLT_HZ. */
const JOLT_AT: Vec3 = [-0.2, 0.3, 0.75];
const JOLT_SHAKE = 5;
const JOLT_HZ = 5;

/**
 * How long (seconds) the player's hands jolt for an engine event, or 0: a whole-body move played on the player
 * themselves (a zap's shake), who has no body to play it (a body's own clips show by `actingHands`).
 */
export function joltOf(ev: { type: string; id?: string; name?: string; times?: number }): number {
  if (ev.type !== 'anim' || ev.id !== 'player') return 0;
  return Math.max(0.6, Math.min(1.5, 0.3 * (ev.times ?? 1)));
}

/** How far (degrees) the body's right hand is turned of its own (a `pose` on it: a pour, an emptying), 0 if not. */
export function handTip(body: Entity): number {
  const r = body.pose?.handR?.r;
  return r ? Math.hypot(r[0], r[1], r[2]) : 0;
}

/**
 * Where a hand that does something is kept, in the view (normalised device coords and metres ahead of the eye):
 * across `x` on its own side of the middle (a right hand from just right of the middle to near the right edge),
 * up and down within `y` (a phone's buttons run down its right side, the text box along its bottom), and ahead of
 * the eye by `depth` metres at most (never as far as a wall across the room) and at least `near` (never so near it
 * looms), and out from the shoulder by `out` of the arm's reach: from half a reach (so the forearm points away,
 * never back at the eye) to most of it.
 */
export const ACT_BOX = { x: [0.08, 0.72], y: [-0.72, 0.45], near: 0.42, depth: 0.75, out: [0.45, 0.9] } as const;
/** How long (seconds) a hand stays up in the view after its body's hand stops doing something. */
export const ACT_LINGER = 0.4;
/** The most of the arm's straight reach a hand is sent to: the elbow always keeps a little bend. */
const REACH_SHARE = 0.9;
/** How quickly an arm gets to the turns that put its hand in its spot: each turn's spring rate (1/s) and top speed
 *  (degrees a second). Eased in the arm's own turns, not along a line to the spot, so the arm always gets there
 *  (a line from down at the side up into the view would pass where no arm can fold) and the hand sweeps up in an
 *  arc, never faster than the top speed allows. */
export const ARM_RATE = 12;
export const ARM_TOP_SPEED = 180;

/** One hand as the viewmodel has it now. */
export interface HandNow {
  /** The turns of its arm (armRig's: degrees) as drawn, and those that put the hand in its spot. */
  q: number[];
  qGoal: number[];
  /** Where the hand's middle is, and where it is going (camera space, metres). */
  at: Vec3;
  goal: Vec3;
  /** Whether it does something now (its body's hand does). */
  acting: boolean;
  /** Whether it holds something now. */
  holding: boolean;
}

/** The arms as drawn this frame. */
export interface ArmsNow {
  /** The arms figure's part poses (both arms). */
  pose: Record<string, PartPose>;
  /** Scale and place in the camera's space (the stance's). */
  scale: number;
  at: Vec3;
  hands: Record<Side, HandNow>;
  /** Shoulder, elbow, wrist and hand middle of each arm in the camera's space. */
  joints: Record<Side, { shoulder: Vec3; elbow: Vec3; wrist: Vec3; hand: Vec3 }>;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** A copy of the body posed with this transient state of its own (its seat and the world kept). */
function posedAs(body: Entity, tr: PoseState | undefined): Entity {
  const host = poseHostOf(body);
  const copy = { ...body };
  if (host) bindPoseHost(copy, { get: (id) => host.get(id), transient: { get: (id) => (id === body.id ? tr : host.transient.get(id)) }, figureOf: (x) => host.figureOf(x) });
  return copy;
}

/**
 * The body's hands that do something now, each as where it is from its shoulder against its chest (the chest's own
 * axes, figure units of the body's figure divided by its arm's length, so 1 is a straight arm's reach): a reach, a
 * gesture (whose clip the engine only keeps the time of) or a clip that moves an arm. A hand that only swings with a
 * walk, sits in a lap or turns with a spin or a bow is not doing anything.
 */
export function actingHands(body: Entity): Partial<Record<Side, Vec3>> {
  const fig = figureOfEntity(body);
  const host = poseHostOf(body);
  if (!fig || !host) return {};
  const tr = host.transient.get(body.id) as (PoseState & { gesture?: { name: string; t: number } }) | undefined;
  if (!tr) return {};
  const g = tr.gesture;
  const gclip = g ? clipForGesture(fig, g.name) : null;
  let clip = tr.clip && !LOCOMOTION.has(tr.clip.name) ? tr.clip : undefined;
  if (gclip) {
    const d = clipDuration(fig, gclip);
    clip = { name: gclip, t0: 0, rate: 1, phase: d > 0 ? (g!.t % d) / d : 0 };
  }
  if (!clip && !tr.ik) return {};
  const act = framesOf(posedAs(body, { ik: tr.ik, clip }), fig);
  const rest = framesOf(posedAs(body, undefined), fig);
  const out: Partial<Record<Side, Vec3>> = {};
  for (const side of SIDES) {
    const arm = fig.parts.find((p) => p.name === `arm${side}`);
    const hand = fig.parts.find((p) => p.name === `hand${side}`);
    if (!arm || !hand) continue;
    const local = (frames: ReturnType<typeof framesOf>): Vec3 | null => {
      const s = frames.get(arm.name);
      const h = frames.get(hand.name);
      const chest = arm.parent ? frames.get(arm.parent) : undefined;
      if (!s || !h) return null;
      const mid = apply(h.R, hand.off ?? [0, 0, 0]);
      const d: Vec3 = [h.T[0] + mid[0] - s.T[0], h.T[1] + mid[1] - s.T[1], h.T[2] + mid[2] - s.T[2]];
      return chest ? apply(transpose(chest.R), d) : d;
    };
    const a = local(act);
    const r = local(rest);
    if (!a || !r || len(sub(a, r)) * body.scale < HAND_MOVED) continue;
    out[side] = [a[0] / armLength(fig, side), a[1] / armLength(fig, side), a[2] / armLength(fig, side)];
  }
  return out;
}

const armLengths = new WeakMap<Figure, Record<Side, number>>();
/** A figure's arm length (shoulder to the middle of the hand, figure units), hanging straight. */
function armLength(fig: Figure, side: Side): number {
  let got = armLengths.get(fig);
  if (!got) {
    const one = (s: Side): number => {
      const fore = fig.parts.find((p) => p.name === `fore${s}`);
      const hand = fig.parts.find((p) => p.name === `hand${s}`);
      if (!fore || !hand) return 1;
      return Math.max(0.05, len(fore.at) + len(hand.at) + len(hand.off ?? [0, 0, 0]));
    };
    got = { L: one('L'), R: one('R') };
    armLengths.set(fig, got);
  }
  return got[side];
}

/**
 * The viewmodel's arms, one per first-person view: `step` them each frame with the stance for the screen's shape,
 * what the player's body's hands do (`actingHands`, none without a body) and which hands hold something.
 */
export class ArmsViewmodel {
  private hands: Record<Side, HandNow> | null = null;
  /** What each hand did last and how long ago (seconds): it stays up for ACT_LINGER after its body's hand stops, so
   *  a hand that does something in bursts (pushing a scooter along, a clip that comes and goes) stays in the view
   *  rather than bobbing in and out of it. */
  private last: Record<Side, { act: Vec3 | null; ago: number }> = { L: { act: null, ago: Infinity }, R: { act: null, ago: Infinity } };
  private vel: Record<Side, number[]> = { L: [0, 0, 0, 0], R: [0, 0, 0, 0] };
  private stance: ArmStance | null = null;
  private rig: ArmRig | null = null;

  /** Seconds the hands are still jolted for, and how long since the jolt began. */
  private jolted = 0;
  private joltT = 0;

  /** Something is done to the player themselves (`joltOf`): both hands fly up into the view and shake for `s`. */
  jolt(s: number): void {
    if (s <= 0) return;
    this.jolted = Math.max(this.jolted, s);
    this.joltT = 0;
  }

  /** Forget where the hands are: the next step puts them straight in their spots (a new avatar, back from hiding). */
  reset(): void {
    this.jolted = 0;
    this.hands = null;
    this.last = { L: { act: null, ago: Infinity }, R: { act: null, ago: Infinity } };
  }

  step(stance: ArmStance, view: ArmView, acting: Partial<Record<Side, Vec3>>, holding: Record<Side, boolean>, dt: number): ArmsNow {
    if (stance !== this.stance) {
      this.stance = stance;
      this.rig = armRig(stance.fig, stance.scale, [...stance.at]);
    }
    const rig = this.rig!;
    if (this.jolted > 0) {
      // jolted: both hands up and shaking (in the body's terms, as `actingHands` gives them), over what they do
      this.jolted -= dt;
      this.joltT += dt;
      const out = { L: 1, R: -1 };
      acting = { ...acting };
      for (const side of SIDES) acting[side] = [out[side] * JOLT_AT[0], JOLT_AT[1], JOLT_AT[2]];
    }
    // the shake: forward and elbow turns about where the spring has the arm, easing in and out over the jolt
    const left = Math.max(0, this.jolted);
    const span = this.joltT + left;
    const w = 2 * Math.PI * JOLT_HZ * this.joltT;
    const shake = left > 0 && span > 0 ? JOLT_SHAKE * Math.sin((Math.PI * this.joltT) / span) : 0;
    const goals = {} as Record<Side, Vec3>;
    const doing = {} as Record<Side, Vec3 | null>;
    for (const side of SIDES) {
      const l = this.last[side];
      const now = acting[side];
      if (now) this.last[side] = { act: now, ago: 0 };
      else l.ago += dt;
      doing[side] = now ?? (l.ago < ACT_LINGER ? l.act : null);
      goals[side] = goalFor(rig, stance, view, side, doing[side], holding[side]);
    }
    const first = !this.hands;
    if (first) {
      this.hands = {
        L: { q: [...stance.q.L, 0], qGoal: [...stance.q.L, 0], at: goals.L, goal: goals.L, acting: false, holding: false },
        R: { q: [...stance.q.R, 0], qGoal: [...stance.q.R, 0], at: goals.R, goal: goals.R, acting: false, holding: false },
      };
      this.vel = { L: [0, 0, 0, 0], R: [0, 0, 0, 0] };
    }
    const pose: Record<string, PartPose> = {};
    const joints = {} as ArmsNow['joints'];
    for (const side of SIDES) {
      const h = this.hands![side];
      h.goal = goals[side];
      h.acting = !!doing[side];
      h.holding = holding[side];
      // holding something and doing nothing: exactly the stance (checked to keep what it holds out of the middle)
      h.qGoal = h.holding && !h.acting ? [...stance.q[side], 0] : rig.solveElbow(side, h.goal, h.qGoal);
      if (first) h.q = [...h.qGoal];
      else {
        const r = spring(h.q, this.vel[side], h.qGoal, dt);
        h.q = r.at;
        this.vel[side] = r.vel;
      }
      const q = shake ? [h.q[0] + shake * Math.sin(w + (side === 'L' ? 1.7 : 0)), h.q[1], h.q[2] + shake * Math.sin(1.4 * w), h.q[3]] : h.q;
      Object.assign(pose, rig.turns(side, q, stance.rolled[side]));
      joints[side] = rig.joints(side, q);
      h.at = joints[side].hand;
    }
    return { pose, scale: stance.scale, at: stance.at, hands: this.hands!, joints };
  }
}

/** Critically damped toward `goal` (ARM_RATE), each turn never faster than ARM_TOP_SPEED; exact for any dt. */
function spring(at: number[], vel: number[], goal: number[], dt: number): { at: number[]; vel: number[] } {
  if (dt <= 0) return { at, vel };
  const w = ARM_RATE;
  const e = Math.exp(-w * dt);
  const most = ARM_TOP_SPEED * dt;
  const outAt: number[] = [];
  const outVel: number[] = [];
  for (let k = 0; k < at.length; k++) {
    const x = at[k] - goal[k];
    const c = vel[k] + w * x;
    let nx = (x + c * dt) * e;
    let nv = (c - w * (x + c * dt)) * e;
    if (Math.abs(nx - x) > most) {
      nx = x + Math.sign(nx - x) * most;
      nv = Math.sign(nv) * Math.min(Math.abs(nv), ARM_TOP_SPEED);
    }
    outAt.push(goal[k] + nx);
    outVel.push(nv);
  }
  return { at: outAt, vel: outVel };
}

/** How big a hand is (metres in the camera's space, its widest), for keeping it out of sight. */
function handSize(stance: ArmStance, side: Side): number {
  const hand = stance.fig.parts.find((p) => p.name === `hand${side}`);
  return hand ? Math.max(...hand.size) * stance.scale : 0.1;
}

/**
 * Where a hand goes now (camera space): doing something, where the body's hand goes from its shoulder, kept in the
 * view (ACT_BOX) and in reach; holding something, the stance's spot; else down out of sight below the stance's spot.
 */
export function goalFor(rig: ArmRig, stance: ArmStance, view: ArmView, side: Side, act: Vec3 | null, holding: boolean): Vec3 {
  const spot = rig.hand(side, stance.q[side]);
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  const tanX = tanY * view.aspect;
  if (!act) {
    if (holding) return spot;
    // down below the bottom of the view, at the spot's depth and further out to its side (so a hand coming up
    // into the view comes up its own side, not across the middle)
    const depth = -spot[2];
    return [spot[0] * 1.6, -depth * tanY - handSize(stance, side) * 1.2, spot[2]];
  }
  const shoulder = rig.joints(side, stance.q[side]).shoulder;
  const reach = rig.reach(side);
  // the body's reach carried to the viewmodel's shoulder (figure +z is the camera's -z, figure +x its -x)
  const raw: Vec3 = [shoulder[0] - act[0] * reach, shoulder[1] + act[1] * reach, shoulder[2] - act[2] * reach];
  const sx = side === 'R' ? 1 : -1;
  const lo = Math.max(ACT_BOX.near, -shoulder[2] + ACT_BOX.out[0] * reach);
  const hi = Math.max(lo, Math.min(ACT_BOX.depth, -shoulder[2] + ACT_BOX.out[1] * reach));
  const depth = Math.max(lo, Math.min(hi, -raw[2]));
  const nx = raw[2] < 0 ? raw[0] / -raw[2] / tanX : sx;
  const ny = raw[2] < 0 ? raw[1] / -raw[2] / tanY : -1;
  const x = sx > 0 ? Math.max(ACT_BOX.x[0], Math.min(ACT_BOX.x[1], nx)) : Math.max(-ACT_BOX.x[1], Math.min(-ACT_BOX.x[0], nx));
  const y = Math.max(ACT_BOX.y[0], Math.min(ACT_BOX.y[1], ny));
  const want: Vec3 = [x * tanX * depth, y * tanY * depth, -depth];
  // within reach: the furthest of the way from the stance's spot (always reached) to it
  const ok = (p: Vec3) => len(sub(p, shoulder)) <= reach * REACH_SHARE;
  if (ok(want)) return want;
  let a = 0;
  let b = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (a + b) / 2;
    if (ok(lerp(spot, want, mid))) a = mid;
    else b = mid;
  }
  return lerp(spot, want, a);
}

/**
 * How a person (`fig`, drawn `heightM` tall) carries a thing: by its handle in one hand however wide or heavy it is
 * (a sword: its guard, its weight), as a picker-up holds it; else as wide as it is, in both arms when heavy. The
 * avatar in third person and the viewmodel in first person hold it the same way.
 */
export function carryFor(fig: Figure, heightM: number, item: Entity): { pose: BodyPose; both: boolean } | null {
  const [w, , d] = itemExtents(item);
  const k = heightM / fig.heightM;
  const ifig = figureOfEntity(item);
  const byHandle = !!ifig && (holdSpec(ifig)?.style ?? 'up') !== 'up';
  return carryPose(fig, byHandle ? 0 : Math.max(w, d) / k, byHandle ? 0 : Math.min(w, d) / k, !byHandle && item.massClass === 'heavy');
}

/** What the player's hands hold now: what their body's hand or chest holds (the first by id), else what they carry
 *  (a thing picked up while their body sits is the player's, though the body is there). */
export function heldNow(world: World): Entity | undefined {
  const body = world.get(PLAYER_BODY);
  const inBody = body
    ? world
        .children(body.id)
        .filter((c) => !c.hidden && /^@(hand|chest)/.test(c.anchor ?? ''))
        .sort((x, y) => (x.id < y.id ? -1 : 1))[0]
    : undefined;
  return inBody ?? (world.player.held ? world.get(world.player.held) : undefined);
}
