/**
 * The 1d shared verbs a body does with things (design §8.4): ride, mount, dismount, melt, operate, press, toggle,
 * switch, pull, turn, put_down, drop, carry, give, throw, catch, fetch, drink, push, roll, extinguish, whirl and
 * strike.
 * Registered by library.ts.
 *
 * Several verbs have more than one program, one per shape of thing: `operate` works a switch and its light together,
 * else a hinge, else a slider, else a spinner, else a light; `drink` is a person's sip from a cup or a quadruped's lap at a puddle; `extinguish` takes
 * a tool when it is given one. A `call` (or a test) gets the first program whose needs its roles meet (§3.6), so a
 * program a role does not fit is simply passed over, and a role a program does not declare (an extinguish with no
 * tool) picks the program that has no such role.
 *
 * Distances are measures of the bodies involved (§3.1), never metres, so a fairy rides a horse the same way a man
 * does and a giant pushes a car farther than a boy.
 */
import type { Cond, Len, Need, Program, Step2 } from './schema';

/* ----- small builders ----- */

const leg = (v: number, of = 'self'): Len => ({ v, u: 'leg', of });
const reach = (v: number, of = 'self'): Len => ({ v, u: 'reach', of });
/** A thing wider than the holder's chest is carried in both arms at the chest (§10 example 12). */
const wide = (item: string, by = 'self'): Cond => ({ cmp: [{ v: 1, u: 'w', of: item }, '>', { v: 1, u: 'w', of: `${by}@chest` }] });
/** The precondition that they hold the item: the planner picks it up first (engine/plan.ts), freeing a hand for it
 *  and opening what it is shut in; too heavy or not there, they say so and the verb is not done. */
const holding = (item: string): Cond => ({ held: item, by: 'self' });
/** A person's hands, chest and mouth: what picking up, carrying and drinking need (pick_up's own needs, §4.4). */
const HOLDER = { anchors: ['hand:l', 'hand:r', 'chest'] };

/* ----- mount, ride, dismount ----- */

/** Get onto a place on the mount: hop (or fly, with wings) up to it when it is higher than 1.2 legs, or always
 *  onto a standing deck, then stay on it. */
function getOn(place: string, hopAlways: boolean): Step2 {
  const up: Step2 = {
    op: 'if',
    cond: { has: 'self', kind: 'wing' },
    then: [{ op: 'move', id: 'self', to: { anchor: 's' }, style: 'fly' }],
    else: [{ op: 'move', id: 'self', to: { anchor: 's' }, style: 'hop' }],
  };
  return {
    op: 'use',
    id: 'self',
    at: place,
    as: 's',
    do: [hopAlways ? up : { op: 'if', cond: { cmp: [{ y: 's' }, '>', leg(1.2)] }, then: [up] }, { op: 'attach', id: 'self', to: 'target', where: 's' }],
    else: [{ op: 'say', id: 'self', text: 'No room.' }],
  };
}
/** What the mount offers: a seat (a horse's back, a car's driving seat), else a deck to stand on (a scooter). */
const MOUNT_STEPS: Step2[] = [
  {
    op: 'if',
    cond: { has: 'target', anchor: 'seat' },
    then: [getOn('target@seat', false)],
    else: [{ op: 'if', cond: { has: 'target', anchor: 'stand' }, then: [getOn('target@stand', true)], else: [{ op: 'say', id: 'self', text: 'Nowhere to get on.' }] }],
  },
];
const RIDER = { anchors: ['hip', 'foot'] };
const RIDEABLE = { flags: ['rideable' as const] };

/** Get on a rideable thing: into its seat (sitting astride a mount's back, §7.3) or onto its deck. */
export const MOUNT: Program = { v: 2, class: 'shared', verb: 'mount', roles: { self: RIDER, target: RIDEABLE }, pre: [{ standing: 'self' }], steps: MOUNT_STEPS };

/**
 * Get on and go: a mount walks on with its rider; a thing with a deck is kicked along three times, a foot pushing
 * back each time; anything else with a seat is driven. Every move turns the wheels by the distance (§7.5), and the
 * rider, attached, goes along. They stay on at the end (dismount gets them off).
 */
export const RIDE: Program = {
  v: 2,
  class: 'shared',
  verb: 'ride',
  roles: { self: RIDER, target: RIDEABLE },
  steps: [
    { op: 'call', verb: 'mount', roles: { self: 'self', target: 'target' } },
    {
      op: 'if',
      cond: { has: 'target', flag: 'alive' },
      then: [{ op: 'move', id: 'target', by: [0, 0, { v: 2, u: 'd', of: 'target' }], style: 'walk' }],
      else: [
        {
          op: 'if',
          cond: { has: 'target', anchor: 'stand' },
          then: [1, 2, 3].map(
            (): Step2 => ({
              op: 'par',
              do: [
                { op: 'reach', id: 'self', limb: 'footL', to: 'self@base', off: [0, 0, leg(-0.5)], dur: 0.3 },
                { op: 'roll', id: 'target', by: leg(0.8) },
              ],
            }),
          ),
          else: [{ op: 'roll', id: 'target', by: { v: 2, u: 'd', of: 'target' }, speed: 'run' }],
        },
      ],
    },
  ],
};

