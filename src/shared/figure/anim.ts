/**
 * Animation for figures, shared by the paper and 3D renderers. A clip is a function of time that returns joint
 * rotations (degrees, added to the rest pose), joint nudges, a root offset and an expression. The Animator blends
 * a locomotion loop (idle, walk, run, hopping...: the engine's clip for a move, else picked from speed) with
 * one-shot reactions (a click makes a person wave, shrug, point, cheer...), and adds blinking and talking on top.
 * Walk and run come from the figure's body plan (gaits.ts); the rig lists below keep the rest.
 */
import type { Figure, Rig, Vec3 } from './types';
import { anchorPosed, anchorsOf } from './anchors';
import { restGeometry, type PartKind } from './kinds';
import { apply, solve } from './math';
import { gaitOf, hasWings, legLength, planClips, turnAbout } from './gaits';
import { hash32 } from '../engine/math';
import { wheelsOf } from '../engine/wheels';

export type Expr = 'neutral' | 'happy' | 'laugh' | 'surprised' | 'angry' | 'sad' | 'scared' | 'sleepy' | 'wink' | 'thinking' | 'determined' | 'love' | 'blink' | 'talk';
export const EXPRESSIONS: Expr[] = ['neutral', 'happy', 'laugh', 'surprised', 'angry', 'sad', 'scared', 'sleepy', 'wink', 'thinking', 'determined', 'love'];

export interface Pose {
  /** Joint rotation deltas in degrees. */
  j: Record<string, Vec3>;
  /** Joint position deltas in metres. */
  t?: Record<string, Vec3>;
  /** Absolute size of a part and what hangs off it (0 hides them): grows a hidden flame. */
  sc?: Record<string, number>;
  root: Vec3;
  rootRot: Vec3;
  expr?: Expr;
}

interface Ctx {
  H: number;
  key: string;
}

export interface Clip {
  name: string;
  dur: number;
  loop?: boolean;
  /** Expressions that suit the clip; a reaction picks one of these most of the time. */
  expr?: Expr[];
  fn: (t: number, k: Ctx) => Partial<Pose>;
}

const S = Math.sin;
const PI2 = Math.PI * 2;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (a: number, b: number, v: number) => {
  const x = clamp01((v - a) / (b - a));
  return x * x * (3 - 2 * x);
};
/** 0 -> 1 -> 0 over a one-shot of length d with ease in/out of `e` seconds. */
const env = (t: number, d: number, e = 0.25) => smooth(0, e, t) * (1 - smooth(d - e, d, t));
const pos = (v: number) => Math.max(0, v);

/* ----- people ----- */

const breathe = (t: number): Record<string, Vec3> => ({
  torso: [1.2 * S(t * 2.1), 0, 0],
  head: [1.5 * S(t * 0.9 + 1), 7 * S(t * 0.45), 2 * S(t * 0.7)],
  armL: [2 * S(t * 2.1 + 0.5), 0, 3 + 1.5 * S(t * 2.1)],
  armR: [2 * S(t * 2.1 + 0.8), 0, -3 - 1.5 * S(t * 2.1)],
  foreL: [-6, 0, 0],
  foreR: [-6, 0, 0],
});

