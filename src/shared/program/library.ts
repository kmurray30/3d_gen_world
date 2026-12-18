/**
 * The shared verb library (design §3.6, §10): the built-in shared programs `call` reaches and offers (§2.6) are
 * made of. 1b ships the stub verbs, sit, open and close, pick up and eat (a quadruped's rung before a person's),
 * and the toaster's two verbs, insert and toast, which any thing with slots and a slider has; the 1d library fills
 * in the rest. Every engine starts with these in `engine.programs`.
 *
 * They are the worked examples' programs (§10 examples 1 to 4 and 12), with three changes. A reach holds its pose
 * until the next reach or `back` (engine/ik.ts), so every verb lets go where a person would: a person who bites a
 * thing too big to hold straightens up after the bite. `close` is `open` run to 0. And `pick_up` takes a thing
 * with no grip anchor (a slice of bread, an apple) by its top. Picking a thing up with both hands keeps them on
 * it: the arms carry it at the chest until a later reach moves them.
 */
import type { Program } from './schema';
import { BODY_VERBS } from './verbs-body';
import { THING_VERBS } from './verbs-things';
import { PLAY_VERBS } from './verbs-play';
import { REACT_VERBS } from './verbs-react';
import { LIQUID_VERBS } from './verbs-liquid';

/* ----- §10 example 1: the toaster's verbs (shared, so any slotted thing with a slider has them) ----- */

/** Put a thing in the first free slot it fits (or one unit of it); too big, it hops onto the slotted thing and
 *  bounces off when it is no more than three of its heights tall. */
export const INSERT: Program = {
  v: 2,
  class: 'shared',
  verb: 'insert',
  roles: { self: { anchors: ['slot'] }, item: {} },
  steps: [
    {
      op: 'if',
      cond: { free: 'self@slot' },
      then: [
        {
          op: 'if',
          cond: { fits: 'item', into: 'self@slot', unit: true },
          then: [{ op: 'attach', id: 'item', to: 'self', where: 'self@slot', unit: true }],
          else: [
            {
              op: 'if',
              cond: { cmp: [{ v: 1, u: 'h', of: 'item' }, '<=', { v: 3, u: 'h', of: 'self' }] },
              then: [
                { op: 'move', id: 'item', to: { anchor: 'self@top' }, style: 'hop' },
                { op: 'anim', id: 'item', name: 'bounce' },
                { op: 'move', id: 'item', to: { rel: 'front', of: 'self', dist: 'touch' }, style: 'hop' },
              ],
            },
            { op: 'say', id: 'self', text: "Won't fit!" },
          ],
        },
      ],
      else: [{ op: 'say', id: 'self', text: 'Full!' }],
    },
  ],
};

/** Put a thing inside (a microwave, a refrigerator, a parcel): the door or flap opens first and shuts after (left
 *  open behind a living thing: shutting it in is the player's own act); one too big for the space inside won't go
 *  in, and only one thing at a time fits. */
export const INSERT_INSIDE_DOOR: Program = {
  v: 2,
  class: 'shared',
  verb: 'insert',
  roles: { self: { anchors: ['inside', 'hinge'] }, item: {} },
  steps: [
    { op: 'pick', as: 'door', from: 'self@hinge', by: 'primary' },
    {
      op: 'if',
      cond: { free: 'self@inside' },
      then: [
        {
          op: 'if',
          cond: { fits: 'item', into: 'self@inside', unit: true },
          then: [
            { op: 'operate', id: 'self', part: 'door', to: 1, dur: 0.4 },
            { op: 'attach', id: 'item', to: 'self', where: 'self@inside', unit: true },
            { op: 'wait', dur: 0.3 },
            // a living thing is not shut in for you: shutting it is the next act, a race against its escape
            // (engine/contain.ts)
            { op: 'if', cond: { has: 'item', flag: 'alive' }, then: [], else: [{ op: 'operate', id: 'self', part: 'door', to: 0, dur: 0.4 }] },
          ],
          else: [{ op: 'say', id: 'self', text: "Won't fit!" }],
        },
      ],
      else: [{ op: 'say', id: 'self', text: 'Full!' }],
    },
  ],
};
/** The same with nothing to open first. */
export const INSERT_INSIDE: Program = {
  v: 2,
  class: 'shared',
  verb: 'insert',
  roles: { self: { anchors: ['inside'] }, item: {} },
  steps: [
    {
      op: 'if',
      cond: { free: 'self@inside' },
      then: [{ op: 'if', cond: { fits: 'item', into: 'self@inside', unit: true }, then: [{ op: 'attach', id: 'item', to: 'self', where: 'self@inside', unit: true }], else: [{ op: 'say', id: 'self', text: "Won't fit!" }] }],
      else: [{ op: 'say', id: 'self', text: 'Full!' }],
    },
  ],
};
/** Drop a thing into an open-topped container (a bucket, a cup, a box): it goes in when it is no bigger than the
 *  container is wide and deep, and the container is no tall narrow bottle; it comes to rest at the bottom, and a
 *  lid opens first. */
