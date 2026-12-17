/**
 * Shared verbs a thing does when someone starts it (the player's action buttons, typed commands): a magnet pulls
 * a metal thing to it, a phone calls someone, takes a photo or plays music, a camcorder records, a microwave cooks,
 * a pet animal is petted. Each `self` is the thing itself, so the one who starts it needs no body for it: the
 * player presses a button and the phone in their hands rings. Registered by library.ts.
 */
import type { Need, Program, Step2 } from './schema';

/** A phone, and anything like one: a hand-held electric thing with a screen that does not open (a laptop opens). */
export const PHONE: Need = { flags: ['electric', 'holdable'], kinds: ['screen'], not: ['openable'] };
/** A camera: a hand-held electric thing with a screen and a lamp (a camcorder's red record light); nothing with a door (a microwave has a lamp and a window too). */
export const CAMERA: Need = { flags: ['electric', 'holdable'], kinds: ['lamp', 'screen'], anchors: ['light'], not: ['openable'] };
/** Someone who can answer a phone or pose: a living thing with a head and a right hand. */
const PERSON: Need = { flags: ['alive'], anchors: ['hand:r', 'head'] };

/* ----- magnet ----- */

/**
 * A magnet pulls a metal thing to it and it sticks: no bigger than ten of the magnet's sizes, it flies to the
 * magnet and hangs on it; a bigger one only shudders.
 */
export const ATTRACT: Program = {
  v: 2,
  class: 'shared',
  verb: 'attract',
  roles: { self: { flags: ['magnet'] }, target: { flags: ['magnetic'] } },
  steps: [
    {
      op: 'if',
      cond: { cmp: [{ v: 1, u: 's', of: 'target' }, '<=', { v: 10, u: 's', of: 'self' }] },
      then: [
        { op: 'move', id: 'target', to: { anchor: 'self@top' }, style: 'fly', speed: 'run' },
        { op: 'attach', id: 'target', to: 'self', where: 'self@top' },
        { op: 'par', do: [{ op: 'anim', id: 'self', name: 'wobble' }, { op: 'say', id: 'self', text: 'Clink!', dur: 0.9 }] },
      ],
      else: [{ op: 'par', do: [{ op: 'anim', id: 'target', name: 'shake' }, { op: 'say', id: 'self', text: 'Clunk! Too big to budge.', dur: 1.4 }] }],
    },
  ],
};

/* ----- phone and camera ----- */

const screenOn = (to: 'on' | 'off'): Step2 => ({ op: 'if', cond: { has: 'self', anchor: 'light' }, then: [{ op: 'operate', id: 'self', part: 'self@light', to }] });