/** Get off: hop down beside the mount, to its left, clear of it by half the rider's width. */
export const DISMOUNT: Program = {
  v: 2,
  class: 'shared',
  verb: 'dismount',
  roles: { self: RIDER, target: RIDEABLE },
  steps: [
    { op: 'move', id: 'self', to: { anchor: 'target@base', side: 'left', dist: { v: 0.5, u: 'w', of: 'self' } }, style: 'hop' },
    // a hop off something hovering still ends in the air: come down onto the ground
    { op: 'drop', id: 'self' },
  ],
};

/* ----- melt (the reaction table calls it, §2.4) ----- */

/** The thing's own melting moment: it squashes down twice and says so. The kernel sets `melted`, sags it through
 *  its melt meter and drips (§2.4, §2.5); this is only the motion, about a second long. */
export const MELT: Program = {
  v: 2,
  class: 'shared',
  verb: 'melt',
  roles: { self: {} },
  steps: [
    {
      op: 'par',
      do: [
        { op: 'anim', id: 'self', name: 'bounce', times: 2 },
        { op: 'say', id: 'self', text: "I'm melting!", dur: 1.2 },
      ],
    },
  ],
};

/* ----- working things: operate, press, toggle, switch, pull, turn (§10 example 4's shape) ----- */

/** Open the target by the grip `open` takes, a hand on it and going with it, stepping `step` legs along their facing
 *  as it comes (back, for a pull; after it, for a push). Open already, they say so. */
function swingOpen(step: number): Step2 {
  return {
    op: 'if',
    cond: { open: 'target' },
    then: [{ op: 'say', id: 'self', text: "It's open already.", dur: 1 }],
    else: [
      { op: 'pick', as: 'g', from: 'target@grip', by: 'primary', to: 'self' },
      {
        op: 'use',
        id: 'self',
        at: 'g',
        do: [
          { op: 'reach', id: 'self', limb: 'handR', to: 'g', lean: true },
          {
            op: 'par',
            do: [
              { op: 'operate', id: 'target', part: 'g', to: 1, dur: 0.8, screens: true },
              { op: 'reach', id: 'self', limb: 'handR', to: 'g', follow: true, dur: 0.8 },
              { op: 'move', id: 'self', by: [0, 0, leg(step)], style: 'slide', dur: 0.8 },
            ],
          },
          { op: 'reach', id: 'self', limb: 'handR', back: true },
        ],
      },
    ],
  };
}

type Mover = 'hinge' | 'slider' | 'spinner' | 'light';

/** What a mover must belong to for a verb to work it. Working a switch is not getting into a thing: the hinge of a
 *  vehicle or a container (a car's door, a box's lid, a bucket's handle) is left to open and pull. A door's own hinge,
 *  a lever's and a switch's are worked. */
function worked(verb: string, type: Mover): Pick<Need, 'not'> {
  return type === 'hinge' && verb !== 'pull' ? { not: ['rideable', 'container'] } : {};
}

/**
 * A person works a thing's mover of one type: the one nearest them, walked up to and reached, the hand going with
 * it while it moves (`follow`), then back. `to` is a state word or a fraction (§3.5); a list is worked in turn
 * (press: in, then out).
 */
function work(verb: string, type: Mover, to: Array<string | number>, dur = 0.5): Program {
  return {
    v: 2,
    class: 'shared',
    verb,
    roles: { self: { anchors: ['hand:r'] }, target: { anchors: [type], ...worked(verb, type) } },
    steps: [
      { op: 'pick', as: 'ctl', from: `target@${type}`, by: 'nearest', to: 'self' },
      {
        op: 'use',
        id: 'self',
        at: 'ctl',
        do: [
          { op: 'reach', id: 'self', limb: 'handR', to: 'ctl', lean: true },
          ...to.map(
            (t): Step2 => ({
              op: 'par',
              do: [
                { op: 'operate', id: 'target', part: 'ctl', to: t, dur, screens: true },
                { op: 'reach', id: 'self', limb: 'handR', to: 'ctl', follow: true, dur },
              ],
            }),
          ),
          { op: 'reach', id: 'self', limb: 'handR', back: true },
        ],
        else: [{ op: 'say', id: 'self', text: 'Someone is using it.' }],
      },
    ],
  };
}

