/**
 * Gestures and expressions things can act out. Rigged drawings move their own pieces (an arm waves, a tail
 * wags, eyebrows appear for a frown); drawings without a rig move as one card. The engine only times them.
 */

/** Gestures, with how long one takes in seconds. */
export const GESTURE_SECONDS = {
  wave: 1.8,
  point: 1.6,
  clap: 1.6,
  shrug: 1.3,
  thumbs_up: 1.8,
  cover_eyes: 1.8,
  hands_on_hips: 2,
  arms_up: 1.4,
  dance: 2.4,
  bow: 1.4,
  nod: 0.8,
  shake_head: 1,
  wink: 1.2,
  laugh: 1.8,
  cry: 2.2,
  gasp: 1,
  look_around: 2,
  wag: 1.4,
  flap: 1.2,
  apart: 2.2,
  // the code-drawn figures' own clips, by name (a person jumps and cheers, a horse rears, a rooster crows)
  jump: 1.3,
  cheer: 2,
  tada: 2,
  think: 2.4,
  scared: 2,
  stomp: 1.8,
  love: 2.2,
  yawn: 2.4,
  facepalm: 2.2,
  rear: 1.8,
  graze: 2.6,
  look: 2.2,
  peck: 1.6,
  crow: 2,
  roar: 2,
  breathe: 2.6,
  flutter: 1.6,
  salute: 1.8,
  // reading what is held up, and shouting with hands round the mouth (people only)
  read: 2.6,
  shout: 1.6,
} as const;

export type Gesture = keyof typeof GESTURE_SECONDS;
export const GESTURES = Object.keys(GESTURE_SECONDS) as Gesture[];

export function isGesture(name: string): name is Gesture {
  return Object.prototype.hasOwnProperty.call(GESTURE_SECONDS, name);
}

/** Faces: brows only show for the ones that need them; neutral is the drawing as drawn. */
export const EXPRESSIONS = ['neutral', 'happy', 'sad', 'angry', 'surprised', 'scared', 'sleepy', 'laughing', 'confused'] as const;
export type Expression = (typeof EXPRESSIONS)[number];