const BIPED: Clip[] = [
  { name: 'idle', dur: 1, loop: true, fn: (t) => ({ j: breathe(t) }) },
  {
    name: 'nod', dur: 1.2, expr: ['happy', 'neutral'],
    fn: (t) => {
      const e = env(t, 1.2, 0.15);
      return { j: { ...breathe(t), head: [16 * e * pos(S(t * PI2 * 1.6)), 0, 0] } };
    },
  },
  {
    name: 'shake_head', dur: 1.3, expr: ['sad', 'angry', 'neutral'],
    fn: (t) => {
      const e = env(t, 1.3, 0.15);
      return { j: { ...breathe(t), head: [0, 24 * e * S(t * PI2 * 2), 0] } };
    },
  },
  {
    name: 'cry', dur: 2.4, expr: ['sad'],
    fn: (t) => {
      const e = env(t, 2.4, 0.3);
      const sob = S(t * PI2 * 2.5);
      return { j: { armL: [-55 * e, 0, 18 * e], armR: [-55 * e, 0, -18 * e], foreL: [-95 * e, 0, -25 * e], foreR: [-95 * e, 0, 25 * e], head: [14 * e + 4 * sob * e, 0, 0], torso: [8 * e + 2 * sob * e, 0, 0] } };
    },
  },
  // walk and run come from the figure's body plan (gaits.ts): a linear stance, the knee bent only in swing
  {
    name: 'wave', dur: 2.2, expr: ['happy', 'laugh', 'wink'],
    fn: (t) => {
      const e = env(t, 2.2, 0.3);
      return { j: { ...breathe(t), armR: [-15 * e, 0, -3 - 147 * e], foreR: [-6, 0, e * (-15 + 28 * S(t * 11))], head: [0, 0, 9 * e] } };
    },
  },
  {
    name: 'cheer', dur: 2.0, expr: ['laugh', 'happy'],
    fn: (t, k) => {
      const e = env(t, 2.0, 0.25);
      const hop = pos(S(t * PI2 * 1.5)) * e;
      return { j: { armL: [0, 0, 160 * e + 8 * S(t * 12)], armR: [0, 0, -160 * e - 8 * S(t * 12)], foreL: [0, 0, 10 * e], foreR: [0, 0, -10 * e], head: [-12 * e, 0, 0], shinL: [25 * hop, 0, 0], shinR: [25 * hop, 0, 0] }, root: [0, k.H * 0.09 * hop, 0] };
    },
  },
  {
    name: 'tada', dur: 2.0, expr: ['happy', 'laugh', 'wink'],
    fn: (t) => {
      const e = env(t, 2.0, 0.3);
      return { j: { armL: [0, 0, 95 * e + 4 * S(t * 3)], armR: [0, 0, -95 * e - 4 * S(t * 3)], foreL: [0, 0, 22 * e], foreR: [0, 0, -22 * e], torso: [-6 * e, 0, 0], head: [-10 * e, 0, 6 * e], legL: [0, 0, 6 * e], legR: [0, 0, -6 * e] } };
    },
  },
  {
    name: 'point', dur: 2.0, expr: ['determined', 'surprised', 'happy'],
    fn: (t) => {
      const e = env(t, 2.0, 0.25);
      return { j: { ...breathe(t), armR: [-25 * e, 0, -3 - 84 * e], foreR: [0, 0, -4 * e + 3 * S(t * 7) * e], head: [-4 * e, -32 * e, 0], torso: [0, -12 * e, 0], armL: [0, 0, 3 + 22 * e], foreL: [-6 - 60 * e, 0, -50 * e] } };
    },
  },
  {
    name: 'shrug', dur: 1.8, expr: ['thinking', 'sad', 'neutral'],
    fn: (t, k) => {
      const e = env(t, 1.8, 0.3);
      return { j: { armL: [-10 * e, 0, 12 * e], armR: [-10 * e, 0, -12 * e], foreL: [-35 * e, 0, 78 * e], foreR: [-35 * e, 0, -78 * e], head: [0, 0, 16 * e * S(Math.min(t, 0.9) * 1.8)] }, root: [0, k.H * 0.01 * e, 0] };
    },
  },
  {
    name: 'jump', dur: 1.3, expr: ['surprised', 'laugh', 'happy'],
    fn: (t, k) => {
      const crouch = smooth(0, 0.22, t) * (1 - smooth(0.22, 0.32, t)) + smooth(0.95, 1.08, t) * (1 - smooth(1.12, 1.3, t));
      const air = t > 0.3 && t < 1.0 ? S(((t - 0.3) / 0.7) * Math.PI) : 0;
      return {
        j: { legL: [-40 * crouch - 20 * air, 0, 4 * air], legR: [-40 * crouch - 20 * air, 0, -4 * air], shinL: [75 * crouch + 50 * air, 0, 0], shinR: [75 * crouch + 50 * air, 0, 0], torso: [18 * crouch, 0, 0], armL: [30 * crouch, 0, 150 * air], armR: [30 * crouch, 0, -150 * air], head: [-10 * air, 0, 0] },
        root: [0, k.H * (0.32 * air - 0.08 * crouch), 0],
      };
    },
  },
  {
    name: 'dance', dur: 2.6, expr: ['laugh', 'happy', 'wink'],
    fn: (t, k) => {
      const e = env(t, 2.6, 0.3);
      const f = t * PI2 * 1.6;
      const s = S(f);
      return {
        j: { torso: [0, 10 * s * e, -8 * s * e], armL: [0, 0, (70 + 70 * pos(s)) * e], armR: [0, 0, -(70 + 70 * pos(-s)) * e], foreL: [0, 0, 40 * e], foreR: [0, 0, -40 * e], head: [0, 12 * s * e, 10 * s * e], shinL: [25 * Math.abs(s) * e, 0, 0], shinR: [25 * Math.abs(s) * e, 0, 0], legL: [-12 * pos(s) * e, 0, 0], legR: [-12 * pos(-s) * e, 0, 0] },
        root: [k.H * 0.03 * s * e, k.H * 0.02 * Math.abs(Math.cos(f)) * e, 0],
        rootRot: [0, 0, 5 * s * e],
      };
    },
  },
  {
    name: 'think', dur: 2.4, expr: ['thinking'],
    fn: (t) => {
      const e = env(t, 2.4, 0.35);
      return { j: { ...breathe(t), armR: [-48 * e, 0, -3 - 8 * e], foreR: [-125 * e, 0, 22 * e], armL: [-30 * e, 0, 3 - 12 * e], foreL: [-80 * e, 0, -55 * e], head: [-10 * e, 18 * e, 9 * e + 3 * S(t * 2) * e] } };
    },
  },
  {
    name: 'scared', dur: 2.0, expr: ['scared', 'surprised'],
    fn: (t, k) => {
      const e = env(t, 2.0, 0.15);
      const sh = S(t * 55) * e;
      return { j: { legL: [-22 * e, 0, 6 * e], legR: [-22 * e, 0, -6 * e], shinL: [40 * e, 0, 0], shinR: [40 * e, 0, 0], torso: [14 * e, 0, 0], armL: [-65 * e, 0, 25 * e], armR: [-65 * e, 0, -25 * e], foreL: [-115 * e, 0, -20 * e], foreR: [-115 * e, 0, 20 * e], head: [6 * e, 0, 0] }, root: [k.H * 0.006 * sh, -k.H * 0.05 * e, 0] };
    },
  },
  {
    name: 'clap', dur: 2.0, expr: ['laugh', 'happy'],
    fn: (t, k) => {
      const e = env(t, 2.0, 0.25);
      const c = 0.5 + 0.5 * S(t * 15);
      return { j: { armL: [-55 * e, 0, 14 * e], armR: [-55 * e, 0, -14 * e], foreL: [-30 * e, 0, (-45 - 30 * c) * e], foreR: [-30 * e, 0, (45 + 30 * c) * e], head: [-6 * e, 0, 0] }, root: [0, k.H * 0.012 * Math.abs(S(t * 7.5)) * e, 0] };
    },
  },
  {
    name: 'bow', dur: 2.0, expr: ['happy', 'sleepy'],
    fn: (t) => {
      const e = env(t, 2.0, 0.45);
      return { j: { torso: [42 * e, 0, 0], head: [14 * e, 0, 0], armL: [-18 * e, 0, 3], armR: [-40 * e, 0, -3 + 18 * e], foreR: [-80 * e, 0, -30 * e], legL: [-4 * e, 0, 0], legR: [-4 * e, 0, 0] } };
    },
  },
  {
    name: 'facepalm', dur: 2.2, expr: ['sad', 'sleepy'],
    fn: (t) => {
      const e = env(t, 2.2, 0.3);
      return { j: { ...breathe(t), armR: [-62 * e, 0, -3 + 14 * e], foreR: [-128 * e, 0, 20 * e], head: [16 * e, 6 * e * S(t * 3), 0], torso: [6 * e, 0, 0] } };
    },
  },
  {
    name: 'stomp', dur: 1.8, expr: ['angry'],
    fn: (t, k) => {
      const e = env(t, 1.8, 0.2);
      const st = pos(S(t * PI2 * 2.2));
      return { j: { armL: [10 * e, 0, 14 * e], armR: [10 * e, 0, -14 * e], foreL: [-60 * e, 0, -40 * e], foreR: [-60 * e, 0, 40 * e], legR: [-35 * st * e, 0, 0], shinR: [45 * st * e, 0, 0], torso: [8 * e, 0, 0], head: [8 * e, 0, 0] }, root: [0, k.H * 0.01 * st * e, 0], rootRot: [0, 0, 1.5 * S(t * 40) * e * (1 - st)] };
    },
  },
  {
    name: 'laugh', dur: 2.0, expr: ['laugh'],
    fn: (t, k) => {
      const e = env(t, 2.0, 0.25);
      return { j: { torso: [-10 * e + 3 * S(t * 18) * e, 0, 0], head: [-14 * e, 0, 4 * S(t * 9) * e], armL: [-25 * e, 0, 10 * e], armR: [-25 * e, 0, -10 * e], foreL: [-70 * e, 0, -55 * e], foreR: [-70 * e, 0, 55 * e] }, root: [0, k.H * 0.008 * Math.abs(S(t * 18)) * e, 0] };
    },
  },
  {
    name: 'love', dur: 2.2, expr: ['love'],
    fn: (t) => {
      const e = env(t, 2.2, 0.3);
      return { j: { ...breathe(t), armL: [-40 * e, 0, 3], armR: [-40 * e, 0, -3], foreL: [-80 * e, 0, -55 * e], foreR: [-80 * e, 0, 55 * e], head: [0, 0, 14 * e + 4 * S(t * 3) * e], torso: [0, 0, 5 * S(t * 2.5) * e] } };
    },
  },
  {
    // the right fist out in front, thumb up, with a little nod
    name: 'thumbs_up', dur: 1.8, expr: ['happy', 'wink'],
    fn: (t) => {
      const e = env(t, 1.8, 0.25);
      return { j: { ...breathe(t), armR: [-52 * e, 0, -8 * e], foreR: [-84 * e, 0, 14 * e], head: [-6 * e + 4 * S(t * 6) * e, 0, 5 * e], torso: [0, -6 * e, 0] } };
    },
  },
  {
    name: 'hands_on_hips', dur: 2.0, expr: ['determined', 'angry', 'happy'],
    fn: (t) => {
      const e = env(t, 2.0, 0.3);
      return { j: { ...breathe(t), armR: [-6 * e, 0, -32 * e], foreR: [-10 * e, 0, 110 * e], armL: [-6 * e, 0, 32 * e], foreL: [-10 * e, 0, -110 * e], torso: [-5 * e, 0, 0], head: [-6 * e, 0, 6 * e * S(t * 2)] } };
    },
  },
  {
    name: 'salute', dur: 1.8, expr: ['determined'],
    fn: (t) => {
      const e = env(t, 1.8, 0.2);
      return { j: { armR: [-12 * e, 0, -72 * e], foreR: [-30 * e, 0, -118 * e], torso: [-3 * e, 0, 0], head: [-4 * e, 0, 0] } };
    },
  },
  {
    name: 'wink', dur: 1.2, expr: ['wink'],
    fn: (t) => {
      const e = env(t, 1.2, 0.2);
      return { j: { ...breathe(t), head: [-4 * e, 8 * e, 12 * e], torso: [0, 0, 3 * e] } };
    },
  },
  {
    name: 'yawn', dur: 2.4, expr: ['sleepy'],
    fn: (t) => {
      const e = env(t, 2.4, 0.5);
      return { j: { armL: [-10 * e, 0, 165 * e], armR: [-10 * e, 0, -165 * e], foreL: [0, 0, 20 * e], foreR: [0, 0, -20 * e], torso: [-10 * e, 0, 0], head: [-18 * e, 0, 0] } };
    },
  },
  {
    // what is held is held up before the eyes in both hands, the head bent to it and following the lines
    name: 'read', dur: 2.6, expr: ['thinking', 'happy'],
    fn: (t) => {
      const e = env(t, 2.6, 0.35);
      return { j: { ...breathe(t), armL: [-50 * e, 0, 8 * e], armR: [-50 * e, 0, -8 * e], foreL: [-58 * e, 0, -32 * e], foreR: [-58 * e, 0, 32 * e], torso: [4 * e, 0, 0], head: [(14 + 3 * S(t * 5)) * e, 12 * S(t * PI2 * 0.6) * e, 0] } };
    },
  },
  {
    // both hands cupped round the mouth, leaning into a call
    name: 'shout', dur: 1.6, expr: ['surprised', 'scared'],
    fn: (t, k) => {
      const e = env(t, 1.6, 0.2);
      const beat = pos(S(t * PI2 * 2.5));
      return { j: { armL: [-58 * e, 0, 10 * e], armR: [-58 * e, 0, -10 * e], foreL: [-122 * e, 0, -30 * e], foreR: [-122 * e, 0, 30 * e], torso: [(-6 + 6 * beat) * e, 0, 0], head: [(-10 + 4 * beat) * e, 0, 0] }, root: [0, k.H * 0.008 * beat * e, 0] };
    },
  },
];