/**
 * A switch that lights something (a light switch's rocker and its pilot light, a camcorder's flap and its screen):
 * the hinge nearest them flips and a light goes with it, as the light switch's own click does. Not a thing that
 * opens (a car, a refrigerator, a laptop), where the hinge is a door or a lid and works on its own.
 */
function rocker(verb: string): Program {
  return {
    v: 2,
    class: 'shared',
    verb,
    roles: { self: { anchors: ['hand:r'] }, target: { anchors: ['hinge', 'light'], not: ['openable'] } },
    steps: [
      { op: 'pick', as: 'ctl', from: 'target@hinge', by: 'nearest', to: 'self' },
      { op: 'pick', as: 'lit', from: 'target@light', by: 'nearest', to: 'self' },
      {
        op: 'use',
        id: 'self',
        at: 'ctl',
        do: [
          { op: 'reach', id: 'self', limb: 'handR', to: 'ctl', lean: true },
          {
            op: 'par',
            do: [
              { op: 'operate', id: 'target', part: 'ctl', to: 'toggle', dur: 0.15 },
              { op: 'operate', id: 'target', part: 'lit', to: 'toggle', screens: true },
              { op: 'reach', id: 'self', limb: 'handR', to: 'ctl', follow: true, dur: 0.15 },
            ],
          },
          { op: 'say', id: 'target', text: 'Click!', dur: 0.8 },
          { op: 'reach', id: 'self', limb: 'handR', back: true },
        ],
        else: [{ op: 'say', id: 'self', text: 'Someone is using it.' }],
      },
    ],
  };
}

/** Work whatever moves on a thing: a switch and its light together, else the first type it has of hinge, slider,
 *  spinner and light: a door swings, a drawer slides, a propeller spins, a lamp lights; again, and it goes back. */
export const OPERATE: Program[] = [rocker('operate'), ...(['hinge', 'slider', 'spinner', 'light'] as const).map((t) => work('operate', t, ['toggle']))];
/** Push a button (a slider) in and let it out (§10 example 4: the mechanical button's derived slider); a switch
 *  with a light, a rocker or a light's own switch flips. */
export const PRESS: Program[] = [work('press', 'slider', [1, 0], 0.25), rocker('press'), ...(['hinge', 'light'] as const).map((t) => work('press', t, ['toggle'], 0.25))];
/** Flip a switch: one with a light, a rocker or a lever on a hinge, else a light. */
export const TOGGLE: Program[] = [rocker('toggle'), ...(['hinge', 'light'] as const).map((t) => work('toggle', t, ['toggle']))];
/** Switch a light on or off: by its switch, if it has one. */
export const SWITCH: Program[] = [rocker('switch'), work('switch', 'light', ['toggle'])];
/**
 * Pull a thing open toward oneself by the grip `open` takes (a door's handle before a box's lid before a drawer, a
 * trapdoor's ring, a jacket's zip): a hand on it, a step back as it comes, the hand going with it. Open already,
 * they say so.
 */
export const PULL_OPEN: Program = {
  v: 2,
  class: 'shared',
  verb: 'pull',
  roles: { self: { anchors: ['hand:r'] }, target: { anchors: ['grip'], flags: ['openable'] } },
  steps: [swingOpen(-0.3)],
};
/** Pull a thing open (PULL_OPEN), else a lever (a hinge) or a handle out (a slider) all the way. */
export const PULL: Program[] = [PULL_OPEN, ...(['hinge', 'slider'] as const).map((t) => work('pull', t, [1], 0.6))];
/** Turn a spinner (start it, or stop it), else a knob's latch (a slider) all the way. */
export const TURN: Program[] = [work('turn', 'spinner', ['toggle']), work('turn', 'slider', [1], 0.6)];

/* ----- holding things: put_down, drop, carry, give ----- */

/** Put a held thing down on the floor in front: crouch with it to the floor (both arms for a thing held at the
 *  chest), let it go there, straighten up. Nothing happens when they do not hold it. */
export const PUT_DOWN: Program = {
  v: 2,
  class: 'shared',
  verb: 'put_down',
  roles: { self: HOLDER, item: { flags: ['holdable'] } },
  steps: [
    {
      op: 'if',
      cond: { held: 'item', by: 'self' },
      then: [
        {
          op: 'if',
          cond: wide('item'),
          then: [{ op: 'reach', id: 'self', limb: 'hands', to: 'self@base', off: [0, { v: 0.5, u: 'h', of: 'item' }, reach(0.6)], lean: true }],
          else: [{ op: 'reach', id: 'self', limb: 'handR', to: 'self@base', off: [0, { v: 0.5, u: 'h', of: 'item' }, reach(0.6)], lean: true }],
        },
        { op: 'move', id: 'item', to: { anchor: 'self@base', side: 'front', dist: reach(0.4) }, style: 'slide', dur: 0.2 },
        { op: 'reach', id: 'self', limb: 'hands', back: true },
      ],
    },
  ],
};

