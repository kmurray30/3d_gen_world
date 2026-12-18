/**
 * The held-things audit (held-orientation.test.ts): every holdable thing held by a woman in the lab, the way each
 * view draws it, measured against what holding it right means.
 *
 * Situations: picked up by her (pick_up, an arm hanging at her side or the thing at her chest) and swung at a man
 * (strike: the wind-up overhead and the blow, every step of it); carried by the player's avatar in third person (its
 * carry pose); and held in the first-person viewmodel's right hand (the ready stance, on a phone held upright and
 * a laptop). Checks, at every sample:
 *
 * - **points away**: a swung or aimed thing's business end (its blade, head, lamp) is further from the elbow than
 *   its grip, out of the fist, not back along the arm;
 * - **clear of the ground**: nothing of it below the holder's feet;
 * - **right way up**: in the third-person carry and the first-person stance, a blade or a head is above the fist, a
 *   lamp points where the forearm does; anything with an opening (a cup, a bottle, a bucket) has it facing up;
 * - **clear of the body**: no point of it inside the holder's head, torso, hips or legs (taken at 80% of their size);
 * - **in view**: in first person some of it is on screen, and its box on screen is under half of it (0.45).
 *
 * `legacy` measures the placement before the hold rule (the grip on the hand, the thing as it stands; in first
 * person floating before the eyes where the engine carries it) for the before/after table.
 */
import '../../src/shared/figure/catalog/index';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { STEP_S, type Engine } from '../../src/shared/engine/index';
import { LIBRARY } from '../../src/shared/program/library';
import { figureFor } from '../../src/shared/figure/items';
import { anchorByName, anchorPosed, anchorsOf, type FigAnchor } from '../../src/shared/figure/anchors';
import { anchorWorld, bindPoseHost, framesOf, restFacing, type PosedEntity } from '../../src/shared/figure/pose';
import { gripOf, heldPlacement, holdSpec, yawM, type HoldSpec } from '../../src/shared/figure/hold';
import { apply, euler, shapePoints, transpose, type M3 } from '../../src/shared/figure/math';
import { kindOf } from '../../src/shared/figure/kinds';
import { anchorOffset, holdOffset } from '../../src/shared/engine/transform';
import { carryPose } from '../../src/shared/engine/ik';
import { itemExtents } from '../../src/shared/program/rel';
import { figureProps } from '../../src/shared/props/figureProps';
import { armStance, armsFigure, stanceHold, type ArmView } from '../../src/shared/figure/arm-stance';
import { PLAYER_EYE_HEIGHT, type Entity, type Vec3 } from '../../src/shared/types';
import type { Figure } from '../../src/shared/figure/types';
import type { Step2 } from '../../src/shared/program/schema';

export const PHONE: ArmView = { aspect: 390 / 844, fov: 80, near: 0.05 };
export const LAPTOP: ArmView = { aspect: 16 / 9, fov: 70, near: 0.05 };
/** The most of the screen a held thing's box on screen may take in first person: well short of half of it. */
export const MAX_COVER = 0.45;
/** The body parts a held thing must keep out of, and how much of their size counts. */
const BODY = new Set(['head', 'torso', 'pelvis', 'thigh', 'shin']);
const INSIDE = 0.8;