/* ----- four legs ----- */

const QUAD: Clip[] = [
  {
    name: 'idle', dur: 1, loop: true,
    fn: (t) => ({ j: { tail: [6 * S(t * 1.3), 18 * S(t * 2.2), 0], head: [3 * S(t * 0.6), 14 * S(t * 0.35), 0], earL: [0, 0, 4 * S(t * 1.7)], earR: [0, 0, -4 * S(t * 1.7)], body: [0.8 * S(t * 2), 0, 0] } }),
  },
  {
    name: 'walk', dur: 1 / 1.6, loop: true,
    fn: (t, k) => {
      const s = S(t * PI2 * 1.6);
      return { j: { legFL: [-24 * s, 0, 0], legBR: [-24 * s, 0, 0], legFR: [24 * s, 0, 0], legBL: [24 * s, 0, 0], head: [4 * S(t * PI2 * 3.2), 0, 0], tail: [8 * s, 10 * s, 0] }, root: [0, k.H * 0.012 * Math.abs(Math.cos(t * PI2 * 1.6)), 0] };
    },
  },
  {
    name: 'run', dur: 1 / 2.4, loop: true,
    fn: (t, k) => {
      const f = t * PI2 * 2.4;
      return { j: { legFL: [-42 * S(f), 0, 0], legFR: [-42 * S(f + 0.4), 0, 0], legBL: [-42 * S(f - 1.9), 0, 0], legBR: [-42 * S(f - 1.5), 0, 0], body: [7 * S(f), 0, 0], head: [-6 * S(f), 0, 0], tail: [-25, 0, 0], earL: [-20, 0, 0], earR: [-20, 0, 0] }, root: [0, k.H * 0.05 * Math.abs(S(f)), 0] };
    },
  },
  {
    name: 'hop', dur: 1.1,
    fn: (t, k) => {
      const air = t > 0.15 && t < 0.85 ? S(((t - 0.15) / 0.7) * Math.PI) : 0;
      const crouch = smooth(0, 0.12, t) * (1 - smooth(0.12, 0.2, t));
      return { j: { legFL: [-35 * air, 0, 0], legFR: [-35 * air, 0, 0], legBL: [35 * air, 0, 0], legBR: [35 * air, 0, 0], body: [-12 * air + 6 * crouch, 0, 0], tail: [-30 * air, 0, 0] }, root: [0, k.H * (0.35 * air - 0.05 * crouch), 0] };
    },
  },
  {
    name: 'wag', dur: 2.0, expr: ['happy'],
    fn: (t, k) => {
      const e = env(t, 2.0, 0.2);
      return { j: { tail: [-15 * e, 45 * S(t * 22) * e, 0], body: [0, 0, 4 * S(t * 11) * e], head: [-8 * e, 0, 12 * S(t * 5) * e], earL: [0, 0, 18 * S(t * 11) * e], earR: [0, 0, -18 * S(t * 11) * e] }, root: [0, k.H * 0.03 * pos(S(t * PI2 * 2)) * e, 0] };
    },
  },
  {
    name: 'look', dur: 2.2,
    fn: (t) => {
      const e = env(t, 2.2, 0.3);
      return { j: { head: [-6 * e, 55 * e, 8 * e], neck: [-6 * e, 15 * e, 0], earL: [-15 * e, 0, 0], earR: [-15 * e, 0, 0], tail: [0, 25 * S(t * 6) * e, 0] } };
    },
  },
  {
    name: 'shake', dur: 1.4,
    fn: (t) => {
      const e = env(t, 1.4, 0.15);
      return { j: { body: [0, 0, 10 * S(t * 30) * e], head: [0, 0, -16 * S(t * 30) * e], earL: [0, 0, 30 * S(t * 30) * e], earR: [0, 0, -30 * S(t * 30) * e], tail: [0, 30 * S(t * 30) * e, 0] } };
    },
  },
  {
    name: 'graze', dur: 2.6,
    fn: (t) => {
      const e = env(t, 2.6, 0.5);
      return { j: { neck: [55 * e, 0, 0], head: [25 * e + 6 * S(t * 12) * e, 0, 0], tail: [0, 25 * S(t * 3) * e, 0] } };
    },
  },
  {
    // a play bow: chest down between front legs stretched out ahead, rump up, tail going
    name: 'bow', dur: 2.0, expr: ['happy'],
    fn: (t, k) => {
      const e = env(t, 2.0, 0.4);
      return { j: { body: [20 * e, 0, 0], legFL: [-70 * e, 0, 0], legFR: [-70 * e, 0, 0], legBL: [-24 * e, 0, 0], legBR: [-24 * e, 0, 0], neck: [-18 * e, 0, 0], head: [-14 * e, 0, 0], tail: [-25 * e, 40 * S(t * 18) * e, 0] }, root: [0, -k.H * 0.04 * e, 0] };
    },
  },
  {
    name: 'rear', dur: 1.8,
    fn: (t, k) => {
      const e = env(t, 1.8, 0.4);
      return { j: { body: [-32 * e, 0, 0], legFL: [-70 * e + 25 * S(t * 12) * e, 0, 0], legFR: [-60 * e - 25 * S(t * 12) * e, 0, 0], legBL: [30 * e, 0, 0], legBR: [30 * e, 0, 0], neck: [-20 * e, 0, 0], head: [-10 * e, 0, 0], tail: [-20 * e, 0, 0] }, root: [0, k.H * 0.12 * e, 0] };
    },
  },
];

/* ----- birds ----- */

const BIRD: Clip[] = [
  { name: 'idle', dur: 1, loop: true, fn: (t) => ({ j: { head: [0, 30 * Math.sign(S(t * 0.9)) * (Math.abs(S(t * 0.9)) > 0.5 ? 1 : 0), 0], tail: [4 * S(t * 2), 0, 0] } }) },
  {
    name: 'walk', dur: 1 / 2, loop: true,
    fn: (t, k) => {
      const s = S(t * PI2 * 2);
      return { j: { legL: [-28 * s, 0, 0], legR: [28 * s, 0, 0], head: [8 * S(t * PI2 * 4), 0, 0], body: [3 * s, 0, 3 * s] }, root: [0, k.H * 0.02 * Math.abs(Math.cos(t * PI2 * 2)), 0] };
    },
  },
  {
    name: 'run', dur: 1 / 3.2, loop: true,
    fn: (t, k) => {
      const s = S(t * PI2 * 3.2);
      return { j: { legL: [-40 * s, 0, 0], legR: [40 * s, 0, 0], body: [14, 0, 0], wingL: [0, 0, 30 + 15 * s], wingR: [0, 0, -30 - 15 * s], head: [-10, 0, 0] }, root: [0, k.H * 0.04 * Math.abs(Math.cos(t * PI2 * 3.2)), 0] };
    },
  },
  {
    name: 'peck', dur: 1.6,
    fn: (t) => {
      const e = env(t, 1.6, 0.2);
      const p = pos(S(t * PI2 * 2.5));
      return { j: { body: [32 * p * e, 0, 0], head: [30 * p * e, 0, 0], tail: [-15 * p * e, 0, 0] } };
    },
  },
  {
    name: 'flap', dur: 1.6,
    fn: (t, k) => {
      const e = env(t, 1.6, 0.15);
      const w = 50 + 40 * S(t * 30);
      return { j: { wingL: [0, 0, w * e], wingR: [0, 0, -w * e], tail: [-20 * e, 0, 0], head: [-15 * e, 0, 0] }, root: [0, k.H * 0.25 * S(clamp01(t / 1.6) * Math.PI) * e, 0] };
    },
  },
  {
    name: 'crow', dur: 2.0,
    fn: (t) => {
      const e = env(t, 2.0, 0.35);
      return { j: { body: [-22 * e, 0, 0], head: [-40 * e, 0, 0], wingL: [0, 0, 35 * e], wingR: [0, 0, -35 * e], tail: [-15 * e, 0, 0] } };
    },
  },
];

/* ----- dragons ----- */

