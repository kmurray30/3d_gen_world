/**
 * The 1d shared verbs a body does on its own or with another body (design §8.4): stand_up, walk, run, float_up,
 * wave, clap, salute, facepalm, tip_hat, handshake, hug, bow and dance. Registered by library.ts.
 *
 * Contact gestures are reaches (§7.4, §10 example 8), so they fit any body's size: palms meet in front of the
 * chest, a hand finds the brow or the face, a hand shakes another's wherever it is held out. A gesture whose arm
 * angles don't depend on size stays a clip (wave, a person's bow and dance). Two changes from the worked example's
 * cores, because the IK does not yet do a reach there and back several times (`times`) or one that meets another's
 * hand (`meet`), and plays a canned clip for those instead (engine/reach.ts): a clap is three reaches there and
 * back, and a handshake holds one hand out and has the other take it. Every reach lets go where a person would.
 *
 * Needs are what the body must have: the gestures and float_up are a person's (`rig: ['biped']`, which guarantees
 * hands, a chest and the face points, §3.3); walking, running, standing up and a dance need feet; a person and a
 * quadruped bow, each its own way; a person and a quadruped dance with their clips, anything else on feet with its
 * whole body (rig-restricted programs are tried first, §3.6).
 */
import type { Need, Program, Step2 } from './schema';

/* ----- getting up, getting about ----- */

/** Out of a seat and onto the ground, the way the seat faces (§2.7): a step forward of a leg off a chair or a sofa,
 *  a hop (a flight, with wings) down to its left off anything higher than 1.2 legs, as far out as the seat is high
 *  (a horse's back, whose neck is what is ahead of a rider); on the ground already, up from a crouch or from all
 *  fours (a held reach lets go). */
export const STAND_UP: Program = {
  v: 2,
  class: 'shared',
  verb: 'stand_up',
  roles: { self: { anchors: ['hip', 'foot'] } },
  steps: [
    {
      op: 'if',
      cond: { cmp: [{ y: 'self@base' }, '>', { v: 0.05, u: 'leg', of: 'self' }] },
      then: [
        {
          op: 'if',
          cond: { cmp: [{ y: 'self@base' }, '>', { v: 1.2, u: 'leg', of: 'self' }] },
          then: [
            {
              op: 'if',
              cond: { has: 'self', kind: 'wing' },
              then: [{ op: 'move', id: 'self', by: [{ y: 'self@base' }, 0, 0], style: 'fly' }],
              else: [{ op: 'move', id: 'self', by: [{ y: 'self@base' }, 0, 0], style: 'hop' }],
            },
          ],
          else: [{ op: 'move', id: 'self', by: [0, 0, { v: 1, u: 'leg', of: 'self' }], style: 'walk' }],
        },
      ],
      else: [{ op: 'reach', id: 'self', limb: 'mouth', back: true }],
    },
  ],
};

/** Go up to a thing (or the player) on foot, at a walk or a run: the speed scales with the legs (§7.5), and the
 *  gait clip turns with the distance gone. */
function goTo(verb: 'walk' | 'run'): Program {
  return {
    v: 2,
    class: 'shared',
    verb,
    roles: { self: { anchors: ['foot'] }, target: {} },
    pre: [{ standing: 'self' }],
    steps: [{ op: 'move', id: 'self', to: { rel: 'near', of: 'target', dist: 'touch' }, speed: verb, style: 'walk' }],
  };
}
export const WALK: Program = goTo('walk');
export const RUN: Program = goTo('run');

/** What gets about on its wings and not its feet: a winged bug (a butterfly, a moth, a bee). Birds and bats walk
 *  when told to walk; a person with wings (an angel, a fairy) walks too. */
export const FLIER: Need = { rig: ['bug'], kinds: ['wing'] };
/** A flier goes up to a thing on the wing, at a walk's or a run's pace (rig-restricted, so tried first, §3.6). */
function flyTo(verb: 'walk' | 'run'): Program {
  return {
    v: 2,
    class: 'shared',
    verb,
    roles: { self: FLIER, target: {} },
    pre: [{ standing: 'self' }],
    steps: [{ op: 'move', id: 'self', to: { rel: 'near', of: 'target', dist: 'touch' }, speed: verb, style: 'fly' }],
  };
}
export const FLY_WALK: Program = flyTo('walk');
export const FLY_RUN: Program = flyTo('run');

