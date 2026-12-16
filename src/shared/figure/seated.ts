/**
 * The seated pose (design §7.3): what a body does when it is attached to a seat anchor. Its hip anchor goes onto
 * the seat; two-bone legs plant the feet on the floor under the seat when the seat is at most 1.05 leg lengths high,
 * else hang over its front edge; a saddle (a seat whose host part or socket's lexicon stem is `saddle`) or a
 * mount's back seat is straddled. Legs of one bone (a dog on a sofa) fold along the body and the body lies on the
 * seat. Pure figure math: pose.ts calls it with what the world says the body sits on, memoised per sitter.
 */
import type { Figure, Rig, Vec3 } from './types';
import { anchorByName, anchorRest, type FigAnchor } from './anchors';
import { boxCentre, boxSize, kindOf, nameTokens, restGeometry } from './kinds';
import { deltaFor, frameOf, limbReach, limbsOf, partMap, restWorld, twoBone, upperJoint, v3unit, type BodyPose, type Limb } from './limbs';

/** What the sitter sits on: the seat anchor, its figure (rig, for a mount's back) and the sizes of both. */
export interface SeatOf {
  fig: Figure;
  seat: FigAnchor;
  /** The seat's owner's scale and the sitter's. */
  scale: number;
  sitterScale: number;
}

/** A plant needs the seat no higher than this many leg lengths. */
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

/** The extent of a seat front to back (metres at scale 1): its own, else its host part's depth, else 0.4 m. */
function seatDepth(fig: Figure, seat: FigAnchor): number {
  if (seat.ext && seat.ext[1] > 0) return seat.ext[1];
  const b = seat.on ? restGeometry(fig).world.get(seat.on) : undefined;
  return b ? boxSize(b)[2] : 0.4;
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
  const depth = (seatDepth(on.fig, on.seat) * on.scale) / k;
  const legs = limbsOf(fig).legs;
  const parts = partMap(fig);
  const j: Record<string, Vec3> = {};
  if (legs.length) {
    const thigh = parts.get(legs[0].upper)!;
    const r = Math.min(thigh.size[0], thigh.size[2]) / 2;
    const thighLen = Math.hypot(...parts.get(legs[0].mid)!.at);
    const len = hip.m?.len ?? hipRest[1];
    if (straddles(on.fig, on.seat)) {
      // astride: thighs forward and spread down the mount's sides, shins back, the seat between the legs
      for (const l of legs) {
        j[l.upper] = [-35, 0, 30 * l.side];
        j[l.mid] = [40, 0, 0];
      }
      return { j, root: [-hipRest[0], r * 0.5 - hipRest[1], -hipRest[2]] };
    }
    // the hips on the seat with the thighs resting on it (the hip joint a little above the seat), the seat of the
    // body near the back of the seat, so the knees come to its front edge
    const rootAt = (z: number): Vec3 => [-hipRest[0], r * 0.8 - hipRest[1], z - hipRest[2]];
    const back = Math.min(0, -depth / 2 + r * 1.2);
    if (height <= PLANT_MAX * len) {
      // feet planted on the floor under the seat: knees forward, shins about upright, feet flat. A seat high for
      // the legs slopes the thighs down; if they would go into the seat, the body perches on its front edge.
      let pose = plant(fig, legs, rootAt(back), height, thighLen);
      const front = depth / 2;
      const knee = frameOf(fig, pose, legs[0].mid).T;
      if (knee[1] < r * 0.6 && knee[2] < front && back < front - r) pose = plant(fig, legs, rootAt(Math.max(back, front - r)), height, thighLen);
      return pose;
    }
    const root = rootAt(back);
    // a high seat: the legs hang over the front edge
    for (const l of legs) {
      j[l.upper] = [-88, 0, 0];
      j[l.mid] = [88, 0, 0];
    }
    return { j, root };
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

/** Two-bone legs planted on the floor `height` below the seat, from hips placed by `root`; feet flat. */
function plant(fig: Figure, legs: Limb[], root: Vec3, height: number, thighLen: number): BodyPose {
  const base: BodyPose = { j: {}, root };
  const j: Record<string, Vec3> = {};
  for (const l of legs) {
    const S = upperJoint(fig, l, base);
    const ankleRest = frameOf(fig, { j: {} }, l.end).T;
    const ankleY = ankleRest[1] - height;
    const drop = S[1] - ankleY;
    const reach = 0.98 * limbReach(fig, l);
    const ahead = Math.min(thighLen * 0.95, Math.sqrt(Math.max(0, reach * reach - drop * drop)));
    const target: Vec3 = [ankleRest[0], ankleY, S[2] + ahead];
    Object.assign(j, twoBone(fig, l, base, target, v3unit([0, 0.6, 1])).j);
  }
  const posed: BodyPose = { j: { ...j }, root };
  for (const l of legs) j[l.end] = deltaFor(fig, posed, l.end, restWorld(fig, l.end));
  return { j, root };
}