/** Wings in flight: a flap at `hz` with amplitude `amp`; the outer panel lags so the tips fold on the upstroke. */
const flapWings = (t: number, hz: number, amp: number): Record<string, Vec3> => {
  const f = t * PI2 * hz;
  return { wingL: [0, 0, amp * S(f)], wingR: [0, 0, -amp * S(f)], wingTipL: [0, 0, amp * 0.7 * S(f - 0.9)], wingTipR: [0, 0, -amp * 0.7 * S(f - 0.9)] };
};
/** Tail and neck swaying in a travelling wave. */
const sinuous = (t: number, amp: number): Record<string, Vec3> => ({
  tail1: [amp * 0.4 * S(t * 1.6), amp * S(t * 1.2), 0],
  tail2: [amp * 0.4 * S(t * 1.6 - 0.7), amp * 1.2 * S(t * 1.2 - 0.7), 0],
  tail3: [amp * 0.4 * S(t * 1.6 - 1.4), amp * 1.4 * S(t * 1.2 - 1.4), 0],
  tail4: [amp * 0.4 * S(t * 1.6 - 2.1), amp * 1.6 * S(t * 1.2 - 2.1), 0],
  neck1: [amp * 0.25 * S(t * 0.8), amp * 0.3 * S(t * 0.6), 0],
  head: [-amp * 0.2 * S(t * 0.8), amp * 0.6 * S(t * 0.5 + 1), 0],
});
/** Wings folded along the back, for standing and walking. */
const folded: Record<string, Vec3> = { wingL: [0, 62, -46], wingR: [0, -62, 46], wingTipL: [0, 70, -10], wingTipR: [0, -70, 10] };
const tucked: Record<string, Vec3> = { legFL: [38, 0, 0], legFR: [38, 0, 0], legBL: [52, 0, 0], legBR: [52, 0, 0] };

const DRAGON: Clip[] = [
  { name: 'idle', dur: 1, loop: true, fn: (t) => ({ j: { ...sinuous(t, 6), ...folded, body: [1 * S(t * 1.8), 0, 0], jaw: [2 + 2 * S(t * 1.8), 0, 0] } }) },
  {
    name: 'walk', dur: 1 / 1.3, loop: true,
    fn: (t, k) => {
      const s = S(t * PI2 * 1.3);
      return { j: { ...sinuous(t, 8), ...folded, legFL: [-22 * s, 0, 0], legBR: [-22 * s, 0, 0], legFR: [22 * s, 0, 0], legBL: [22 * s, 0, 0], body: [0, 0, 2 * s] }, root: [0, k.H * 0.01 * Math.abs(Math.cos(t * PI2 * 1.3)), 0] };
    },
  },
  {
    name: 'run', dur: 1 / 2, loop: true,
    fn: (t, k) => {
      const f = t * PI2 * 2;
      return { j: { ...sinuous(t, 10), ...folded, legFL: [-38 * S(f), 0, 0], legFR: [-38 * S(f + 0.4), 0, 0], legBL: [-38 * S(f - 1.9), 0, 0], legBR: [-38 * S(f - 1.5), 0, 0], body: [5 * S(f), 0, 0] }, root: [0, k.H * 0.03 * Math.abs(S(f)), 0] };
    },
  },
  {
    // in the air and nearly still: slow deep flaps, the body rising on each downstroke
    name: 'hover', dur: 1, loop: true,
    fn: (t, k) => ({ j: { ...sinuous(t, 9), ...flapWings(t, 1.25, 40), ...tucked, body: [-4 + 3 * S(t * PI2 * 1.25 + 1.6), 0, 0] }, root: [0, -k.H * 0.05 * Math.cos(t * PI2 * 1.25), 0] }),
  },
  {
    // flying somewhere: quicker flaps, nose down a little, legs and tail streaming behind
    name: 'fly', dur: 1, loop: true,
    fn: (t, k) => ({ j: { ...sinuous(t, 6), ...flapWings(t, 1.7, 46), legFL: [55, 0, 0], legFR: [55, 0, 0], legBL: [70, 0, 0], legBR: [70, 0, 0], body: [7, 0, 2 * S(t * 1.7)], neck1: [12, 0, 0] }, root: [0, -k.H * 0.035 * Math.cos(t * PI2 * 1.7), 0] }),
  },
  {
    name: 'roar', dur: 2.0,
    fn: (t, k) => {
      const e = env(t, 2.0, 0.3);
      const shake = S(t * 34) * e;
      return { j: { neck1: [-26 * e, 0, 0], neck2: [-16 * e, 0, 0], head: [-18 * e + 4 * shake, 0, 0], jaw: [38 * e, 0, 0], wingL: [0, 0, 28 * e + 6 * shake], wingR: [0, 0, -28 * e - 6 * shake], tail1: [-18 * e, 0, 0], tail2: [-10 * e, 14 * shake, 0] }, root: [0, k.H * 0.02 * e, 0] };
    },
  },
  {
    name: 'breathe', dur: 2.6,
    fn: (t) => {
      const e = env(t, 2.6, 0.35);
      const fire = smooth(0.3, 0.6, t) * (1 - smooth(2.1, 2.5, t));
      return {
        j: { neck1: [14 * e, 0, 0], neck2: [-6 * e, 0, 0], head: [6 * e + 2 * S(t * 25) * fire, 0, 0], jaw: [32 * e, 0, 0], body: [-6 * e, 0, 0] },
        sc: { flame: fire * (0.85 + 0.15 * S(t * 41)), flameCore: fire * (0.8 + 0.2 * S(t * 33 + 1)) },
      };
    },
  },
  {
    name: 'flap', dur: 1.8,
    fn: (t, k) => {
      const e = env(t, 1.8, 0.2);
      return { j: { ...flapWings(t, 2.8, 58 * e), tail1: [-15 * e, 0, 0], head: [-12 * e, 0, 0], jaw: [12 * e, 0, 0] }, root: [0, k.H * 0.22 * S(clamp01(t / 1.8) * Math.PI), 0] };
    },
  },
  {
    name: 'roll', dur: 1.6,
    fn: (t) => {
      const e = env(t, 1.6, 0.25);
      return { j: { wingL: [0, 0, 30 * e], wingR: [0, 0, -30 * e], tail1: [-10 * e, 0, 0] }, rootRot: [0, 0, 360 * smooth(0.2, 1.35, t)] };
    },
  },
];

/* ----- fish, bugs, snakes ----- */

const FISH: Clip[] = [
  { name: 'idle', dur: 1, loop: true, fn: (t, k) => ({ j: { tail: [0, 22 * S(t * 3.2), 0], finL: [0, 0, 18 * S(t * 5)], finR: [0, 0, -18 * S(t * 5)], body: [0, 5 * S(t * 3.2 + 1.5), 0] }, root: [0, k.H * 0.06 * S(t * 1.3), 0] }) },
  { name: 'walk', dur: 1, loop: true, fn: (t) => ({ j: { tail: [0, 32 * S(t * 6), 0], body: [0, 8 * S(t * 6 + 1.5), 0], finL: [0, 0, 25 * S(t * 8)], finR: [0, 0, -25 * S(t * 8)] } }) },
  { name: 'run', dur: 1, loop: true, fn: (t) => ({ j: { tail: [0, 40 * S(t * 10), 0], body: [0, 10 * S(t * 10 + 1.5), 0] } }) },
  { name: 'flip', dur: 1.2, fn: (t, k) => ({ j: { tail: [0, 40 * S(t * 12), 0] }, root: [0, k.H * 1.2 * S(clamp01(t / 1.2) * Math.PI), 0], rootRot: [-360 * smooth(0.1, 1.0, t), 0, 0] }) },
  { name: 'dart', dur: 1.2, fn: (t, k) => ({ j: { tail: [0, 45 * S(t * 16), 0] }, root: [0, 0, k.H * 2 * S(clamp01(t / 1.2) * Math.PI)] }) },
  { name: 'spin', dur: 1.2, fn: (t) => ({ j: { tail: [0, 30 * S(t * 10), 0] }, rootRot: [0, 360 * smooth(0.1, 1.1, t), 0] }) },
];