/** §10 example 6: rise 0.4 of its height over 1.2 s, flapping (wings) or arms up beside it, hover, and come down. */
export const FLOAT_UP: Program = {
  v: 2,
  class: 'shared',
  verb: 'float_up',
  roles: { self: { rig: ['biped'] } },
  steps: [
    {
      op: 'par',
      do: [
        { op: 'move', id: 'self', by: [0, { v: 0.4, u: 'h', of: 'self' }, 0], style: 'fly', dur: 1.2 },
        {
          op: 'if',
          cond: { has: 'self', kind: 'wing' },
          then: [{ op: 'anim', id: 'self', name: 'flap', times: 3 }],
          else: [{ op: 'anim', id: 'self', name: 'arms_up' }],
        },
        { op: 'effect', name: 'sparkle', id: 'self', dur: 1.6 },
      ],
    },
    { op: 'wait', dur: 1.2 },
    { op: 'move', id: 'self', by: [0, { v: -0.4, u: 'h', of: 'self' }, 0], style: 'fly', dur: 1.2 },
  ],
};

/* ----- gestures ----- */

/** A wave: the clip, whose arm angles don't depend on size (§10 example 8). */
export const WAVE: Program = {
  v: 2,
  class: 'shared',
  verb: 'wave',
  roles: { self: { rig: ['biped'] } },
  steps: [{ op: 'anim', id: 'self', name: 'wave' }],
};

/** One clap: both palms on a point 0.35 reach in front of the chest, and apart again. */
const clapOnce: Step2[] = [
  { op: 'reach', id: 'self', limb: 'hands', to: 'self@chest', off: [0, 0, { v: 0.35, u: 'reach', of: 'self' }], dur: 0.25 },
  { op: 'reach', id: 'self', limb: 'hands', back: true, dur: 0.15 },
];
/** Three claps (§10 example 8's reach, run there and back three times). */
export const CLAP: Program = {
  v: 2,
  class: 'shared',
  verb: 'clap',
  roles: { self: { rig: ['biped'] } },
  steps: [...clapOnce, ...clapOnce, ...clapOnce],
};

/** The right hand to the brow, or the temple where the brow is out of reach (a big head on short arms), held. */
export const SALUTE: Program = {
  v: 2,
  class: 'shared',
  verb: 'salute',
  roles: { self: { rig: ['biped'] } },
  steps: [
    { op: 'reach', id: 'self', limb: 'handR', to: 'self.brow', alt: ['self.templeR'], lean: true, hold: 1 },
    { op: 'reach', id: 'self', limb: 'handR', back: true },
  ],
};

/** The right palm on the face, held. */
export const FACEPALM: Program = {
  v: 2,
  class: 'shared',
  verb: 'facepalm',
  roles: { self: { rig: ['biped'] } },
  steps: [
    { op: 'reach', id: 'self', limb: 'handR', to: 'self.face', lean: true, hold: 1 },
    { op: 'reach', id: 'self', limb: 'handR', back: true },
  ],
};

/** Take the hat by its brim (brought down to the hand when the arm can't get up to it, §7.4), lift it and tip it
 *  forward, the hand going with it, and put it back on. */
export const TIP_HAT: Program = {
  v: 2,
  class: 'shared',
  verb: 'tip_hat',
  roles: { self: { rig: ['biped'], kinds: ['hat'] } },
  steps: [
    { op: 'reach', id: 'self', limb: 'handR', to: 'self%hat.grip', lean: true },
    { op: 'pose', id: 'self', part: 'self%hat', move: [0, { v: 0.3, u: 's', of: 'self%hat' }, 0], rot: [-18, 0, 0], dur: 0.4 },
    { op: 'reach', id: 'self', limb: 'handR', to: 'self%hat.grip', dur: 0.2, hold: 0.6 },
    { op: 'pose', id: 'self', part: 'self%hat', move: [0, 0, 0], rot: [0, 0, 0], dur: 0.4 },
    { op: 'reach', id: 'self', limb: 'handR', back: true },
  ],
};

/** A bow: a person's from the waist, a quadruped's play bow (chest down between its front legs, rump up). Both are
 *  clips, whose angles don't depend on size. */
export const BOW: Program = {
  v: 2,
  class: 'shared',
  verb: 'bow',
  roles: { self: { rig: ['biped', 'quad'] } },
  steps: [{ op: 'anim', id: 'self', name: 'bow' }],
};

/** A person's dance: the dance clip twice through, and a spin. */
export const DANCE: Program = {
  v: 2,
  class: 'shared',
  verb: 'dance',
  roles: { self: { rig: ['biped'] } },
  pre: [{ standing: 'self' }],
  steps: [
    { op: 'anim', id: 'self', name: 'dance', times: 2 },
    { op: 'anim', id: 'self', name: 'spin' },
  ],
};