export const INSERT_INTO: Program = {
  v: 2,
  class: 'shared',
  verb: 'insert',
  roles: { self: { flags: ['container'], not: ['alive'], anchors: ['mouth'] }, item: {} },
  steps: [
    {
      op: 'if',
      cond: {
        all: [
          { cmp: [{ v: 1, u: 's', of: 'item' }, '<=', { v: 1, u: 'w', of: 'self' }] },
          { cmp: [{ v: 1, u: 's', of: 'item' }, '<=', { v: 1, u: 'd', of: 'self' }] },
          { any: [{ cmp: [{ v: 1, u: 'h', of: 'self' }, '<=', { v: 2.5, u: 'w', of: 'self' }] }, { cmp: [{ v: 1, u: 'h', of: 'self' }, '<=', { v: 2.5, u: 'd', of: 'self' }] }] },
        ],
      },
      then: [
        { op: 'if', cond: { has: 'self', anchor: 'hinge' }, then: [{ op: 'operate', id: 'self', part: 'self@hinge', to: 1, dur: 0.3 }] },
        { op: 'move', id: 'item', to: { anchor: 'self@mouth' }, style: 'hop' },
        { op: 'attach', id: 'item', to: 'self', where: 'self@base' },
      ],
      else: [{ op: 'say', id: 'self', text: "Won't fit!" }],
    },
  ],
};

/** Work the slider down, wait while the slots heat, and let it up: whatever is in the slots hops. */
export const TOAST: Program = {
  v: 2,
  class: 'shared',
  verb: 'toast',
  roles: { self: { anchors: ['slot', 'slider'] } },
  steps: [
    { op: 'operate', id: 'self', part: 'self@slider', to: 1 },
    { op: 'say', id: 'self', text: 'Tick tick tick...', dur: 2.5 },
    { op: 'wait', dur: 3 },
    { op: 'operate', id: 'self', part: 'self@slider', to: 0 },
    {
      op: 'par',
      do: [
        { op: 'anim', id: 'self@slot', name: 'hop' },
        { op: 'say', id: 'self', text: 'Ding!', dur: 1.5 },
      ],
    },
  ],
};

/* ----- §10 example 2: sit ----- */

/** Take a free seat: hop up to one higher than 1.2 legs (fly, with wings), then sit in it. */
export const SIT: Program = {
  v: 2,
  class: 'shared',
  verb: 'sit',
  roles: { self: { anchors: ['hip', 'foot'] }, target: { anchors: ['seat'] } },
  pre: [{ not: { mounted: 'self' } }],
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'target@seat',
      as: 's',
      do: [
        {
          op: 'if',
          cond: { cmp: [{ y: 's' }, '>', { v: 1.2, u: 'leg', of: 'self' }] },
          then: [
            {
              op: 'if',
              cond: { has: 'self', kind: 'wing' },
              then: [{ op: 'move', id: 'self', to: { anchor: 's' }, style: 'fly' }],
              else: [{ op: 'move', id: 'self', to: { anchor: 's' }, style: 'hop' }],
            },
          ],
        },
        { op: 'attach', id: 'self', to: 'target', where: 's' },
      ],
      else: [{ op: 'say', id: 'self', text: 'No room.' }],
    },
  ],
};