const wingBeat = (t: number, hz: number, amp: number): Record<string, Vec3> => ({ wingL: [0, 0, amp * S(t * PI2 * hz)], wingR: [0, 0, -amp * S(t * PI2 * hz)] });
const legsScurry = (t: number, hz: number, amp: number): Record<string, Vec3> => {
  const j: Record<string, Vec3> = {};
  for (let i = 0; i < 4; i++) {
    const ph = (i % 2) * Math.PI;
    j[`leg${i}L`] = [0, amp * S(t * PI2 * hz + ph), 0];
    j[`leg${i}R`] = [0, -amp * S(t * PI2 * hz + ph + Math.PI), 0];
  }
  return j;
};
const BUG: Clip[] = [
  { name: 'idle', dur: 1, loop: true, fn: (t) => ({ j: { ...wingBeat(t, 0.7, 8), antennaL: [6 * S(t * 2), 0, 0], antennaR: [6 * S(t * 2 + 1), 0, 0], abdomen: [3 * S(t * 1.5), 0, 0] } }) },
  { name: 'walk', dur: 1, loop: true, fn: (t) => ({ j: { ...legsScurry(t, 3, 20), ...wingBeat(t, 0.7, 6) } }) },
  { name: 'run', dur: 1, loop: true, fn: (t) => ({ j: { ...legsScurry(t, 6, 25) } }) },
  { name: 'hop', dur: 0.9, fn: (t, k) => ({ j: { ...wingBeat(t, 12, 35) }, root: [0, k.H * 1.2 * S(clamp01(t / 0.9) * Math.PI), 0] }) },
  { name: 'flutter', dur: 1.6, fn: (t, k) => ({ j: { ...wingBeat(t, 14, 45 * env(t, 1.6, 0.2)) }, root: [0, k.H * 1.6 * S(clamp01(t / 1.6) * Math.PI), 0] }) },
  { name: 'spin', dur: 1.2, fn: (t) => ({ j: { ...legsScurry(t, 8, 25) }, rootRot: [0, 360 * smooth(0.1, 1.1, t), 0] }) },
];

const slither = (t: number, amp: number, hz: number): Record<string, Vec3> => {
  const j: Record<string, Vec3> = {};
  for (let i = 0; i < 8; i++) j[`seg${i}`] = [0, 0, amp * S(t * PI2 * hz - i * 0.8)];
  return j;
};
const SNAKE: Clip[] = [
  { name: 'idle', dur: 1, loop: true, fn: (t) => ({ j: { ...slither(t, 6, 0.4), head: [4 * S(t * 1.1), 12 * S(t * 0.5), 0] }, sc: { tongue: S(t * 2.3) > 0.85 ? 1 : 0.25 } }) },
  { name: 'walk', dur: 1, loop: true, fn: (t) => ({ j: slither(t, 14, 1.2), sc: { tongue: 0.25 } }) },
  { name: 'run', dur: 1, loop: true, fn: (t) => ({ j: slither(t, 18, 2.2), sc: { tongue: 0.25 } }) },
  {
    name: 'strike', dur: 1.4,
    fn: (t) => {
      const e = smooth(0.15, 0.3, t) * (1 - smooth(0.5, 1.2, t));
      return { j: { seg6: [-20 * e, 0, 0], seg7: [-25 * e, 0, 0], head: [30 * e, 0, 0] }, sc: { tongue: 0.3 + 0.7 * e } };
    },
  },
  { name: 'hiss', dur: 1.8, fn: (t) => ({ j: { seg6: [-15 * env(t, 1.8), 0, 0], seg7: [-20 * env(t, 1.8), 0, 0], head: [-10 * env(t, 1.8), 0, 0] }, sc: { tongue: S(t * 30) > 0 ? 1 : 0.4 } }) },
];

/* ----- props ----- */

const sway = (t: number, amp: number): Record<string, Vec3> => ({ top: [0, 0, amp * S(t * 0.9)], head: [0, 0, amp * 1.5 * S(t * 1.3)], stem: [0, 0, amp * 0.8 * S(t * 1.1)] });

const PROP: Clip[] = [
  // plants sway (rotors, fans and propellers turn by their spinner anchors, and wheels by the distance travelled:
  // see samplePose)
  { name: 'idle', dur: 1, loop: true, fn: (t, k) => ({ j: { ...(k.key === 'tree' || k.key === 'pine tree' || k.key === 'bush' || k.key === 'flower' ? sway(t, 1.5) : { top: [0, 0, 1.2 * S(t * 0.9)] }) } }) },
  {
    name: 'jiggle', dur: 1.2,
    fn: (t) => {
      const d = Math.exp(-t * 3.2) * clamp01(t * 12);
      return { rootRot: [0, 0, 7 * S(t * 20) * d], j: { top: [0, 0, 6 * S(t * 16) * d], head: [0, 0, 14 * S(t * 16) * d], stem: [0, 0, 10 * S(t * 14) * d] } };
    },
  },
  {
    name: 'door', dur: 2.6,
    fn: (t) => {
      const e = env(t, 2.6, 0.5);
      return { j: { door: [0, -100 * e, 0] } };
    },
  },
  {
    name: 'lid', dur: 2.2,
    fn: (t) => ({ j: { lid: [-95 * env(t, 2.2, 0.4), 0, 0] } }),
  },
  {
    name: 'crank', dur: 2.8,
    fn: (t) => {
      const up = S(clamp01(t / 2.8) * Math.PI);
      return { j: { crank: [t < 1.4 ? -t * 400 : -(2.8 - t) * 400, 0, 0] }, t: { bucket: [0, -0.35 + 0.35 * (1 - up), 0] } };
    },
  },
  {
    name: 'roll', dur: 1.6,
    fn: (t) => {
      const e = env(t, 1.6, 0.3);
      return { j: { wheel: [t * 540 * e, 0, 0] }, rootRot: [-8 * e, 0, 0] };
    },
  },
  {
    name: 'spin', dur: 1.2,
    fn: (t) => ({ rootRot: [0, 360 * smooth(0, 1.2, t), 0] }),
  },
];

const CLIPS: Record<Rig, Clip[]> = { biped: BIPED, quad: QUAD, bird: BIRD, dragon: DRAGON, fish: FISH, bug: BUG, snake: SNAKE, prop: PROP };

/** Reactions a click can trigger, by rig (props pick per kind). */
export function reactionsFor(fig: Figure): string[] {
  switch (fig.rig) {
    case 'biped':
      return ['wave', 'cheer', 'tada', 'point', 'shrug', 'jump', 'dance', 'think', 'scared', 'clap', 'bow', 'facepalm', 'stomp', 'laugh', 'love', 'yawn'];
    case 'quad':
      return fig.key === 'horse' ? ['rear', 'hop', 'look', 'shake', 'graze'] : fig.key === 'dog' ? ['wag', 'hop', 'look', 'shake'] : ['hop', 'look', 'shake', 'graze', 'wag'];
    case 'bird':
      return ['flap', 'peck', 'crow', 'peck'];
    case 'dragon':
      return ['roar', 'breathe', 'breathe', 'flap', 'roll'];
    case 'fish':
      return ['flip', 'dart', 'spin'];
    case 'bug':
      return fig.parts.some((p) => p.name === 'wingL') ? ['flutter', 'hop', 'spin'] : ['hop', 'spin'];
    case 'snake':
      return ['strike', 'hiss'];
    case 'prop':
      if (fig.parts.some((p) => p.name === 'door')) return ['door'];
      if (fig.parts.some((p) => p.name === 'crank')) return ['crank'];
      if (fig.parts.some((p) => p.name === 'lid')) return ['lid', 'jiggle'];
      if (fig.parts.some((p) => p.name === 'wheel' || /^wheel[A-Z0-9_]/.test(p.name))) return ['roll', 'jiggle'];
      if (fig.heightM < 1.2) return ['spin', 'jiggle', 'jiggle'];
      return ['jiggle'];
  }
}

export function clipNames(rig: Rig): string[] {
  return CLIPS[rig].map((c) => c.name);
}

/** One-shot and looping wing clips a rig of its own keeps (a bird's flap, a dragon's hover); the body plan's fill
 *  in for every other winged figure. */
const WING_CLIPS = new Set(['flap', 'hover', 'fly']);
const clipMemo = new WeakMap<Figure, Map<string, Clip>>();

/** A wingless person's flap: arms out like wings (or a penguin's flippers), beating, a little bounce on each beat. */
const ARM_FLAP: Clip = {
  name: 'flap', dur: 1.6, expr: ['happy', 'laugh'],
  fn: (t, k) => {
    const e = env(t, 1.6, 0.2);
    const beat = S(t * PI2 * 2.5);
    const a = (60 + 30 * beat) * e;
    return { j: { armL: [0, 0, a], armR: [0, 0, -a], foreL: [0, 0, -14 * beat * e], foreR: [0, 0, 14 * beat * e], head: [-8 * e, 0, 0] }, root: [0, k.H * 0.02 * pos(beat) * e, 0] };
  },
};