/** Let go of a held thing (in a hand, at the chest or in the mouth): it falls. */
export const DROP: Program = {
  v: 2,
  class: 'shared',
  verb: 'drop',
  roles: { self: { anchors: ['mouth'] }, item: { flags: ['holdable'] } },
  steps: [{ op: 'if', cond: { held: 'item', by: 'self' }, then: [{ op: 'drop', id: 'item' }] }],
};

/** Carry a thing to another: pick it up if need be, walk to the other's nearest side with it and put it down there. */
export const CARRY: Program = {
  v: 2,
  class: 'shared',
  verb: 'carry',
  roles: { self: HOLDER, item: { flags: ['holdable'] }, target: {} },
  pre: [holding('item')],
  steps: [{ op: 'use', id: 'self', at: 'target@base', do: [{ op: 'call', verb: 'put_down', roles: { self: 'self', item: 'item' } }] }],
};

/** Give a thing to someone: pick it up if need be, walk up to them and hold it out; they reach for it and take it
 *  in their hand (in both arms, for a thing wider than their chest). One too heavy for them is put down at their
 *  feet. */
export const GIVE: Program = {
  v: 2,
  class: 'shared',
  verb: 'give',
  roles: { self: HOLDER, item: { flags: ['holdable'] }, target: HOLDER },
  pre: [holding('item')],
  steps: [
        {
          op: 'use',
          id: 'self',
          at: 'target@base',
          do: [
            { op: 'set', id: 'target', face: 'self' },
            {
              op: 'if',
              cond: { liftable: 'item', by: 'target' },
              then: [
                // held out: to someone much smaller, down at their chest, a little short of it (a giant bends down to
                // a man); else in front of their own
                {
                  op: 'if',
                  cond: { cmp: [{ v: 1, u: 'h', of: 'target' }, '<', { v: 0.6, u: 'h', of: 'self' }] },
                  then: [{ op: 'reach', id: 'self', limb: 'handR', to: 'target@chest', off: [0, 0, reach(-0.4, 'target')], lean: true }],
                  else: [{ op: 'reach', id: 'self', limb: 'handR', to: 'self@chest', off: [0, 0, reach(0.6)], dur: 0.4 }],
                },
                {
                  op: 'if',
                  cond: wide('item', 'target'),
                  then: [
                    { op: 'reach', id: 'target', limb: 'hands', to: 'item', lean: true },
                    { op: 'attach', id: 'item', to: 'target', where: 'target@chest' },
                    { op: 'reach', id: 'target', limb: 'hands', back: true, dur: 0.3 },
                    { op: 'reach', id: 'target', limb: 'hands', to: 'item', dur: 0.3 },
                  ],
                  else: [
                    { op: 'reach', id: 'target', limb: 'handR', to: 'item', lean: true },
                    { op: 'attach', id: 'item', to: 'target', where: 'target@hand:r' },
                    { op: 'reach', id: 'target', limb: 'handR', back: true },
                  ],
                },
                { op: 'reach', id: 'self', limb: 'hands', back: true },
                { op: 'say', id: 'target', text: 'Thank you!', dur: 1 },
              ],
              else: [{ op: 'call', verb: 'put_down', roles: { self: 'self', item: 'item' } }, { op: 'say', id: 'target', text: 'Too heavy for me!', dur: 1 }],
            },
          ],
        },
  ],
};

/* ----- throw and catch (§10 example 9) ----- */

/** Throw a thing at anything: wind up, let fly in an arc at its chest (a catcher's), else its top; one with hands
 *  and a chest catches it in the same tick. */
export const THROW: Program = {
  v: 2,
  class: 'shared',
  verb: 'throw',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'head'] }, item: { flags: ['holdable'] }, target: {} },
  pre: [holding('item')],
  steps: [
    { op: 'reach', id: 'self', limb: 'handR', to: 'self@head', off: [0, 0, reach(-0.4)], dur: 0.3 },
    {
      op: 'par',
      do: [
        {
          op: 'if',
          cond: { all: [{ has: 'target', anchor: 'hand:l' }, { has: 'target', anchor: 'hand:r' }, { has: 'target', anchor: 'chest' }] },
          then: [{ op: 'call', verb: 'catch', roles: { self: 'target', item: 'item', from: 'self' } }],
        },
        { op: 'reach', id: 'self', limb: 'handR', back: true, dur: 0.15 },
        { op: 'move', id: 'item', to: { anchor: 'target@chest', alt: ['target@top'] }, style: 'arc', speed: 'run' },
      ],
    },
  ],
};

