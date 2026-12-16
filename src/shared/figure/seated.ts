/**
 * The seated pose (design §7.3): what a body does when it is attached to a seat anchor. Its hip anchor goes onto
 * the seat, the thighs along it with the knees at its front edge; two-bone legs plant the feet on the floor when
 * the seat is at most 1.05 lower-leg lengths high (the knee's height above the sole), else hang over the edge; a
 * saddle (a seat whose host part or socket's lexicon stem is `saddle`) or a mount's back seat is straddled. Legs
 * of one bone (a dog on a sofa) fold along the body and the body lies on the seat. Pure figure math: pose.ts calls
 * it with what the world says the body sits on, memoised per sitter.
 */
import type { Figure, Rig, Vec3 } from './types';
import { anchorByName, anchorRest, type FigAnchor } from './anchors';
import { boxCentre, boxSize, kindOf, nameTokens, restGeometry } from './kinds';
import { deltaFor, frameOf, limbsOf, partMap, restWorld, twoBone, upperJoint, v3unit, type BodyPose, type Limb } from './limbs';

/** What the sitter sits on: the seat anchor, its figure (rig, for a mount's back) and the sizes of both. */
export interface SeatOf {
  fig: Figure;
  seat: FigAnchor;
  /** The seat's owner's scale and the sitter's. */
  scale: number;
  sitterScale: number;
}

/** A plant needs the seat no higher than this many lower-leg lengths (the knee's height above the sole). */
export const PLANT_MAX = 1.05;

/** Whether a seat is straddled: a saddle by name, or a seat on the back of a rig that is not furniture. */
export function straddles(fig: Figure, seat: FigAnchor): boolean {
  const named = (n: string | undefined) => !!n && nameTokens(n).some((t) => t === 'saddle' || t === 'saddles');
  if (named(seat.on) || named(seat.sock)) return true;
  // a mount's back seat: a seat hosted on the body of an animal or a creature (not a chair, not a car)
  // TODO(props): read the back-seat flag the props' rideable trait sets on the seat anchor once it lands
  return isMountRig(fig.rig) && !!seat.on && kindOf(fig, seat.on) === 'torso';
}
const isMountRig = (rig: Rig): boolean => rig === 'quad' || rig === 'dragon' || rig === 'bird' || rig === 'bug' || rig === 'snake' || rig === 'fish';

/** The seat's back and front edges along its owner's z (metres at scale 1, from the seat anchor): its own extent,
 * else its host part's box, else 0.4 m round the anchor. */
function seatSpan(fig: Figure, seat: FigAnchor): [number, number] {
  if (seat.ext && seat.ext[1] > 0) return [-seat.ext[1] / 2, seat.ext[1] / 2];
  const b = seat.on ? restGeometry(fig).world.get(seat.on) : undefined;
  if (!b || !(boxSize(b)[2] > 0)) return [-0.2, 0.2];
  const z = anchorRest(fig, seat)[2];
  return [Math.min(0, b.min[2] - z), Math.max(0, b.max[2] - z)];
}

/**
 * The pose a body takes in a seat, as joint deltas and a root offset in its figure space (the sitter's feet point is
 * the seat anchor, the way attachments place it), or null for a body with no hips.
 */