/** Every clip a figure can play, by name: its rig's, with the body plan's locomotion (walk, run, hopping) over
 *  them and the plan's wing clips where the rig has none (gaits.ts); a wingless person flaps their arms. */
export function clipsOf(fig: Figure): Map<string, Clip> {
  let m = clipMemo.get(fig);
  if (m) return m;
  m = new Map(CLIPS[fig.rig].map((c) => [c.name, c]));
  for (const [name, c] of planClips(fig)) if (!(WING_CLIPS.has(name) && m.has(name))) m.set(name, c);
  if (fig.rig === 'biped' && !m.has('flap')) m.set('flap', ARM_FLAP);
  clipMemo.set(fig, m);
  return m;
}

export function clipNamesOf(fig: Figure): string[] {
  return [...clipsOf(fig).keys()];
}

function findClip(fig: Figure, name: string): Clip | undefined {
  return clipsOf(fig).get(name);
}

/** A clip's length in seconds (one cycle of a loop); the rig's first clip's for a name it lacks, as samplePose. */
export function clipDuration(fig: Figure, name: string): number {
  return (findClip(fig, name) ?? CLIPS[fig.rig][0]).dur;
}

export function samplePose(fig: Figure, name: string, t: number): Pose {
  const clip = findClip(fig, name) ?? CLIPS[fig.rig][0];
  // loops run on continuous time (wrapping would jump any sine that is not a whole number of cycles per loop)
  const time = clip.loop ? t : Math.min(t, clip.dur);
  const p = clip.fn(time, { H: fig.heightM, key: fig.key });
  const j = p.j ?? {};
  // a clip's "wheel" (a prop's roll) turns every wheel, each about its own axle
  const w = j.wheel;
  if (w && !fig.parts.some((q) => q.name === 'wheel')) {
    delete j.wheel;
    for (const s of wheelsOf(fig)) {
      const v: Vec3 = j[s.on] ? [...j[s.on]] : [0, 0, 0];
      v[s.i] += s.sign * w[0];
      j[s.on] = v;
    }
  }
  // standing about, rotors, fans and propellers with no switch of their own keep turning
  if (clip.name === 'idle')
    for (const s of idleSpinners(fig)) {
      const v: Vec3 = j[s.on] ? [...j[s.on]] : [0, 0, 0];
      v[s.i] += s.sign * s.rate * t;
      j[s.on] = v;
    }
  return { j, t: p.t, sc: p.sc, root: p.root ?? [0, 0, 0], rootRot: p.rootRot ?? [0, 0, 0], expr: p.expr };
}

/** The pose of an engine clip (`Transient.clip`) at its phase: what a view or `poseOf` shows of a move. */
export function clipPose(fig: Figure, clip: { name: string; phase: number }): Pose {
  const c = findClip(fig, clip.name);
  return samplePose(fig, clip.name, c?.loop ? clip.phase * c.dur : 0);
}

/** Degrees a second an idle spinner turns, by its host's kind: a rotor spins flat and fast (a helicopter's, a
 *  ceiling fan's), a fan or propeller facing you a little slower (a windmill, a pinwheel). */
const SPIN_RATE: Partial<Record<PartKind, number>> = { rotor: 420, fan: 300, propeller: 300 };
const spinMemo = new WeakMap<Figure, Array<{ on: string; i: 0 | 1 | 2; sign: 1 | -1; rate: number }>>();
function idleSpinners(fig: Figure): Array<{ on: string; i: 0 | 1 | 2; sign: 1 | -1; rate: number }> {
  let list = spinMemo.get(fig);
  if (list) return list;
  list = [];
  const g = restGeometry(fig);
  for (const a of anchorsOf(fig).list) {
    if (a.type !== 'spinner' || !a.on || !a.n) continue;
    const part = fig.parts.find((p) => p.name === a.on);
    const rate = a.kind ? SPIN_RATE[a.kind] : undefined;
    if (!part || part.mover || !rate) continue;
    const f = g.frames.get(a.on)!;
    const t = turnAbout(fig, a.on, apply(f.R, a.n));
    list.push({ on: a.on, i: t.i, sign: t.sign, rate });
  }
  spinMemo.set(fig, list);
  return list;
}

/* ----- strides and the choice of gait ----- */

/** A man's leg (hip to sole, his hip anchor's len), metres: Froude speeds are scaled from his (§7.5; the design's
 *  0.648 m was measured before the anchors were, which round his to 0.646). */
export const MAN_LEG = 0.646;
/** Walking never drops below this (decision 4(b)); a walker stepping faster than CADENCE_MAX cycles a second hops,
 *  or flutters if it has wings. */
export const WALK_FLOOR = 0.6;
export const CADENCE_MAX = 4;
const G = 9.81;

const strideByShape = new Map<string, number>();
const strideByFig = new WeakMap<Figure, Map<string, number>>();

/** A hash of a figure's proportions: parts, joints, sizes and turns (strides are shared by figures that match). */
function shapeHash(fig: Figure): number {
  const r = (v: number) => Math.round(v * 1e4);
  return hash32(...fig.parts.flatMap((p) => [p.name, p.parent ?? '', ...p.at.map(r), ...p.size.map(r), ...(p.rot ?? [0, 0, 0]).map(r), ...(p.off ?? [0, 0, 0]).map(r), p.shape]));
}

/**
 * How far a figure travels in one cycle of a legged clip at scale 1, sampled through `solve()` (§7.5, never a
 * formula): over 64 steps of the cycle, the median backward step of the feet while they are down (within 1% of a
 * leg of their lowest), times the steps in a cycle. Cached by rig, clip and proportions. 0 when the clip has no
 * feet to measure.
 */
export function strideOf(fig: Figure, name: string): number {
  let mine = strideByFig.get(fig);
  const hit = mine?.get(name);
  if (hit !== undefined) return hit;
  const key = `${fig.rig}|${name}|${shapeHash(fig)}`;
  let v = strideByShape.get(key);
  if (v === undefined) {
    v = sampleStride(fig, name);
    strideByShape.set(key, v);
  }
  if (!mine) strideByFig.set(fig, (mine = new Map()));
  mine.set(name, v);
  return v;
}

function sampleStride(fig: Figure, name: string): number {
  const clip = findClip(fig, name);
  const feet = anchorsOf(fig).list.filter((a) => a.type === 'foot');
  if (!clip?.loop || !feet.length) return 0;
  const N = 64;
  const ys: number[][] = feet.map(() => []);
  const zs: number[][] = feet.map(() => []);
  // only the feet and what they hang from need solving
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const need = new Set<string>();
  for (const a of feet) for (let n: string | undefined = a.on; n && !need.has(n); n = byName.get(n)?.parent) need.add(n);
  const legs: Figure = { ...fig, parts: fig.parts.filter((p) => need.has(p.name)) };
  for (let k = 0; k < N; k++) {
    const frames = solve(legs, samplePose(fig, name, (k / N) * clip.dur));
    feet.forEach((a, i) => {
      const at = anchorPosed(fig, a, frames).at;
      ys[i].push(at[1]);
      zs[i].push(at[2]);
    });
  }
  const tol = 0.01 * legLength(fig);
  const steps: number[] = [];
  feet.forEach((_, i) => {
    const low = Math.min(...ys[i]);
    for (let k = 0; k < N; k++) {
      const k2 = (k + 1) % N;
      if (ys[i][k] <= low + tol && ys[i][k2] <= low + tol) steps.push(zs[i][k] - zs[i][k2]);
    }
  });
  if (!steps.length) return 0;
  steps.sort((a, b) => a - b);
  return Math.max(0, steps[steps.length >> 1] * N);
}

/** Metres a figure travels per cycle of a locomotion clip at `scale` and speed `v`; 0 for clips that keep time
 *  rather than distance (idle, hover, fly). Fish swim 0.7 and snakes slither 0.5 body lengths a cycle. */
export function cycleLength(fig: Figure, name: string, scale: number, v: number): number {
  if (name === 'hopping' || name === 'fluttering') return Math.max(strideOf(fig, 'walk') * scale, v / CADENCE_MAX);
  if (name !== 'walk' && name !== 'run') return 0;
  const g = gaitOf(fig);
  if (g?.plan === 'fish') return 0.7 * g.body * scale;
  if (g?.plan === 'snake') return 0.5 * g.body * scale;
  return strideOf(fig, name) * scale;
}