/** Catch a thing thrown at them: face the thrower, hands up before it comes, hold the right hand for it; it
 *  arrives in that hand (§2.4: caught, not an impact), or after three seconds they shrug. */
export const CATCH: Program = {
  v: 2,
  class: 'shared',
  verb: 'catch',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest'] }, item: {}, from: {} },
  steps: [
    { op: 'set', id: 'self', face: 'from' },
    {
      op: 'use',
      id: 'self',
      at: 'self@hand:r',
      for: 'item',
      do: [
        { op: 'reach', id: 'self', limb: 'hands', to: 'self@chest', off: [0, 0, reach(0.3)], dur: 0.3 },
        { op: 'wait', until: { held: 'item', by: 'self' }, dur: 3 },
        { op: 'if', cond: { held: 'item', by: 'self' }, then: [{ op: 'say', id: 'self', text: 'Got it!', dur: 1 }], else: [{ op: 'anim', id: 'self', name: 'shrug' }] },
        { op: 'reach', id: 'self', limb: 'hands', back: true },
      ],
    },
  ],
};

/* ----- fetch (§10 example 16) ----- */

/** A quadruped fetches: runs to the thing, bows and takes it in its mouth, brings it to `target`, drops it at
 *  their feet and wags (or hops, with no tail). */
export const FETCH_QUAD: Program = {
  v: 2,
  class: 'shared',
  verb: 'fetch',
  roles: { self: { rig: ['quad'], anchors: ['mouth'] }, item: { flags: ['holdable'] }, target: {} },
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'item@base',
      as: 'b',
      do: [
        { op: 'reach', id: 'self', limb: 'mouth', to: 'b', lean: true, hold: 0.3 },
        { op: 'attach', id: 'item', to: 'self', where: 'self@mouth' },
        { op: 'reach', id: 'self', limb: 'mouth', back: true },
      ],
    },
    {
      op: 'if',
      cond: { held: 'item', by: 'self' },
      then: [
        {
          op: 'use',
          id: 'self',
          at: 'target@base',
          do: [
            { op: 'move', id: 'item', to: { anchor: 'self@base', side: 'front', dist: { v: 0.2, u: 'd', of: 'self' } }, style: 'hop', dur: 0.3 },
            {
              op: 'if',
              cond: { has: 'self', kind: 'tail' },
              then: [{ op: 'pose', id: 'self', part: 'self%tail', rot: [0, 35, 0], times: 4, dur: 0.25 }],
              else: [{ op: 'anim', id: 'self', name: 'hop' }],
            },
          ],
        },
      ],
    },
  ],
};

/** A person fetches: picks the thing up and brings it to `target`, into their hands when they have them, else
 *  put down beside them. */
export const FETCH: Program = {
  v: 2,
  class: 'shared',
  verb: 'fetch',
  roles: { self: HOLDER, item: { flags: ['holdable'] }, target: {} },
  pre: [holding('item')],
  steps: [
    {
      op: 'if',
      cond: { all: [{ has: 'target', anchor: 'hand:r' }, { has: 'target', anchor: 'chest' }] },
      then: [{ op: 'call', verb: 'give', roles: { self: 'self', item: 'item', target: 'target' } }],
      else: [{ op: 'call', verb: 'carry', roles: { self: 'self', item: 'item', target: 'target' } }],
    },
  ],
};

/* ----- drink (§10 example 3) ----- */

