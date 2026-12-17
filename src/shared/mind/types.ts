/**
 * Minds (design §5; "As built (fuzz, budgets and costs, minds)"): what a living thing nobody is commanding decides
 * to do by itself. A `Mind` looks at the world and at its own needs and returns at most one `Intent`: steps (mostly
 * `call`s of library verbs, so the planner fills in the walking over, picking up and standing up) and how urgent
 * they are. The MindSystem (system.ts) asks each mind in turn, a few times a second, and runs what it returns as a
 * script of its own, below player commands and agenda goals.
 *
 * LocalMind (local.ts) is the placeholder: a few reflexes over drifting needs. A remote "soul API" plugs in later
 * as another `Mind` whose `reflex` returns what the server last planned for it (its answers enter the command log
 * at the tick they apply, so replays never call it); nothing else changes.
 */
import type { Engine } from '../engine/index';
import type { Step2 } from '../program/schema';
import type { Entity, Vec3 } from '../types';

/** What a mind wants, 0 (not at all) to 1 (badly). Drifts with time; an intent that serves a need resets it. */
export interface Needs {
  hunger: number;
  /** Wants to sit down. */
  tired: number;
  bored: number;
  /** Wants company. */
  social: number;
  /** Something new caught its eye. */
  curious: number;
  scared: number;
}
export const NEED_KEYS = ['hunger', 'tired', 'bored', 'social', 'curious', 'scared'] as const satisfies ReadonlyArray<keyof Needs>;

/** Who it is, 0..1, seeded from its id and word: fixed for its life. */
export interface Traits {
  bravery: number;
  curiosity: number;
  energy: number;
  sociability: number;
  playful: number;
}

/** A mind's saved state (World.minds): its needs, and where it lives (a thing on display keeps near it). */
export interface MindState extends Needs {
  home?: Vec3;
  /** When (the world's clock) it last turned its back on someone it holds a grudge against, got someone back, or
   *  greeted a pal warmly (local.ts): so it does not do it again at once. */
  snub?: number;
  payback?: number;
  warm?: number;
}

/** What a mind is told about itself when asked. */
export interface MindSelf {
  readonly e: Entity;
  /** Where it is in the world (it may sit on something). */
  readonly pos: Vec3;
  readonly needs: Readonly<Needs>;
  readonly traits: Readonly<Traits>;
  /** Where it lives. */
  readonly home: Vec3;
  /** On display (state.stay): it stays near home, reacting where it stands. */
  readonly tethered: boolean;
  /** A random stream of its own for this tick (seeded by the world, the tick and its id). */
  readonly rng: () => number;
  /** What it can see: top-level things within PERCEPT_M of it, in id order (not itself). */
  readonly near: readonly Entity[];
  /** Of those, the ones moving fast right now (thrown, falling, charging): ids. */
  readonly fast: ReadonlySet<string>;
  /** Whether it sits or lies on something now. */
  readonly seated: boolean;
  /** Living things near it busy doing something (a command, a goal, an intent of their own): ids. */
  readonly busy: ReadonlySet<string>;
  /** When (the world's clock) it last snubbed someone, got someone back, greeted a pal warmly. */
  readonly marks: Readonly<Pick<MindState, 'snub' | 'payback' | 'warm'>>;
}

/** How far a mind sees, metres. */
export const PERCEPT_M = 10;

/** The kinds of thing a mind can decide to do (for tests, traces and the soul API's answers). */
export type IntentGoal = 'flee' | 'eat' | 'sit' | 'stand' | 'greet' | 'look' | 'go' | 'home' | 'idle' | 'snub' | 'payback' | 'warm';

/** One thing a mind decided to do. */
export interface Intent {
  goal: IntentGoal;
  /** What it does: v2 steps naming world ids (as a typed command's do). None for `idle`: life as before. */
  steps: Step2[];
  /** A place to walk to instead (v2 steps name no coordinates): home, for one on display. */
  to?: Vec3;
  /** 0..1: an intent over 0.8 may cut short the mind's own last intent (fleeing does). */
  urgency: number;
  /** What it is about (the food, the seat, the person, the danger). */
  target?: string;
  /** What starting it does to the needs (eating sets hunger low). */
  serves?: Partial<Needs>;
  /** Starting it stamps this mark with the clock (so a snub or a payback is not done again at once). */
  mark?: 'snub' | 'payback' | 'warm';
}

/** A mind: looks at the world and at itself, and decides on at most one thing to do. Must not change the world, draw
 *  from Math.random, or read real time: it runs inside the fixed logic step. */
export interface Mind {
  readonly name: string;
  reflex(world: Engine, self: MindSelf): Intent | null;
}