export type Locomotion = 'idle' | 'walk' | 'run' | 'hover' | 'fly' | 'hopping' | 'fluttering';

/**
 * The locomotion for a figure at `scale` moving at `v` m/s (§7.5): idle when still; hover and fly in the air for
 * anything with wings; else walk, or run past Froude number 0.5 (0.55 from a walk, back below 0.45 from a run). A
 * legged walker whose cadence would pass 4 cycles a second hops instead (birds too), or flutters with wings. Plans
 * of more than four legs with no wings scurry at any cadence (a spider keeps its wave gait).
 */
export function chooseLocomotion(fig: Figure, scale: number, v: number, prev?: string, air = false): Locomotion {
  const wings = hasWings(fig);
  if (air && wings) return v < 0.5 ? 'hover' : 'fly';
  if (v < 0.1) return 'idle';
  const fr = (v * v) / (G * legLength(fig) * Math.max(1e-3, scale));
  const name: Locomotion = fr > (prev === 'run' ? 0.45 : prev === 'walk' ? 0.55 : 0.5) ? 'run' : 'walk';
  const g = gaitOf(fig);
  if (!g || g.legs.length < 2 || (g.legs.length > 4 && !wings)) return name;
  const stride = strideOf(fig, name) * scale;
  if (stride > 0 && v / stride > CADENCE_MAX) return wings && g.plan !== 'bird' ? 'fluttering' : 'hopping';
  return name;
}

function blend(a: Pose, b: Pose, w: number): Pose {
  if (w <= 0) return a;
  if (w >= 1) return b;
  const lerp3 = (x: Vec3 | undefined, y: Vec3 | undefined): Vec3 => {
    const p = x ?? [0, 0, 0];
    const q = y ?? [0, 0, 0];
    return [p[0] + (q[0] - p[0]) * w, p[1] + (q[1] - p[1]) * w, p[2] + (q[2] - p[2]) * w];
  };
  const j: Record<string, Vec3> = {};
  for (const k of new Set([...Object.keys(a.j), ...Object.keys(b.j)])) j[k] = lerp3(a.j[k], b.j[k]);
  let t: Record<string, Vec3> | undefined;
  if (a.t || b.t) {
    t = {};
    for (const k of new Set([...Object.keys(a.t ?? {}), ...Object.keys(b.t ?? {})])) t[k] = lerp3(a.t?.[k], b.t?.[k]);
  }
  let sc: Record<string, number> | undefined;
  if (a.sc || b.sc) {
    sc = {};
    for (const k of new Set([...Object.keys(a.sc ?? {}), ...Object.keys(b.sc ?? {})])) {
      const x = a.sc?.[k] ?? b.sc?.[k] ?? 1;
      const y = b.sc?.[k] ?? a.sc?.[k] ?? 1;
      sc[k] = x + (y - x) * w;
    }
  }
  // whole-body turns blend the short way round: a finished spin (360) fades out as no turn, not a whirl back
  const wrap = (v: Vec3 | undefined): Vec3 | undefined => v && (v.map((x) => ((((x + 180) % 360) + 360) % 360) - 180) as Vec3);
  return { j, t, sc, root: lerp3(a.root, b.root), rootRot: lerp3(wrap(a.rootRot), wrap(b.rootRot)), expr: w > 0.5 ? b.expr : a.expr };
}

/** Drives one figure: a looping locomotion clip, cross-faded when it changes, plus one-shot reactions. A move the
 *  engine is making drives the locomotion clip and its phase (`follow`); otherwise the animator picks one from the
 *  speed it is given and advances it by the distance that speed covers. */
export class Animator {
  private base: string = 'idle';
  private baseT: number;
  private prev: string | null = null;
  private prevT = 0;
  private fade = 1;
  private react: { name: string; t: number; dur: number; expr: Expr } | null = null;
  private blinkIn: number;
  private blinkLeft = 0;
  private talkLeft = 0;
  private clock = 0;
  private air = false;
  private speedNow = 0;
  private scale = 1;
  /** Following an engine clip: its phase sets the time, nothing here advances it. */
  private driven = false;
  /** Resting expression when nothing else is going on. */
  mood: Expr = 'neutral';
  /** Joints an act or a script is holding this frame (a part pose): a gesture leaves their stance alone. */
  held: readonly string[] | null = null;
  /** A person's arm stance (a held tray, crossed arms) as turns from arms hanging down. */
  private readonly stance: Record<string, Vec3> = {};

  constructor(
    readonly fig: Figure,
    /** Its random stream (the start of its idle loop, blinks, a reaction's pick), seeded by whoever makes it. */
    private readonly rng: () => number,
  ) {
    this.baseT = rng() * 10;
    this.blinkIn = 1 + rng() * 3;
    if (fig.rig === 'biped') {
      // the person kit hangs arms at [0, 0, +-6]; whatever an author turned beyond that is the stance
      const hang: Record<string, Vec3> = { armL: [0, 0, 6], armR: [0, 0, -6], foreL: [0, 0, 0], foreR: [0, 0, 0] };
      for (const p of fig.parts) {
        const h = hang[p.name];
        if (!h || !p.rot) continue;
        const d: Vec3 = [p.rot[0] - h[0], p.rot[1] - h[1], p.rot[2] - h[2]];
        if (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) > 10) this.stance[p.name] = d;
      }
    }
  }

  get reacting(): string | null {
    return this.react?.name ?? null;
  }

  /** The locomotion clip playing now. */
  get locomotion(): string {
    return this.base;
  }

  /** Off the ground: figures with wings hover and fly instead of standing and walking. */
  setAirborne(air: boolean): void {
    if (air === this.air) return;
    this.air = air;
    this.setSpeed(this.speedNow, this.scale);
  }

  /** Pick the locomotion from speed in m/s at the figure's drawn scale (Froude, decision 4: chooseLocomotion).
   *  While following an engine clip, only remembers them. */
  setSpeed(speed: number, scale = this.scale): void {
    this.speedNow = speed;
    this.scale = scale;
    if (this.driven) return;
    this.switchTo(chooseLocomotion(this.fig, scale, speed, this.base, this.air));
  }

  /** Follow the engine's clip for a move (Transient.clip): its name, and its phase as the time. Without one (or
   *  one this figure cannot play) the animator goes back to choosing by speed; returns whether it follows. */
  follow(c: { name: string; phase: number } | null | undefined): boolean {
    const clip = c ? findClip(this.fig, c.name) : undefined;
    if (!c || !clip) {
      if (this.driven) {
        this.driven = false;
        this.setSpeed(this.speedNow, this.scale);
      }
      return false;
    }
    this.driven = true;
    this.switchTo(c.name);
    this.baseT = clip.loop ? c.phase * clip.dur : 0;
    return true;
  }

  private switchTo(next: string): void {
    if (next === this.base) return;
    this.prev = this.base;
    this.prevT = this.baseT;
    this.base = next;
    // a gait keeps its place in the step (walk to run, run to walk); anything else starts from its beginning
    const was = findClip(this.fig, this.prev);
    const now = findClip(this.fig, next);
    this.baseT = was?.loop && now?.loop && GAITS.has(this.prev) && GAITS.has(next) ? (this.prevT / was.dur) * now.dur : 0;
    this.fade = 0;
  }

  /** Seconds of clip time per second for a clip nobody drives: a gait runs at the speed over its cycle length. */
  private clipRate(name: string): number {
    if (!GAITS.has(name)) return 1;
    const len = cycleLength(this.fig, name, this.scale, this.speedNow);
    const clip = findClip(this.fig, name);
    return len > 0 && clip ? (this.speedNow / len) * clip.dur : 1;
  }

  /** Play a reaction: a named clip, or a random one that suits this figure. */
  play(name?: string, expr?: Expr): string {
    const options = reactionsFor(this.fig);
    const pick = name && findClip(this.fig, name) ? name : options[Math.floor(this.rng() * options.length)];
    const clip = findClip(this.fig, pick)!;
    const suits = clip.expr ?? ['happy'];
    const e = expr ?? (this.rng() < 0.8 ? suits[Math.floor(this.rng() * suits.length)] : EXPRESSIONS[Math.floor(this.rng() * EXPRESSIONS.length)]);
    this.react = { name: pick, t: 0, dur: clip.dur, expr: e };
    return pick;
  }

  talk(seconds: number): void {
    this.talkLeft = Math.max(this.talkLeft, seconds);
  }

  update(dt: number): void {
    this.clock += dt;
    if (!this.driven) this.baseT += dt * this.clipRate(this.base);
    if (this.prev) this.prevT += dt * (GAITS.has(this.prev) ? this.clipRate(this.prev) : 1);
    this.fade = Math.min(1, this.fade + dt / 0.25);
    if (this.fade >= 1) this.prev = null;
    if (this.react) {
      this.react.t += dt;
      if (this.react.t >= this.react.dur) this.react = null;
    }
    this.talkLeft = Math.max(0, this.talkLeft - dt);
    if (this.blinkLeft > 0) this.blinkLeft -= dt;
    else if ((this.blinkIn -= dt) <= 0) {
      this.blinkLeft = 0.13;
      this.blinkIn = 2 + this.rng() * 3.5;
    }
  }

  pose(): Pose {
    let p = samplePose(this.fig, this.base, this.baseT);
    if (this.prev) p = blend(samplePose(this.fig, this.prev, this.prevT), p, this.fade);
    if (this.react) {
      const r = samplePose(this.fig, this.react.name, this.react.t);
      const w = smooth(0, 0.15, this.react.t) * (1 - smooth(this.react.dur - 0.2, this.react.dur, this.react.t));
      p = blend(p, r, this.fig.rig === 'prop' ? 1 : w);
      // gestures are made for hanging arms: an arm the gesture moves first lets go of its stance (a waiter waves
      // with the tray hand lowered, not twisted through it), unless an act is holding that arm itself
      if (w > 0) {
        for (const s of ['L', 'R']) {
          const moves = [`arm${s}`, `fore${s}`, `hand${s}`].some((n) => {
            const v = r.j[n];
            return !!v && Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2]) > 3;
          });
          if (!moves) continue;
          for (const n of [`arm${s}`, `fore${s}`]) {
            const st = this.stance[n];
            if (!st || this.held?.includes(n)) continue;
            const cur = p.j[n] ?? [0, 0, 0];
            p = { ...p, j: { ...p.j, [n]: [cur[0] - st[0] * w, cur[1] - st[1] * w, cur[2] - st[2] * w] } };
          }
        }
      }
    }
    return p;
  }

  /** The face to show now: talking and blinking win over the reaction's expression, which wins over the mood. */
  expression(): Expr {
    if (this.talkLeft > 0) return Math.floor(this.clock * 9) % 2 ? 'talk' : this.react?.expr ?? this.mood;
    const e = this.react && this.react.t < this.react.dur - 0.1 ? this.react.expr : this.base === 'run' ? 'determined' : this.mood;
    if (this.blinkLeft > 0 && e !== 'sleepy' && e !== 'laugh' && e !== 'wink' && e !== 'love') return 'blink';
    return e;
  }
}