export interface Finding {
  word: string;
  where: string;
  check: 'points away' | 'right way up' | 'clear of the body' | 'clear of the ground' | 'in view';
  detail: string;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const addv = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulv = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const f2 = (n: number) => n.toFixed(2);

/** Every holdable word of a list that has a code-drawn figure. */
export function holdables(words: string[]): string[] {
  return [...new Set(words)].filter((w) => figureFor(w) && figureProps(figureFor(w)!.key)?.flags.includes('holdable'));
}

/** How a thing in a holder's anchor is placed: its feet (world, from the holder's feet) and its turn. */
interface Placed {
  feet: Vec3;
  R: M3;
  spec: HoldSpec | null;
}

function place(holder: PosedEntity & { word: string }, hfig: Figure, a: FigAnchor, item: Entity, ifig: Figure, legacy: boolean): Placed {
  const spec = holdSpec(ifig);
  const own = yawM(restFacing(item, ifig));
  if (legacy) {
    // before the rule: a handle's grip on the anchor, the thing as it stands; anything else resting out along the
    // anchor's normal (the palm's)
    const { at, n } = anchorWorld(holder, hfig, a);
    const grip = gripOf(ifig);
    if (grip) {
      const g = apply(own, anchorPosed(ifig, grip, framesOf(item, ifig)).at);
      return { feet: sub(at, mulv(g, item.scale)), R: own, spec };
    }
    return { feet: holdOffset(at, n, item), R: own, spec: null };
  }
  const hp = heldPlacement(holder, hfig, a, item, ifig);
  if (hp) return { feet: hp.feet, R: hp.R, spec };
  return { feet: anchorOffset(holder as Entity, `@${a.name}`, undefined, item), R: own, spec };
}

/** A held thing's points in world axes from the holder's feet: every part's solid, as posed. */
function itemPoints(item: Entity, ifig: Figure, p: Placed): Vec3[] {
  const frames = framesOf(item, ifig);
  const out: Vec3[] = [];
  for (const part of ifig.parts) {
    if (part.scale === 0 || part.only === 'paper') continue;
    const f = frames.get(part.name);
    if (!f) continue;
    for (const q of shapePoints(part)) out.push(addv(p.feet, apply(p.R, mulv(addv(f.T, apply(f.R, q)), item.scale))));
  }
  return out;
}

/** A figure-space point of the item in world axes from the holder's feet. */
const itemPoint = (item: Entity, p: Placed, q: Vec3): Vec3 => addv(p.feet, apply(p.R, mulv(q, item.scale)));

/** The holder's body solids as posed: a test for a world point (from the holder's feet) being inside one. */
function bodyInside(holder: PosedEntity, hfig: Figure): (q: Vec3) => string | null {
  const frames = framesOf(holder, hfig);
  const F = yawM(restFacing(holder, hfig));
  const Ft = transpose(F);
  const solids = hfig.parts
    .filter((p) => BODY.has(kindOf(hfig, p.name) ?? '') && p.scale !== 0)
    .map((p) => {
      const f = frames.get(p.name)!;
      const S = euler(p.srot);
      return { p, f, S, St: transpose(S) };
    });
  return (q: Vec3) => {
    const fig = mulv(apply(Ft, q), 1 / (holder.scale || 1));
    for (const { p, f, St } of solids) {
      const l = apply(St, sub(apply(transpose(f.R), sub(fig, f.T)), p.off ?? [0, 0, 0]));
      const h = p.size.map((s) => (s / 2) * INSIDE);
      if (p.shape === 'box' || p.shape === 'wedge') {
        if (Math.abs(l[0]) < h[0] && Math.abs(l[1]) < h[1] && Math.abs(l[2]) < h[2]) return p.name;
      } else if (p.shape === 'capsule') {
        const r = h[0];
        const y = Math.max(-h[1] + r, Math.min(h[1] - r, l[1]));
        if (Math.hypot(l[0], l[1] - y, l[2] * (h[0] / Math.max(1e-6, h[2]))) < r) return p.name;
      } else if ((l[0] / h[0]) ** 2 + (l[1] / h[1]) ** 2 + (l[2] / h[2]) ** 2 < 1) return p.name;
    }
    return null;
  };
}

/** The holder's elbow and wrist (world, from the feet) for a hand anchor. */
function armOf(holder: PosedEntity, hfig: Figure, a: FigAnchor): { elbow: Vec3; wrist: Vec3 } | null {
  const part = hfig.parts.find((p) => p.name === a.on);
  if (!part?.parent) return null;
  const frames = framesOf(holder, hfig);
  const F = yawM(restFacing(holder, hfig));
  const k = holder.scale || 1;
  return { elbow: mulv(apply(F, frames.get(part.parent)!.T), k), wrist: mulv(apply(F, frames.get(part.name)!.T), k) };
}

/** The checks for one sample: the thing held at anchor `a` of `holder`. `upright`: a carry or a stance, where a
 *  blade should be above the fist. */
function checkSample(word: string, where: string, holder: PosedEntity & { word: string }, hfig: Figure, a: FigAnchor, item: Entity, ifig: Figure, legacy: boolean, upright: boolean, out: Finding[], ground = true): Placed {
  const p = place(holder, hfig, a, item, ifig, legacy);
  // (before the rule, a thing held as it stands is checked by the rule's measure of its ends all the same)
  const spec = p.spec ?? (legacy ? holdSpec(ifig) : null);
  const add = (check: Finding['check'], detail: string) => out.push({ word, where, check, detail });
  const pts = itemPoints(item, ifig, p);
  if (spec?.end && spec.style !== 'up' && a.type === 'hand') {
    const grip = itemPoint(item, p, anchorPosed(ifig, spec.grip, framesOf(item, ifig)).at);
    const end = itemPoint(item, p, spec.end);
    const arm = armOf(holder, hfig, a);
    if (arm && len(sub(end, arm.elbow)) <= len(sub(grip, arm.elbow))) add('points away', `its end is back along the arm (${f2(len(sub(end, arm.elbow)))} m from the elbow, the grip ${f2(len(sub(grip, arm.elbow)))})`);
    if (upright && arm) {
      const f = sub(arm.wrist, arm.elbow);
      if (spec.style === 'swing' && end[1] <= grip[1]) add('right way up', `its ${spec.why.split(':')[0].replace(/^a /, '')} is ${f2(grip[1] - end[1])} m below the fist`);
      if (spec.style === 'aim' && dot(sub(end, grip), f) <= 0) add('right way up', 'it points back along the forearm');
    }
  }
  // (a thing's opening; a creature's mouth is not one)
  const mouth = ifig.rig === 'prop' ? anchorsOf(ifig).list.find((m) => m.type === 'mouth') : undefined;
  if (mouth?.n) {
    const n = apply(p.R, apply(framesOf(item, ifig).get(mouth.on)?.R ?? [1, 0, 0, 0, 1, 0, 0, 0, 1], mouth.n));
    if (n[1] < 0.9) add('right way up', `its opening faces ${n[1] < 0 ? 'down' : 'sideways'} (${f2(n[1])} up)`);
  }
  if (ground) {
    const low = Math.min(...pts.map((q) => q[1]));
    if (low < -0.02) add('clear of the ground', `it goes ${f2(-low)} m into the ground`);
  }
  const inside = bodyInside(holder, hfig);
  const hit = new Map<string, number>();
  for (const q of pts) {
    const n = inside(q);
    if (n) hit.set(n, (hit.get(n) ?? 0) + 1);
  }
  if (hit.size) add('clear of the body', `inside her ${[...hit.keys()].join(', ')}`);
  return p;
}

/** Stream v2 steps as a typed command does, sampling after every step until it is over. */
function command(e: Engine, steps: Step2[], each?: () => void): void {
  const s = e.open(undefined, 'audit');
  for (const st of steps) e.append(s, st);
  e.seal(s);
  for (let t = 0; e.busy && t < 40; t += STEP_S) {
    e.step();
    each?.();
  }
}

/** Audit one word held by a woman: picked up and swung (NPC), carried by the avatar, held in first person. */
export function auditWord(word: string, legacy = false): Finding[] {
  const out: Finding[] = [];
  const woman = figureFor('woman')!;
  const ifig = figureFor(word)!;
  // ---- an NPC picks it up and swings it at a man ----
  const e = labEngine([labThing('w', 'woman', [0, 0, 0]), labThing('s', word, [0.3, 0, 0.5]), labThing('m', 'man', [0, 0, 2.5], { yaw: 180 })], { programs: LIBRARY });
  const sample = (where: string) => {
    const w = e.world.get('w')!, s = e.world.get('s');
    // (a brittle thing breaks on what it is swung into: engine/swing.ts)
    if (!s || s.parent !== 'w' || !s.anchor?.startsWith('@')) return;
    const a = anchorByName(woman, s.anchor.slice(1));
    if (!a) return;
    checkSample(word, `${where} (${s.anchor.slice(1)})`, w, woman, a, s, ifig, legacy, false, out);
  };
  command(e, [{ op: 'call', verb: 'pick_up', roles: { self: 'w', item: 's' } } as Step2]);
  sample('picked up');
  if (e.world.get('s')?.parent === 'w') {
    let n = 0;
    command(e, [{ op: 'call', verb: 'strike', roles: { self: 'w', target: 'm', tool: 's' } } as Step2], () => sample(`strike, step ${++n}`));
  }
  out.push(...auditHeldStatic(word, legacy));
  return dedupe(out);
}

/** The checks with no engine run (cheap enough for the whole catalog): carried by the player's avatar in third
 *  person, and held in the first-person viewmodel on a phone and a laptop. */
export function auditHeldStatic(word: string, legacy = false): Finding[] {
  const out: Finding[] = [];
  const woman = figureFor('woman')!;
  const ifig = figureFor(word)!;
  // ---- the player's avatar carries it (third person) ----
  const item = labThing('i', word, [0, 0, 0]);
  const [iw, , id] = itemExtents(item);
  // as the avatar takes it (scene.ts holdPose): by its handle in one hand (heavy or not), else in both arms when
  // wider than her or heavy
  const byHandle = (holdSpec(ifig)?.style ?? 'up') !== 'up';
  const carry = carryPose(woman, byHandle ? 0 : Math.max(iw, id), byHandle ? 0 : Math.min(iw, id), !byHandle && item.massClass === 'heavy');
  if (carry) {
    const avatar: Entity = labThing('player', 'woman', [0, 0, 0]);
    bindPoseHost(avatar, { get: () => undefined, transient: { get: () => ({ ik: { pose: carry.pose, w: 1 } }) }, figureOf: () => woman });
    const a = anchorByName(woman, carry.both ? 'chest' : 'handR')!;
    checkSample(word, `third person, carried (${a.name})`, avatar, woman, a, item, ifig, legacy, !carry.both, out);
    // ---- first person: the viewmodel's right hand ----
    for (const [name, view] of [['phone', PHONE], ['laptop', LAPTOP]] as const) firstPerson(word, name, view, woman, ifig, carry.both, legacy, out);
  }
  return dedupe(out);
}

/** In first person: held in the stance's right hand (between both for a thing carried in both arms), or (legacy)
 *  floating where the engine carries it before the eyes. */
function firstPerson(word: string, name: string, view: ArmView, person: Figure, ifig: Figure, both: boolean, legacy: boolean, out: Finding[]): void {
  const stance = armStance(person, view);
  const arms = armsFigure(person);
  const tanY = Math.tan((view.fov * Math.PI) / 360);
  let cam: Vec3[];
  if (legacy) {
    // the engine's carry: centred 0.6 m + its footprint ahead of the eye, 0.17 rad below the view (yaw 0, pitch 0)
    const item = labThing('i', word, [0, 0, 0]);
    const p = placedFloating(item, ifig);
    const spec = holdSpec(ifig);
    if (spec?.end && spec.style === 'swing' && itemPoint(item, p, spec.end)[1] <= itemPoint(item, p, anchorPosed(ifig, spec.grip, framesOf(item, ifig)).at)[1])
      out.push({ word, where: `first person, ${name}`, check: 'right way up', detail: 'its end is below its grip' });
    cam = itemPoints(item, ifig, p).map((q) => [q[0], q[1] - PLAYER_EYE_HEIGHT, q[2]]);
  } else {
    const armsE: Entity = { ...labThing('arms', 'woman', [0, 0, 0]), word: arms.key, pose: stance.pose };
    bindPoseHost(armsE, { get: () => undefined, transient: { get: () => undefined }, figureOf: () => arms });
    const k = 1 / stance.scale;
    const item = labThing('i', word, [0, 0, 0], { scale: k });
    const a = anchorByName(arms, 'handR');
    if (!a) return;
    const hold = stanceHold(armsE, arms, item, ifig, both, stance.scale);
    const hp = hold.held;
    const p: Placed = hp ? { feet: hp.feet, R: hp.R, spec: hp.spec } : { feet: hold.at, R: yawM(hold.facing), spec: null };
    if (hp?.spec.end && hp.spec.style === 'swing') {
      const g = anchorPosed(ifig, hp.spec.grip, framesOf(item, ifig)).at;
      if (itemPoint(item, p, hp.spec.end)[1] <= itemPoint(item, p, g)[1]) out.push({ word, where: `first person, ${name}`, check: 'right way up', detail: 'its end is below the fist' });
    }
    // rig space: the arms turned half round, scaled, at the stance's spot
    cam = itemPoints(item, ifig, p).map((q) => [-q[0] * stance.scale + stance.at[0], q[1] * stance.scale + stance.at[1], -q[2] * stance.scale + stance.at[2]]);
  }
  const front = cam.filter((c) => -c[2] > view.near);
  const scr = front.map((c) => [c[0] / -c[2] / (tanY * view.aspect), c[1] / -c[2] / tanY]);
  const on = scr.filter(([x, y]) => Math.abs(x) <= 1 && Math.abs(y) <= 1);
  const where = `first person, ${name}`;
  if (!on.length) out.push({ word, where, check: 'in view', detail: 'none of it is on screen' });
  if (front.length) {
    const clamp = (v: number) => Math.max(-1, Math.min(1, v));
    const xs = scr.map((s) => clamp(s[0])), ys = scr.map((s) => clamp(s[1]));
    // anything reaching behind the eye covers the whole screen
    const cover = front.length < cam.length ? 1 : ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))) / 4;
    if (cover > MAX_COVER) out.push({ word, where, check: 'in view', detail: `it covers ${Math.round(cover * 100)}% of the screen` });
  }
}

/** The engine's first-person carry (engine/index.ts carry): before the eyes, as the thing stands; the eye at y 0. */
function placedFloating(item: Entity, ifig: Figure): Placed {
  const a = Math.max(-1.1, Math.min(0.25, -0.17));
  const fp = Math.max(ifig.halfW, ifig.halfD) * item.scale;
  const ahead = Math.cos(a) * 0.6 + fp;
  const mid = 1.45 + Math.sin(a) * 0.6;
  return { feet: [0, Math.max(0.2, mid - (ifig.heightM * item.scale) / 2), -ahead], R: yawM(0), spec: null };
}

function dedupe(fs: Finding[]): Finding[] {
  const seen = new Set<string>();
  return fs.filter((f) => {
    const k = `${f.where.replace(/, step \d+/, '')}|${f.check}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

