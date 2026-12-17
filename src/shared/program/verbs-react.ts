/**
 * Shared reaction verbs: how a body takes it when someone does something mean to it (the mischief buttons,
 * program/mischief.ts, and anything else that wants a victim to react). Each `self` is the one reacting; `target`,
 * where there is one, is who they react to (usually the player). Registered by library.ts.
 *
 *  - gag: a hand to the mouth, a heave or two, a sick face;
 *  - cower: shrink back, scared, hands up by the face;
 *  - hands_up: both arms up, scared;
 *  - avoid: get well away from `target` at a run and glare back from there. A command's touch keeps idle life off
 *    a thing for a while (idle.ts), so they stay away that long, deterministically;
 *  - recoil: anything alive jumps back from `target` its own way: hop on feet, fly on wings, else a shudder;
 *  - slap_back: march up to `target`, furious, and slap them across the head (getting someone back for a prank);
 *  - the pranks (smack_butt, wedgie, wet_willy, fart_at, moon, flip_off, ...): one verb per direct mischief, `self`
 *    doing it to `target`. A typed command calls them; what they do is the evil button's own steps
 *    (program/mischief.ts `prankSteps`, which the call runs in place of the stand-in steps here), so a typed "smack
 *    her ass" plays exactly what the button does, children never included.
 *
 * What they say is the caller's (a line picked for the joke); these are the body. `avoid` and `recoil` take an
 * entity as `target`; mischief.ts writes the same moves with the player named directly, since the player is no
 * entity unless a body stands in for them.
 */
import type { Program } from './schema';
import { DIRECT_MISCHIEF } from './mischief';

const PERSON = { rig: ['biped' as const] };

/** A hand to the mouth, a heave, a shake of the head, and the hand back down. */
export const GAG: Program = {
  v: 2,
  class: 'shared',
  verb: 'gag',
  roles: { self: PERSON },
  steps: [
    {
      op: 'par',
      do: [
        { op: 'set', id: 'self', expression: 'sad' },
        { op: 'reach', id: 'self', limb: 'handR', to: 'self@mouth', hold: 1.4 },
        { op: 'anim', id: 'self', name: 'bounce', times: 2, delay: 0.3 },
      ],
    },
    { op: 'par', do: [{ op: 'reach', id: 'self', limb: 'handR', back: true }, { op: 'anim', id: 'self', name: 'shake_head' }] },
  ],
};

/** Shrink back, scared, hands up by the face. */
export const COWER: Program = {
  v: 2,
  class: 'shared',
  verb: 'cower',
  roles: { self: PERSON },
  steps: [
    { op: 'par', do: [{ op: 'set', id: 'self', expression: 'scared' }, { op: 'anim', id: 'self', name: 'scared' }] },
  ],
};

/** Arms up, scared ("don't shoot!"); whoever calls it backs them off. */
export const HANDS_UP: Program = {
  v: 2,
  class: 'shared',
  verb: 'hands_up',
  roles: { self: PERSON },
  steps: [{ op: 'par', do: [{ op: 'set', id: 'self', expression: 'scared' }, { op: 'anim', id: 'self', name: 'arms_up', times: 2 }] }],
};

/** Off and well away from `target` at a run, then turn and glare back. */
export const AVOID: Program = {
  v: 2,
  class: 'shared',
  verb: 'avoid',
  roles: { self: { anchors: ['foot'] }, target: {} },
  steps: [
    {
      op: 'if',
      cond: { has: 'self', kind: 'wing' },
      then: [{ op: 'move', id: 'self', to: { rel: 'away', of: 'target', dist: 'far' }, speed: 'run', style: 'fly' }],
      else: [{ op: 'move', id: 'self', to: { rel: 'away', of: 'target', dist: 'far' }, speed: 'run', style: 'walk' }],
    },
    { op: 'set', id: 'self', face: 'target', expression: 'angry' },
  ],
};

/** Jump back from `target`: a hop on feet, a flutter on wings, else a shudder where it is. */
export const RECOIL: Program = {
  v: 2,
  class: 'shared',
  verb: 'recoil',
  roles: { self: { flags: ['alive'] }, target: {} },
  steps: [
    {
      op: 'if',
      cond: { has: 'self', kind: 'wing' },
      then: [{ op: 'move', id: 'self', to: { rel: 'away', of: 'target', dist: 'near' }, speed: 'run', style: 'fly' }],
      else: [
        {
          op: 'if',
          cond: { has: 'self', anchor: 'foot' },
          then: [{ op: 'move', id: 'self', to: { rel: 'away', of: 'target', dist: 'near' }, speed: 'run', style: 'hop' }],
          else: [{ op: 'anim', id: 'self', name: 'shake', times: 2 }],
        },
      ],
    },
  ],
};

/** Furious, march up to `target` and slap them across the head, and the hand back down. */
export const SLAP_BACK: Program = {
  v: 2,
  class: 'shared',
  verb: 'slap_back',
  roles: { self: { rig: ['biped'], anchors: ['foot'] }, target: {} },
  steps: [
    { op: 'set', id: 'self', face: 'target', expression: 'angry' },
    { op: 'move', id: 'self', to: { rel: 'near', of: 'target', dist: 'close' }, speed: 'run', style: 'walk' },
    { op: 'reach', id: 'self', limb: 'handR', to: 'target@head', alt: ['target'], dur: 0.18, hold: 0.25 },
    { op: 'par', do: [{ op: 'reach', id: 'self', limb: 'handR', back: true, dur: 0.3 }, { op: 'anim', id: 'target', name: 'shake' }] },
  ],
};

/** One verb per direct mischief (`call smack_butt {self, target}`). The steps here only stand in: a call runs the
 *  mischief's own (engine/subscript.ts asks `prankSteps`). */
export const PRANK_VERBS: readonly Program[] = DIRECT_MISCHIEF.map(
  (d): Program => ({
    v: 2,
    class: 'shared',
    verb: d.verb,
    roles: { self: {}, target: { flags: ['alive'] } },
    steps: [{ op: 'anim', id: 'self', name: 'point' }],
  }),
);

export const REACT_VERBS: readonly Program[] = [GAG, COWER, HANDS_UP, AVOID, RECOIL, SLAP_BACK, ...PRANK_VERBS];