export function seatedPose(fig: Figure, on: SeatOf): BodyPose | null {
  const hip = anchorByName(fig, 'hip');
  if (!hip) return null;
  const k = on.sitterScale > 0 ? on.sitterScale : 1;
  const hipRest = anchorRest(fig, hip);
  // the seat's height above the floor its owner stands on, and its depth, in the sitter's figure units
  const height = (anchorRest(on.fig, on.seat)[1] * on.scale) / k;
  const span = seatSpan(on.fig, on.seat).map((v) => (v * on.scale) / k);
  const legs = limbsOf(fig).legs;
  const parts = partMap(fig);
  const j: Record<string, Vec3> = {};
  if (legs.length) {
    const thigh = parts.get(legs[0].upper)!;
    const r = Math.min(thigh.size[0], thigh.size[2]) / 2;
    const thighLen = Math.hypot(...parts.get(legs[0].mid)!.at);
    if (straddles(on.fig, on.seat)) {
      // astride: thighs forward and spread down the mount's sides, shins back, the seat between the legs
      for (const l of legs) {
        j[l.upper] = [-35, 0, 30 * l.side];
        j[l.mid] = [40, 0, 0];
      }
      return { j, root: [-hipRest[0], r * 0.5 - hipRest[1], -hipRest[2]] };
    }
    // the hips on the seat with the thighs along it (the hip joint a little above the seat) and the knees just past
    // its front edge, so the shins clear it; a seat shorter than the thighs puts the body at its back
    const [back, front] = span;
    const z = Math.max(Math.min(0, back + r * 1.2), front + r * 0.6 - thighLen);
    const root: Vec3 = [-hipRest[0], r * 0.8 - hipRest[1], z - hipRest[2]];
    const knee = frameOf(fig, { j: {} }, legs[0].mid).T[1];
    if (height <= PLANT_MAX * knee) return drape(fig, legs, plant(fig, legs, root, height));
    // a seat higher than the lower legs: they hang over its front edge
    for (const l of legs) {
      j[l.upper] = [-88, 0, 0];
      j[l.mid] = [88, 0, 0];
    }
    return drape(fig, legs, { j, root });
  }
  // one-bone legs (a dog, a bird): fold them along the body, front ones forward and back ones back, and lay the
  // body on the seat
  const torso = fig.parts.find((p) => kindOf(fig, p.name) === 'torso');
  const g = restGeometry(fig);
  const body = torso ? g.world.get(torso.name) : g.all;
  if (!body) return null;
  const bodyMid = boxCentre(body);
  for (const a of fig.parts) {
    if (kindOf(fig, a.name) !== 'thigh' || !a.parent || kindOf(fig, a.parent) !== 'torso') continue;
    const at = g.frames.get(a.name)!.T;
    j[a.name] = [at[2] >= bodyMid[2] ? -80 : 80, 0, 0];
  }
  const lie = Math.min(body.min[1], hipRest[1]);
  return { j, root: [-bodyMid[0], -lie, -bodyMid[2]] };
}

/** A garment hanging from the hips over the thighs (a skirt, not a belt) swings forward over the lap with them,
 * most of the way, rather than through the seat. */
function drape(fig: Figure, legs: Limb[], pose: BodyPose): BodyPose {
  const pitch = legs.reduce((a, l) => a + (pose.j[l.upper]?.[0] ?? 0), 0) / legs.length;
  const g = restGeometry(fig);
  const hip = g.frames.get(legs[0].upper)!.T[1];
  const below = 0.3 * Math.hypot(...partMap(fig).get(legs[0].mid)!.at);
  for (const p of fig.parts) {
    if (!p.parent || kindOf(fig, p.name) !== 'garment' || kindOf(fig, p.parent) !== 'pelvis') continue;
    const box = g.world.get(p.name);
    if (box && box.min[1] < hip - below) pose.j[p.name] = [pitch * 0.85, 0, 0];
  }
  return pose;
}

/** Two-bone legs planted on the floor `height` below the seat, from hips placed by `root`: each ankle a little
 * ahead of its knee, so a low seat raises the knees and a seat as high as them slopes the thighs down; feet flat. */
function plant(fig: Figure, legs: Limb[], root: Vec3, height: number): BodyPose {
  const base: BodyPose = { j: {}, root };
  const j: Record<string, Vec3> = {};
  for (const l of legs) {
    const S = upperJoint(fig, l, base);
    const knee = frameOf(fig, { j: {} }, l.mid).T;
    const ankle = frameOf(fig, { j: {} }, l.end).T;
    const thighLen = Math.hypot(...partMap(fig).get(l.mid)!.at);
    const shin = knee[1] - ankle[1];
    const target: Vec3 = [ankle[0], ankle[1] - height, S[2] + thighLen + 0.15 * shin];
    Object.assign(j, twoBone(fig, l, base, target, v3unit([0, 0.6, 1])).j);
  }
  const posed: BodyPose = { j: { ...j }, root };
  for (const l of legs) j[l.end] = deltaFor(fig, posed, l.end, restWorld(fig, l.end));
  return { j, root };
}