/** Bring the vessel's rim to the lips, tip it, and lower it again. */
const SIP: Step2[] = [
  { op: 'reach', id: 'self', limb: 'handR', to: 'self@mouth', bring: 'item@mouth', hold: 0.3 },
  { op: 'pose', id: 'self', part: 'self@hand:r', rot: [-60, 0, 0], dur: 0.5 },
  { op: 'say', id: 'self', text: 'Ahh!', dur: 1 },
  { op: 'pose', id: 'self', part: 'self@hand:r', rot: [0, 0, 0], dur: 0.4 },
  { op: 'reach', id: 'self', limb: 'handR', back: true },
];
/** A person drinks a drink (§10 example 3). */
export const DRINK: Program = { v: 2, class: 'shared', verb: 'drink', roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'mouth'] }, item: { flags: ['drinkable', 'holdable'], anchors: ['mouth'] } }, pre: [holding('item')], steps: SIP };
/** A person drinks from a vessel with a rim: a cup, a bottle, a bucket (not a paper box). */
export const DRINK_FROM: Program = {
  v: 2,
  class: 'shared',
  verb: 'drink',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'mouth'] }, item: { flags: ['container', 'holdable'], not: ['flammable'], anchors: ['mouth'] } },
  pre: [holding('item')],
  steps: SIP,
};
/** A quadruped laps: from a puddle on the ground, bowing to it (§7.4). */
export const DRINK_QUAD: Program = {
  v: 2,
  class: 'shared',
  verb: 'drink',
  roles: { self: { rig: ['quad'], anchors: ['mouth'] }, item: { flags: ['liquid'] } },
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'item@base',
      as: 'b',
      do: [
        { op: 'reach', id: 'self', limb: 'mouth', to: 'b', lean: true, hold: 0.6 },
        { op: 'say', id: 'self', text: 'Slurp!', dur: 1 },
        { op: 'reach', id: 'self', limb: 'mouth', back: true },
      ],
    },
  ],
};
/** A quadruped drinks from a vessel standing on the ground (a bucket), its mouth to the rim. */
export const DRINK_QUAD_FROM: Program = {
  v: 2,
  class: 'shared',
  verb: 'drink',
  roles: { self: { rig: ['quad'], anchors: ['mouth'] }, item: { flags: ['container'], not: ['flammable'], anchors: ['mouth'] } },
  steps: [
    {
      op: 'use',
      id: 'self',
      at: 'item@mouth',
      as: 'r',
      do: [
        {
          op: 'if',
          // a rim above its own mouth is out of reach (a cat at a bucket): it stretches up and gives up
          cond: { cmp: [{ y: 'r' }, '<=', { y: 'self@mouth' }] },
          then: [
            { op: 'reach', id: 'self', limb: 'mouth', to: 'r', lean: true, hold: 0.6 },
            { op: 'say', id: 'self', text: 'Slurp!', dur: 1 },
            { op: 'reach', id: 'self', limb: 'mouth', back: true },
          ],
          else: [{ op: 'anim', id: 'self', name: 'hop', times: 2 }, { op: 'say', id: 'self', text: 'Too high!', dur: 1 }],
        },
      ],
    },
  ],
};

/* ----- push and roll ----- */

/** A thing that is itself a door, a gate or a hatch: pushed, it swings open. Not a box or a cupboard with a door,
 *  and not a car (on wheels, it rolls). */
const SWINGS: Cond = {
  all: [{ has: 'target', flag: 'openable' }, { not: { has: 'target', flag: 'container' } }, { any: [{ has: 'target', kind: 'door' }, { has: 'target', kind: 'gate' }, { has: 'target', kind: 'hatch' }] }],
};

/**
 * Push a thing along: one on wheels, one that rolls, or one light enough to lift slides; anything else won't budge.
 * They step to its back, put both hands on it and walk it forward 1.5 of their legs along its facing, keeping to
 * its back (the follow is re-read every step, §3.5), its wheels turning by the distance. A door, a gate or a hatch
 * swings open (SWINGS).
 */