/** Clips whose time is a place in a step, advanced by distance. */
const GAITS = new Set(['walk', 'run', 'hopping', 'fluttering']);

/**
 * Words a figure says when it plays a reaction, so the line fits what it does (a wave says hello, a shrug says it
 * doesn't know). Animals make sounds or just a mark.
 */
export const REACTION_LINES: Record<string, string[]> = {
  wave: ['Hi there!', 'Hello!', 'Hey, you!'],
  cheer: ['Woo-hoo!', 'Yay!', 'Hooray!'],
  tada: ['Ta-da!', 'Here I am!'],
  point: ['Look over there!', 'See that?', 'That way!'],
  shrug: ['Dunno.', 'Who knows?', 'No idea.'],
  jump: ['Whee!', 'Boing!', 'Up I go!'],
  dance: ['Let\'s dance!', '♪ La la la ♪', 'Groovy!'],
  think: ['Hmm...', 'Let me think.', 'Interesting...'],
  scared: ['Eek!', 'Yikes!', 'Don\'t scare me!'],
  clap: ['Bravo!', 'Well done!', 'Encore!'],
  bow: ['At your service.', 'Thank you, thank you.', 'Good day.'],
  facepalm: ['Oh no...', 'Not again.', 'Why me?'],
  stomp: ['Hmph!', 'I\'m cross!', 'Grr!'],
  laugh: ['Haha!', 'Hehe, that tickles!', 'Too funny!'],
  love: ['Aww!', 'I love it!', 'So sweet!'],
  yawn: ['*yawn*', 'So sleepy...', 'Is it bedtime?'],
  nod: ['Yes, yes.', 'Mm-hm.', 'Indeed.'],
  shake_head: ['No, no.', 'Nope.', 'Not today.'],
  cry: ['Waah!', '*sniff*', 'Boo hoo...'],
  thumbs_up: ['Nice!', 'Looking good!', 'Great job!'],
  hands_on_hips: ['Well, well.', 'Now then!', 'Hmm, what\'s all this?'],
  salute: ['Yes, sir!', 'Reporting for duty!', 'At ease.'],
  wink: ['Psst!', 'Our little secret.', 'Hey there.'],
  // animals
  wag: ['♥', '!'],
  hop: ['!', '!?'],
  look: ['?', '...?'],
  rear: ['!!'],
  roar: ['ROAR!'],
  hiss: ['Hsss!'],
  crow: ['!'],
};

const DOG_LIKE = /dog|puppy|wolf|fox|coyote|hound|terrier|retriever|poodle|collie|spaniel|husky|beagle|pug|corgi|labrador|dachshund|chihuahua|shepherd|bulldog|dalmatian/;
const CAT_LIKE = /cat|kitten|lion|tiger|leopard|cheetah|panther|jaguar|lynx|cougar/;

/** A reaction for a click, and the line that goes with it (none for things that do not talk), drawn from `rng`
 *  (the engine's seeded stream). */
export function reactionFor(fig: Figure, rng: () => number): { clip: string; line?: string } {
  const list = reactionsFor(fig);
  const clip = list[Math.floor(rng() * list.length)] ?? 'jiggle';
  let lines: string[] | undefined = REACTION_LINES[clip];
  if (fig.rig === 'quad') {
    // a few animals have voices of their own
    if (DOG_LIKE.test(fig.key)) lines = clip === 'wag' ? ['Woof! ♥', 'Arf!'] : ['Woof!', 'Ruff!'];
    else if (CAT_LIKE.test(fig.key)) lines = /lion|tiger|leopard|cheetah|panther|jaguar/.test(fig.key) ? ['Roar!', 'Grr...'] : ['Meow!', 'Purr...'];
    else if (/cow|bull|calf|ox|yak/.test(fig.key)) lines = ['Moo!'];
    else if (/sheep|lamb|goat/.test(fig.key)) lines = ['Baa!'];
    else if (/pig|hog|boar/.test(fig.key)) lines = ['Oink!'];
    else if (/horse|pony|donkey|zebra|mule/.test(fig.key)) lines = ['Neigh!'];
  } else if (fig.rig === 'bird') {
    lines = /rooster|chicken|hen/.test(fig.key) ? ['Cock-a-doodle-doo!', 'Cluck!'] : /duck|goose/.test(fig.key) ? ['Quack!', 'Honk!'] : /owl/.test(fig.key) ? ['Hoo hoo!'] : /crow|raven/.test(fig.key) ? ['Caw!'] : ['Tweet!', 'Chirp!'];
  } else if (fig.rig === 'prop' || fig.rig === 'fish' || fig.rig === 'bug') {
    lines = undefined;
  }
  return { clip, line: lines ? lines[Math.floor(rng() * lines.length)] : undefined };
}

/** The clip a figure plays for an engine gesture or whole-body move, if it has one. */
export function clipForGesture(fig: Figure, name: string): string | null {
  const MAP: Record<string, string> = {
    cover_eyes: 'facepalm', arms_up: 'cheer', gasp: 'scared', look_around: 'look',
    // the figure kits without these clips get the nearest they have
    ...(fig.rig === 'biped' ? {} : { thumbs_up: 'tada', hands_on_hips: 'stomp', wink: 'love', salute: 'nod' }),
    hop: fig.rig === 'biped' ? 'jump' : 'hop',
  };
  // a whole-body spin is the engine's (one clean turn); a clip spinning on top would tumble it on two axes
  if (name === 'spin') return null;
  const want = MAP[name] ?? name;
  const have = clipsOf(fig);
  if (have.has(want)) return want;
  if (name === 'look_around' && have.has('think')) return 'think';
  return null;
}