/** Ring someone: their phone rings, they put a hand to their ear and answer. */
export const PHONE_CALL: Program = {
  v: 2,
  class: 'shared',
  verb: 'phone',
  roles: { self: PHONE, target: PERSON },
  steps: [
    screenOn('on'),
    // the phone buzzes as it dials
    { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shake', times: 2 }, { op: 'say', id: 'self', text: 'Calling...', dur: 1.2 }] },
    { op: 'par', do: [{ op: 'anim', id: 'target', name: 'look_around' }, { op: 'say', id: 'target', text: 'Ring ring! Ring ring!', dur: 1.6 }] },
    { op: 'set', id: 'target', face: 'self' },
    {
      op: 'par',
      do: [
        { op: 'reach', id: 'target', limb: 'handR', to: 'target@head', hold: 2.4 },
        { op: 'say', id: 'target', text: 'Hello? Who is this?', dur: 2, delay: 0.3 },
      ],
    },
  ],
};
/** Ring no one in particular: it rings out to the answering machine. */
export const PHONE_RING_OUT: Program = {
  v: 2,
  class: 'shared',
  verb: 'phone',
  roles: { self: PHONE },
  steps: [
    screenOn('on'),
    { op: 'par', do: [{ op: 'anim', id: 'self', name: 'shake', times: 2 }, { op: 'say', id: 'self', text: 'Brrr... brrr... brrr...', dur: 2.4 }] },
    { op: 'say', id: 'self', text: 'Beep! Please leave a message.', dur: 2 },
  ],
};

/** The flash and the click, with someone posing for it first ("Cheese!"). */
const FLASH: Step2[] = [
  { op: 'par', do: [{ op: 'effect', name: 'sparkle', id: 'self', dur: 0.6 }, { op: 'anim', id: 'self', name: 'pulse' }, { op: 'say', id: 'self', text: 'Click! *flash*', dur: 1.2 }] },
];
/** Anything that takes a photo: a hand-held electric thing with a screen and no door (a phone, a camcorder; not a microwave). */
const SNAPPER: Need = { flags: ['electric', 'holdable'], kinds: ['screen'], not: ['openable'] };
export const PHOTO_OF: Program = {
  v: 2,
  class: 'shared',
  verb: 'photograph',
  roles: { self: SNAPPER, target: {} },
  steps: [
    screenOn('on'),
    {
      op: 'if',
      cond: { has: 'target', flag: 'alive' },
      then: [{ op: 'set', id: 'target', face: 'self' }, { op: 'par', do: [{ op: 'anim', id: 'target', name: 'tada' }, { op: 'say', id: 'target', text: 'Cheese!', dur: 1.2 }] }],
    },
    ...FLASH,
    { op: 'effect', name: 'sparkle', id: 'target', dur: 0.8 },
  ],
};
export const PHOTO: Program = {
  v: 2,
  class: 'shared',
  verb: 'photograph',
  roles: { self: SNAPPER },
  steps: [screenOn('on'), ...FLASH, { op: 'say', id: 'self', text: 'Nice shot!', dur: 1.2 }],
};

/** Music from the speaker: notes and a bounce; someone near dances to it. */
const TUNE: Step2 = { op: 'par', do: [{ op: 'anim', id: 'self', name: 'bounce', times: 3 }, { op: 'effect', name: 'sparkle', id: 'self', dur: 3 }, { op: 'say', id: 'self', text: '\u266A La la la \u266B', dur: 3 }] };
export const PLAY_MUSIC_FOR: Program = {
  v: 2,
  class: 'shared',
  verb: 'play_music',
  roles: { self: PHONE, target: { anchors: ['foot'] } },
  steps: [screenOn('on'), { op: 'par', do: [TUNE, { op: 'call', verb: 'dance', roles: { self: 'target' } }] }],
};
export const PLAY_MUSIC: Program = { v: 2, class: 'shared', verb: 'play_music', roles: { self: PHONE }, steps: [screenOn('on'), TUNE] };

/** Record a few seconds: the red light on, then off; someone filmed waves at it. */
const REC_ON: Step2 = { op: 'par', do: [{ op: 'operate', id: 'self', part: 'self@light', to: 'on' }, { op: 'say', id: 'self', text: 'Recording...', dur: 2.5 }] };
const REC_OFF: Step2[] = [{ op: 'wait', dur: 2.5 }, { op: 'operate', id: 'self', part: 'self@light', to: 'off' }, { op: 'say', id: 'self', text: 'Saved!', dur: 1 }];
export const RECORD_OF: Program = {
  v: 2,
  class: 'shared',
  verb: 'record',
  roles: { self: CAMERA, target: {} },
  steps: [
    REC_ON,
    { op: 'if', cond: { has: 'target', flag: 'alive' }, then: [{ op: 'set', id: 'target', face: 'self' }, { op: 'par', do: [{ op: 'anim', id: 'target', name: 'wave' }, { op: 'say', id: 'target', text: 'Hi, Mum!', dur: 1.6 }] }] },
    ...REC_OFF,
  ],
};
export const RECORD: Program = { v: 2, class: 'shared', verb: 'record', roles: { self: CAMERA }, steps: [REC_ON, ...REC_OFF] };

/* ----- a microwave cooks ----- */

/**
 * Shut the door, set the turntable going and the light on for four seconds: while the turntable turns the
 * microwave's waves work on what is inside by what it is (sim/appliances.ts: cheese melts, a phone sparks and dies,
 * a fork arcs, an egg bursts); then the light goes off and it dings.
 */
export const COOK: Program = {
  v: 2,
  class: 'shared',
  verb: 'cook',
  roles: { self: { flags: ['electric'], anchors: ['inside', 'spinner', 'hinge', 'light'] } },
  steps: [
    { op: 'pick', as: 'door', from: 'self@hinge', by: 'primary' },
    { op: 'pick', as: 'plate', from: 'self@spinner', by: 'nearest', to: 'self@inside' },
    { op: 'pick', as: 'lamp', from: 'self@light', by: 'nearest', to: 'self@inside' },
    { op: 'operate', id: 'self', part: 'door', to: 0 },
    {
      op: 'par',
      do: [
        { op: 'operate', id: 'self', part: 'plate', to: 1 },
        { op: 'operate', id: 'self', part: 'lamp', to: 'on' },
        { op: 'say', id: 'self', text: 'Mmmmmmmm...', dur: 4 },
      ],
    },
    { op: 'wait', dur: 4 },
    { op: 'par', do: [{ op: 'operate', id: 'self', part: 'plate', to: 0 }, { op: 'operate', id: 'self', part: 'lamp', to: 'off' }] },
    { op: 'say', id: 'self', text: 'Ding!', dur: 1.2 },
  ],
};

/* ----- a pet ----- */

/** A four-legged animal is petted: it wags (or hops, with no tail), looks happy and hearts float up. */
export const PET: Program = {
  v: 2,
  class: 'shared',
  verb: 'pet',
  roles: { self: { rig: ['quad'], flags: ['alive'] } },
  steps: [
    {
      op: 'par',
      do: [
        { op: 'set', id: 'self', expression: 'happy' },
        { op: 'effect', name: 'hearts', id: 'self', dur: 1.5 },
        { op: 'if', cond: { has: 'self', kind: 'tail' }, then: [{ op: 'anim', id: 'self', name: 'wag', times: 2 }], else: [{ op: 'anim', id: 'self', name: 'hop' }] },
      ],
    },
    { op: 'wait', dur: 1.2 },
    { op: 'set', id: 'self', expression: 'neutral' },
  ],
};

export const PLAY_VERBS: readonly Program[] = [ATTRACT, PHONE_CALL, PHONE_RING_OUT, PHOTO_OF, PHOTO, PLAY_MUSIC_FOR, PLAY_MUSIC, RECORD_OF, RECORD, COOK, PET];