/* ----- §10 example 3: eat (the quadruped's rung first, §3.6) ----- */

/** A quadruped walks up, bows to the food and takes it in its mouth (a holdable thing) or bites it. */
export const EAT_QUAD: Program = {
  v: 2,
  class: 'shared',
  verb: 'eat',
  roles: { self: { rig: ['quad'], anchors: ['mouth'] }, item: { flags: ['edible'] } },
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'item@base',
      as: 'b',
      do: [
        { op: 'reach', id: 'self', limb: 'mouth', to: 'b', lean: true, hold: 0.4 },
        {
          op: 'if',
          cond: { has: 'item', flag: 'holdable' },
          then: [
            { op: 'attach', id: 'item', to: 'self', where: 'self@mouth' },
            { op: 'remove', id: 'item', how: 'pop' },
          ],
          else: [
            { op: 'say', id: 'self', text: 'Munch!', dur: 1 },
            { op: 'set', id: 'item', state: { bitten: true } },
          ],
        },
        { op: 'reach', id: 'self', limb: 'mouth', back: true },
      ],
    },
  ],
};

/** A person picks up food they can lift and eats it: a slice in one hand goes to the mouth and is gone; one held in
 *  both arms (a watermelon) is raised to the face for a bite. Food too heavy to lift, they get down to: a crouch
 *  and stoop, or onto all fours when that is not low enough (§7.4). */
export const EAT: Program = {
  v: 2,
  class: 'shared',
  verb: 'eat',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'mouth'] }, item: { flags: ['edible'] } },
  steps: [
    {
      op: 'if',
      cond: { liftable: 'item', by: 'self' },
      then: [
        { op: 'call', verb: 'pick_up', roles: { self: 'self', item: 'item' } },
        {
          op: 'if',
          cond: { held: 'item', by: 'self' },
          then: [
            {
              op: 'if',
              cond: { cmp: [{ v: 1, u: 'w', of: 'item' }, '>', { v: 1, u: 'w', of: 'self@chest' }] },
              then: [
                // in both arms: up to the face for a bite, and back down
                {
                  op: 'par',
                  do: [
                    { op: 'reach', id: 'self', limb: 'hands', to: 'self@mouth', off: [0, { v: -0.3, u: 'h', of: 'item' }, { v: 0.5, u: 'd', of: 'item' }], dur: 0.5 },
                    { op: 'attach', id: 'item', to: 'self', where: 'self@mouth', delay: 0.3 },
                  ],
                },
                { op: 'say', id: 'self', text: 'Nom!', dur: 1 },
                { op: 'set', id: 'item', state: { bitten: true } },
                { op: 'attach', id: 'item', to: 'self', where: 'self@chest' },
                { op: 'reach', id: 'self', limb: 'hands', to: 'item' },
              ],
              else: [
                { op: 'reach', id: 'self', limb: 'handR', to: 'self@mouth', bring: 'item', hold: 0.6 },
                { op: 'say', id: 'self', text: 'Nom nom!', dur: 1.2 },
                { op: 'remove', id: 'item', how: 'pop' },
                { op: 'reach', id: 'self', limb: 'handR', back: true },
              ],
            },
          ],
        },
      ],
      else: [
        {
          op: 'use',
          id: 'self',
          at: 'item@top',
          as: 't',
          do: [
            { op: 'reach', id: 'self', limb: 'mouth', to: 't', lean: true, hold: 0.5 },
            { op: 'say', id: 'self', text: 'Nom!', dur: 1 },
            { op: 'set', id: 'item', state: { bitten: true } },
            // the bite done, they get up again
            { op: 'reach', id: 'self', limb: 'mouth', back: true },
          ],
        },
      ],
    },
  ],
};

/* ----- §10 example 4: open, and close ----- */

/** Open or close by the primary grip (a door before a lid before a drawer...), the hand following it, stooping to
 *  one low down. */
