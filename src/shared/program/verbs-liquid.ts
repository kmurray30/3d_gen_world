/**
 * Fire and water by hand (universal rules 13 and 14): `ignite` holds a lit flame to a thing until it catches (the
 * kernel's flame heat does the lighting, sim/kernel.ts), `fill` fills a liquid container at a water source, `pour`
 * pours it onto a thing (a fire goes out with steam, a person gets soaked, a plant is watered) or out on the ground
 * (a puddle), and `empty` pours it out. An empty container cannot pour: `pour` needs `{filled: item}`, which the
 * planner makes hold by filling it at the nearest water first (engine/plan.ts), and a full one is empty after.
 * Generic over every liquid container (sim/liquids.ts): a bucket, a cup, a bottle, a watering can, a kettle.
 */
import type { Cond, Len, Need, Program, Step2 } from './schema';

const reach = (v: number, of = 'self'): Len => ({ v, u: 'reach', of });
const holding = (item: string): Cond => ({ held: item, by: 'self' });
const wide = (item: string): Cond => ({ cmp: [{ v: 1, u: 'w', of: item }, '>', { v: 1, u: 'w', of: 'self@chest' }] });
const HOLDER: Need = { anchors: ['hand:l', 'hand:r', 'chest'] };
/** A liquid container: holdable, with a rim, not something that burns or lives. */
export const VESSEL: Need = { flags: ['container', 'holdable'], not: ['flammable', 'alive'], anchors: ['mouth'] };
/** How long a flame is held to a thing at most before giving up (s): paper catches in about 1, a sofa in 5, a
 *  house wall in about 20 (sim/materials.ts). */
export const IGNITE_HOLD_S = 8;

/** The vessel out in front, raised (both arms for one wider than the chest). */
const RAISE: Step2 = {
  op: 'if',
  cond: wide('item'),
  then: [{ op: 'reach', id: 'self', limb: 'hands', to: 'self@chest', off: [0, reach(0.2), reach(0.4)], dur: 0.3 }],
  else: [{ op: 'reach', id: 'self', limb: 'handR', to: 'self@chest', off: [0, reach(0.3), reach(0.7)], dur: 0.3 }],
};
const UNTIP: Step2[] = [
  { op: 'pose', id: 'self', part: 'self@hand:r', rot: [0, 0, 0], dur: 0.3 },
  { op: 'reach', id: 'self', limb: 'hands', back: true },
];
/** It is empty now: the level goes, the rules hide the water drawn in it (sim/liquids.ts showFill). */
const EMPTIED: Step2 = { op: 'set', id: 'item', state: { fill: 0 } };

/** Hold a lit flame to a thing until it catches: the hand goes to it, low by half the tool's height so its flame
 *  (held flame up, figure/hold.ts) is what touches, and holds there while the kernel heats it, up to IGNITE_HOLD_S;
 *  a flame that is not lit lights nothing. */
export const IGNITE: Program = {
  v: 2,
  class: 'shared',
  verb: 'ignite',
  roles: { self: HOLDER, target: {}, tool: { flags: ['holdable'], kinds: ['flame'] } },
  pre: [holding('tool')],
  steps: [
    {
      op: 'if',
      cond: { lit: 'tool' },
      then: [
        {
          op: 'use',
          id: 'self',
          at: 'target@base',
          do: [
            // the hand goes under the point by about the flame's height above it, so the flame is what touches
            { op: 'reach', id: 'self', limb: 'handR', to: 'target', off: [0, { v: -0.8, u: 'h', of: 'tool' }, 0], lean: true, dur: 0.5 },
            { op: 'wait', dur: IGNITE_HOLD_S, until: { any: [{ state: 'target', key: 'on_fire', eq: true }, { lit: 'target' }] } },
            { op: 'reach', id: 'self', limb: 'handR', back: true },
          ],
        },
      ],
      else: [{ op: 'say', id: 'self', text: "It's not lit!", dur: 1.2 }],
    },
  ],
};

/** Fill a vessel at a water source: dip its rim to the water, glug, full (a drip from it after). Not water: they
 *  say so. */