/** A quadruped's dance: hops with its tail going, and a spin. */
export const DANCE_QUAD: Program = {
  v: 2,
  class: 'shared',
  verb: 'dance',
  roles: { self: { rig: ['quad'] } },
  steps: [
    {
      op: 'par',
      do: [
        { op: 'anim', id: 'self', name: 'hop', times: 3 },
        { op: 'anim', id: 'self', name: 'wag', times: 1 },
      ],
    },
    { op: 'anim', id: 'self', name: 'spin' },
  ],
};

/** Anything else on feet dances with the whole body, which needs no clip (§7.3): hops, a spin, a wobble. */
export const DANCE_ANY: Program = {
  v: 2,
  class: 'shared',
  verb: 'dance',
  roles: { self: { anchors: ['foot'] } },
  steps: [
    { op: 'anim', id: 'self', name: 'hop', times: 2 },
    { op: 'anim', id: 'self', name: 'spin' },
    { op: 'anim', id: 'self', name: 'wobble' },
    { op: 'anim', id: 'self', name: 'hop', times: 2 },
  ],
};

/* ----- with another body ----- */

/** A handshake: step up to the other, face each other, hold the right hand out at elbow height, and the other
 *  takes it; held, and both let go. */
export const HANDSHAKE: Program = {
  v: 2,
  class: 'shared',
  verb: 'handshake',
  roles: { self: { rig: ['biped'] }, other: { anchors: ['hand:r', 'chest'] } },
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'other@chest',
      do: [
        { op: 'set', id: 'other', face: 'self' },
        // the taller one holds a hand out where the shorter one's would be, bending to it if it must
        {
          op: 'if',
          cond: { cmp: [{ v: 1, u: 'h', of: 'self' }, '>', { v: 1, u: 'h', of: 'other' }] },
          then: [{ op: 'reach', id: 'self', limb: 'handR', to: 'other@chest', off: [0, { v: -0.12, u: 'h', of: 'other' }, { v: -0.6, u: 'reach', of: 'other' }], lean: true, dur: 0.4 }],
          else: [{ op: 'reach', id: 'self', limb: 'handR', to: 'self@chest', off: [{ v: -0.15, u: 'reach', of: 'self' }, { v: -0.12, u: 'h', of: 'self' }, { v: 0.6, u: 'reach', of: 'self' }], dur: 0.4 }],
        },
        { op: 'reach', id: 'other', limb: 'handR', to: 'self@hand:r', lean: true, dur: 0.4, hold: 0.8 },
        {
          op: 'par',
          do: [
            { op: 'reach', id: 'self', limb: 'handR', back: true },
            { op: 'reach', id: 'other', limb: 'handR', back: true },
          ],
        },
      ],
      else: [{ op: 'anim', id: 'self', name: 'wave' }],
    },
  ],
};

/** A hug: step up to the other's chest and put both arms round it, a palm each side (§3.5); a person hugs back. */
export const HUG: Program = {
  v: 2,
  class: 'shared',
  verb: 'hug',
  roles: { self: { rig: ['biped'] }, other: { anchors: ['chest'] } },
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'other@chest',
      as: 'c',
      do: [
        {
          op: 'par',
          do: [
            { op: 'reach', id: 'self', limb: 'hands', to: 'c', lean: true, hold: 1.2 },
            {
              op: 'if',
              cond: { all: [{ has: 'other', anchor: 'hand:l' }, { has: 'other', anchor: 'hand:r' }] },
              then: [{ op: 'reach', id: 'other', limb: 'hands', to: 'self@chest', lean: true, hold: 1.2 }],
            },
          ],
        },
        {
          op: 'par',
          do: [
            { op: 'reach', id: 'self', limb: 'hands', back: true },
            { op: 'reach', id: 'other', limb: 'hands', back: true },
          ],
        },
      ],
      else: [{ op: 'anim', id: 'self', name: 'shrug' }],
    },
  ],
};

/** The body verbs, in the order they are registered (a verb's rig-restricted programs win whatever the order). */
export const BODY_VERBS: readonly Program[] = [STAND_UP, WALK, RUN, FLY_WALK, FLY_RUN, FLOAT_UP, WAVE, CLAP, SALUTE, FACEPALM, TIP_HAT, HANDSHAKE, HUG, BOW, DANCE, DANCE_QUAD, DANCE_ANY];