function openClose(verb: 'open' | 'close', to: 0 | 1): Program {
  return {
    v: 2,
    class: 'shared',
    verb,
    roles: { self: { anchors: ['hand:r'] }, target: { anchors: ['grip'], flags: ['openable'] } },
    steps: [
      { op: 'pick', as: 'g', from: 'target@grip', by: 'primary', to: 'self' },
      {
        op: 'use',
        id: 'self',
        at: 'g',
        do: [
          // stooping to a grip low down (a box's lid, a drawer, a car's door handle), as pick_up does
          { op: 'reach', id: 'self', limb: 'handR', to: 'g', lean: true },
          {
            op: 'par',
            do: [
              { op: 'operate', id: 'target', part: 'g', to, dur: 0.6, screens: true },
              { op: 'reach', id: 'self', limb: 'handR', to: 'g', follow: true, dur: 0.6 },
            ],
          },
          { op: 'reach', id: 'self', limb: 'handR', back: true },
        ],
      },
    ],
  };
}
export const OPEN: Program = openClose('open', 1);
export const CLOSE: Program = openClose('close', 0);

/* ----- §10 example 12: pick up ----- */

/** Take the item at `at`: one wider than the chest in both hands, held there; else in the right hand. */
function takeAt(at: string): Program['steps'][number] {
  return {
    op: 'use',
    id: 'self',
    at,
    as: 'g',
    do: [
      {
        op: 'if',
        cond: { cmp: [{ v: 1, u: 'w', of: 'item' }, '>', { v: 1, u: 'w', of: 'self@chest' }] },
        then: [
          { op: 'reach', id: 'self', limb: 'hands', to: 'g', lean: true },
          { op: 'attach', id: 'item', to: 'self', where: 'self@chest' },
          // carried in both arms: they straighten up with it, and the hands settle on it at the chest
          { op: 'reach', id: 'self', limb: 'hands', back: true, dur: 0.3 },
          { op: 'reach', id: 'self', limb: 'hands', to: 'g', dur: 0.3 },
        ],
        else: [
          { op: 'reach', id: 'self', limb: 'handR', to: 'g', lean: true },
          { op: 'attach', id: 'item', to: 'self', where: 'self@hand:r' },
          { op: 'reach', id: 'self', limb: 'handR', back: true },
        ],
      },
    ],
  };
}

/** Pick a holdable thing up by its grip (a thing with no handle has its centre grip, §1.4), when it is light
 *  enough (LIFT_SHARE of the lifter's own mass); too heavy, they get hold of it, strain and let go. */
export const PICK_UP: Program = {
  v: 2,
  class: 'shared',
  verb: 'pick_up',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest'] }, item: { flags: ['holdable'] } },
  // on their feet, with what they take out of something closed got at, and a hand free for it (engine/plan.ts)
  pre: [{ standing: 'self' }, { loose: 'item' }, { handfree: 'self', for: 'item' }],
  steps: [
    {
      op: 'if',
      cond: { liftable: 'item', by: 'self' },
      then: [{ op: 'if', cond: { has: 'item', anchor: 'grip' }, then: [takeAt('item@grip')], else: [takeAt('item@top')] }],
      else: [
        { op: 'reach', id: 'self', limb: 'hands', to: 'item', lean: true, hold: 0.8 },
        { op: 'say', id: 'self', text: 'Oof! Too heavy.', dur: 1.2 },
        { op: 'reach', id: 'self', limb: 'hands', back: true },
      ],
    },
  ],
};

/** The whole library, in the order it is registered: a verb's rig-restricted programs win over general ones
 *  whatever the order (ProgramLibrary.candidates), so the quadruped's eat is tried before the person's. */
export const LIBRARY: readonly Program[] = [SIT, OPEN, CLOSE, PICK_UP, EAT_QUAD, EAT, INSERT, INSERT_INSIDE_DOOR, INSERT_INSIDE, INSERT_INTO, TOAST, ...BODY_VERBS, ...THING_VERBS, ...PLAY_VERBS, ...REACT_VERBS, ...LIQUID_VERBS];