export const FILL: Program = {
  v: 2,
  class: 'shared',
  verb: 'fill',
  roles: { self: HOLDER, item: VESSEL, source: {} },
  pre: [holding('item')],
  steps: [
    {
      op: 'if',
      cond: { water: 'source' },
      then: [
        {
          op: 'use',
          id: 'self',
          at: 'source@base',
          do: [
            { op: 'reach', id: 'self', limb: 'handR', to: 'source', bring: 'item@mouth', lean: true, dur: 0.5 },
            { op: 'par', do: [{ op: 'effect', name: 'drip', id: 'item', dur: 1.4 }, { op: 'say', id: 'self', text: 'Glug glug glug...', dur: 1.2 }] },
            { op: 'set', id: 'item', state: { fill: 1 } },
            { op: 'reach', id: 'self', limb: 'handR', back: true },
            { op: 'par', do: [{ op: 'effect', name: 'drip', id: 'item', dur: 1.5 }, { op: 'say', id: 'self', text: 'Full!', dur: 0.8 }] },
          ],
        },
      ],
      else: [{ op: 'say', id: 'self', text: "There's no water in that!", dur: 1.4 }],
    },
  ],
};

/** Pour a vessel onto a thing: raised and tipped over it, the water falls onto it (a wet source the kernel reads:
 *  a fire goes out with steam), and the vessel is empty. A person is soaked and says so; a plant perks up. */
export const POUR_ON: Program = {
  v: 2,
  class: 'shared',
  verb: 'pour',
  roles: { self: HOLDER, item: VESSEL, target: {} },
  pre: [holding('item'), { filled: 'item' }],
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'target@base',
      do: [
        RAISE,
        {
          op: 'par',
          do: [
            { op: 'pose', id: 'self', part: 'self@hand:r', rot: [-75, 0, 0], dur: 0.35 },
            { op: 'effect', name: 'pour', id: 'target', dur: 1.6 },
            { op: 'effect', name: 'drip', id: 'item', dur: 1.6 },
            { op: 'say', id: 'self', text: 'Splish splash!', dur: 1.2 },
          ],
        },
        EMPTIED,
        {
          op: 'if',
          cond: { all: [{ has: 'target', flag: 'alive' }, { has: 'target', anchor: 'mouth' }] },
          then: [{ op: 'par', do: [{ op: 'anim', id: 'target', name: 'shake' }, { op: 'set', id: 'target', expression: 'angry' }, { op: 'say', id: 'target', text: "Hey! I'm soaked!", dur: 1.6 }] }],
        },
        { op: 'if', cond: { mat: 'target', is: 'plant' }, then: [{ op: 'par', do: [{ op: 'effect', name: 'sparkle', id: 'target', dur: 1.2 }, { op: 'set', id: 'target', state: { watered: true } }] }] },
        ...UNTIP,
      ],
    },
  ],
};

/** Pour a vessel out on the ground in front: a puddle where it lands, and the vessel is empty. */
function pourOut(verb: string): Program {
  return {
    v: 2,
    class: 'shared',
    verb,
    roles: { self: HOLDER, item: VESSEL },
    pre: [holding('item'), { filled: 'item' }],
    steps: [
      RAISE,
      {
        op: 'par',
        do: [
          { op: 'pose', id: 'self', part: 'self@hand:r', rot: [-90, 0, 0], dur: 0.35 },
          { op: 'spawn', ref: 'spill', word: 'puddle', at: { rel: 'front', of: 'self', dist: 'close', height: 'ground' }, scale: 0.4 },
          { op: 'effect', name: 'drip', id: 'item', dur: 1.4 },
          { op: 'say', id: 'self', text: 'Glug glug...', dur: 1 },
        ],
      },
      { op: 'effect', name: 'pour', id: 'spill', dur: 1.2 },
      EMPTIED,
      ...UNTIP,
    ],
  };
}
export const POUR_OUT: Program = pourOut('pour');
export const EMPTY: Program = pourOut('empty');

export const LIQUID_VERBS: readonly Program[] = [IGNITE, FILL, POUR_ON, POUR_OUT, EMPTY];