export const PUSH: Program = {
  v: 2,
  class: 'shared',
  verb: 'push',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest'] }, target: {} },
  steps: [
    {
      op: 'if',
      cond: { any: [{ has: 'target', anchor: 'wheel' }, { has: 'target', flag: 'rollable' }, { liftable: 'target', by: 'self' }] },
      then: [
        { op: 'move', id: 'self', to: { anchor: 'target@base', side: 'back', dist: reach(0.3) } },
        { op: 'set', id: 'self', face: 'target' },
        // hands on it: on its middle when that is below their chest (a skateboard, a chair), else straight ahead at
        // chest height against its back (a car; a kick scooter's handlebar above a fairy's head)
        {
          op: 'if',
          cond: { cmp: [{ v: 0.5, u: 'h', of: 'target' }, '<', { y: 'self@chest' }] },
          then: [{ op: 'reach', id: 'self', limb: 'hands', to: 'target', lean: true, dur: 0.3 }],
          else: [{ op: 'reach', id: 'self', limb: 'hands', to: 'self@chest', off: [0, 0, reach(0.4)], dur: 0.3 }],
        },
        {
          op: 'par',
          do: [
            { op: 'move', id: 'target', by: [0, 0, leg(1.5)], style: 'slide', dur: 1.5 },
            { op: 'move', id: 'self', to: { anchor: 'target@base', side: 'back', dist: reach(0.3) }, dur: 1.5 },
          ],
        },
        { op: 'reach', id: 'self', limb: 'hands', back: true },
      ],
      else: [
        {
          op: 'if',
          cond: SWINGS,
          // a door, a gate or a hatch swings open
          then: [swingOpen(0.3)],
          else: [
            {
              op: 'use',
              id: 'self',
              at: 'target@base',
              do: [
                // palms flat against its side: straight ahead at chest height (a house or a tree is too big to aim at
                // its middle)
                { op: 'reach', id: 'self', limb: 'hands', to: 'self@chest', off: [0, 0, reach(0.4)], lean: true, hold: 0.6 },
                { op: 'say', id: 'self', text: "It won't budge!", dur: 1.2 },
                { op: 'reach', id: 'self', limb: 'hands', back: true },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** A thing on wheels rolls one and a half of its lengths and back, its wheels turning by the distance (§10
 *  example 5). */
export const ROLL: Program = {
  v: 2,
  class: 'shared',
  verb: 'roll',
  roles: { self: { anchors: ['wheel'] } },
  steps: [
    { op: 'roll', id: 'self', by: { v: 1.5, u: 'd', of: 'self' } },
    { op: 'say', id: 'self', text: 'Whirr!', dur: 1 },
    { op: 'roll', id: 'self', by: { v: -1.5, u: 'd', of: 'self' } },
  ],
};
/** A thing that rolls with no wheels (a ball, a snowball, a skateboard) rolls off five of its sizes. */
export const ROLL_AWAY: Program = { v: 2, class: 'shared', verb: 'roll', roles: { self: { flags: ['rollable'] } }, steps: [{ op: 'roll', id: 'self', by: { v: 5, u: 's', of: 'self' } }] };

/* ----- extinguish ----- */

/** Pour from the vessel held in the right hand (in both arms, for one wider than the chest): arm forward and up,
 *  tip, and the water goes over the fire as a spray the kernel reads as a wet source (§2.3, §2.4). */
const POUR: Step2[] = [
  {
    op: 'if',
    cond: wide('tool'),
    then: [{ op: 'reach', id: 'self', limb: 'hands', to: 'self@chest', off: [0, reach(0.2), reach(0.4)], dur: 0.3 }],
    else: [{ op: 'reach', id: 'self', limb: 'handR', to: 'self@chest', off: [0, reach(0.3), reach(0.7)], dur: 0.3 }],
  },
  {
    op: 'par',
    do: [
      { op: 'pose', id: 'self', part: 'self@hand:r', rot: [-70, 0, 0], dur: 0.3 },
      { op: 'effect', name: 'water_spray', id: 'target', dur: 1.5 },
      { op: 'say', id: 'self', text: 'Splash!', dur: 1 },
    ],
  },
  { op: 'pose', id: 'self', part: 'self@hand:r', rot: [0, 0, 0], dur: 0.3 },
  { op: 'reach', id: 'self', limb: 'hands', back: true },
];

/**
 * Put a fire out with a vessel: pick it up if need be, walk to the burning thing's nearest side (the edge of a
 * house, never into it) and throw the water over it. One they cannot lift, they say so.
 */
export const EXTINGUISH_WITH: Program = {
  v: 2,
  class: 'shared',
  verb: 'extinguish',
  roles: { self: HOLDER, target: {}, tool: { flags: ['container', 'holdable'], not: ['flammable'], anchors: ['mouth'] } },
  // with water in it: an empty one is filled at the nearest water first (engine/plan.ts), and is empty after
  pre: [holding('tool'), { filled: 'tool' }],
  steps: [
    { op: 'use', id: 'self', at: 'target@base', do: [...POUR.slice(0, -2), { op: 'set', id: 'tool', state: { fill: 0 } }, ...POUR.slice(-2)] },
  ],
};

/** With nothing to carry water in: a fire no taller than half their height they stamp and beat out (smothered: a
 *  wet source of its own for the kernel); a bigger one they shout about. */
export const EXTINGUISH: Program = {
  v: 2,
  class: 'shared',
  verb: 'extinguish',
  roles: { self: HOLDER, target: {} },
  steps: [
    {
      op: 'if',
      cond: { cmp: [{ v: 1, u: 'h', of: 'target' }, '<=', { v: 0.5, u: 'h', of: 'self' }] },
      then: [
        {
          op: 'use',
          id: 'self',
          at: 'target@base',
          do: [
            {
              op: 'par',
              do: [
                { op: 'anim', id: 'self', name: 'stomp', times: 2 },
                { op: 'emit', id: 'self', event: 'wet', dur: 1.5 },
                { op: 'say', id: 'self', text: 'Out! Out!', dur: 1.2 },
              ],
            },
          ],
        },
      ],
      // too big to stamp out: they shout for water, hands round the mouth (a creature with no hands jumps about)
      else: [
        {
          op: 'if',
          cond: { has: 'self', anchor: 'hand:r' },
          then: [{ op: 'par', do: [{ op: 'anim', id: 'self', name: 'shout' }, { op: 'say', id: 'self', text: 'Fire! Someone bring water!', dur: 1.5 }] }],
          else: [{ op: 'par', do: [{ op: 'anim', id: 'self', name: 'hop', times: 2 }, { op: 'say', id: 'self', text: 'Fire! Someone bring water!', dur: 1.5 }] }],
        },
      ],
    },
  ],
};

/* ----- whirl and strike: a held thing swung round overhead, or at someone ----- */

/** Into the right hand: a thing carried in both arms at the chest (a snake, an axe) is taken in one hand to swing,
 *  and the other hand lets go. */
const ONE_HAND = (item: string): Step2[] => [
  { op: 'if', cond: wide(item), then: [{ op: 'attach', id: item, to: 'self', where: 'self@hand:r' }, { op: 'reach', id: 'self', limb: 'hands', back: true, dur: 0.2 }] },
];

/**
 * Swing a thing round and round over the head (a lasso, a snake, a flag, a sword): pick it up if need be, take it
 * in the right hand, raise the arm straight up and whirl it four times round the hand, then lower it.
 */
export const WHIRL: Program = {
  v: 2,
  class: 'shared',
  verb: 'whirl',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'head'] }, item: { flags: ['holdable'] } },
  pre: [holding('item')],
  steps: [
    ...ONE_HAND('item'),
    { op: 'reach', id: 'self', limb: 'handR', to: 'self@head', off: [0, reach(0.55), reach(0.1)], dur: 0.35 },
    {
      op: 'par',
      do: [
        { op: 'anim', id: 'item', name: 'whirl', times: 4 },
        { op: 'say', id: 'self', text: 'Wheee!', dur: 1.5 },
      ],
    },
    { op: 'reach', id: 'self', limb: 'handR', back: true },
  ],
};

/** The swing at the target, from next to it: wind up overhead and bring the hand down on its head (a living
 *  thing's), else across in front at chest height (a tree, a door); the target jolts. */
const SWING_AT: Step2[] = [
  { op: 'set', id: 'self', face: 'target' },
  { op: 'reach', id: 'self', limb: 'handR', to: 'self@head', off: [reach(-0.45), reach(0.45), reach(-0.1)], dur: 0.35 },
  {
    op: 'par',
    do: [
      {
        op: 'if',
        cond: { has: 'target', anchor: 'head' },
        then: [{ op: 'reach', id: 'self', limb: 'handR', to: 'target@head', lean: true, dur: 0.15 }],
        else: [{ op: 'reach', id: 'self', limb: 'handR', to: 'self@chest', off: [reach(0.3), 0, reach(0.9)], dur: 0.15 }],
      },
      { op: 'anim', id: 'target', name: 'shake', delay: 0.15 },
      { op: 'say', id: 'self', text: 'Hyah!', dur: 0.8 },
    ],
  },
  { op: 'reach', id: 'self', limb: 'handR', back: true, dur: 0.3 },
];

/**
 * Hit a thing or someone with a held tool (a sword, an axe, a stick): pick it up if need be, take it in the right
 * hand, walk up beside the target and swing. The swing is swept through the world as it goes (engine/swing.ts,
 * strikeSweep), so what the blow does to the target comes from what the two are: a hard heavy tool knocks someone
 * out, a soft one annoys, a light thing is knocked away, a breakable one breaks. What an edge takes off someone (a
 * head, an arm) is the caller's to say, with `detach`.
 */
export const STRIKE_WITH: Program = {
  v: 2,
  class: 'shared',
  verb: 'strike',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'head'] }, target: {}, tool: { flags: ['holdable'] } },
  pre: [holding('tool')],
  steps: [...ONE_HAND('tool'), { op: 'use', id: 'self', at: 'target@base', do: SWING_AT }],
};

/** With nothing in hand (or what they hold already: a knight's own sword): walk up and swing. */
export const STRIKE: Program = {
  v: 2,
  class: 'shared',
  verb: 'strike',
  roles: { self: { anchors: ['hand:l', 'hand:r', 'chest', 'head'] }, target: {} },
  steps: [{ op: 'use', id: 'self', at: 'target@base', do: SWING_AT }],
};

export const THING_VERBS: readonly Program[] = [
  MOUNT,
  RIDE,
  DISMOUNT,
  MELT,
  ...OPERATE,
  ...PRESS,
  ...TOGGLE,
  ...SWITCH,
  ...PULL,
  ...TURN,
  PUT_DOWN,
  DROP,
  CARRY,
  GIVE,
  THROW,
  CATCH,
  FETCH_QUAD,
  FETCH,
  DRINK,
  DRINK_FROM,
  DRINK_QUAD,
  DRINK_QUAD_FROM,
  PUSH,
  ROLL,
  ROLL_AWAY,
  EXTINGUISH_WITH,
  EXTINGUISH,
  WHIRL,
  STRIKE_WITH,
  STRIKE,
];
