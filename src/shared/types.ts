/**
 * Shared types used by the client, the server and the headless engine.
 * World coordinates: x right, y up, z toward the viewer at yaw 0 (Three.js convention).
 * An entity's `pos` is its feet point; sprites stand upright on it.
 */
import type { MindState } from './mind/types';
import type { Episode } from './mind/memory';
import type { Structure } from './structure/types';
import type { TerrainSpec } from './terrain/field';
import type { Cond, Step2 } from './program/schema';

export type Kind = 'object' | 'human' | 'humanoid' | 'animal' | 'other';
export type MassClass = 'light' | 'medium' | 'heavy' | 'animal' | 'person';
/** Where a child rides on its parent: on top, in hand, in front, inside, or at one of a code-drawn parent's
 *  sockets ('@slot', '@seat'). */
export type Anchor = 'top' | 'front' | 'held' | 'inside' | `@${string}`;

/** A code-drawn thing's part moved away from its rest pose (see the `pose` step): turn in degrees, shift in
 *  metres, size multiplier, and spin in degrees a second. */
export interface PartPose {
  r?: Vec3;
  t?: Vec3;
  s?: number;
  w?: Vec3;
}
export type Vec3 = [number, number, number];

/** Which image to draw. `file` null means "no sprite": draw a placeholder card with the label. */
export interface SpriteRef {
  file: string | null;
  w: number;
  h: number;
  /** Only this piece of a rigged drawing (a hat that came off its owner). */
  piece?: string;
}

export interface Entity {
  id: string;
  word: string;
  label: string;
  sprite: SpriteRef;
  /** Feet point. When `parent` is set this is relative to the parent's anchor point. */
  pos: Vec3;
  /** Mirror the sprite horizontally. */
  flip: boolean;
  /** Entity id or 'player' the sprite keeps facing (mirror only); overrides `flip` while set. */
  facing?: string;
  /** Ground-plane direction the entity last moved in; mirrors the sprite to face that way when `facing` is unset. */
  faceDir?: [number, number];
  /** Multiplier on the natural height. */
  scale: number;
  /** Natural height in metres (already clamped). */
  heightM: number;
  /** Rotation about the sprite centre in degrees (pouring, bowing, falling over). */
  tilt: number;
  /** A turn to fit an opening (design §2.7): degrees, Euler XYZ in the thing's own frame, applied inside yaw and
   *  tilt about its principal box's centre. Set when it is attached at a slot, inside or pocket it does not fit as
   *  it stands (a sheet of paper goes into a toaster slot on edge); cleared when it is detached. */
  rot?: Vec3;
  /** 0..1 opacity, used for fades. Undefined = 1. */
  alpha?: number;
  hidden?: boolean;
  parent?: string;
  anchor?: Anchor;
  state: Record<string, boolean | number | string>;
  /** Persistent named effects (e.g. "fire"), restarted on load. */
  effects: string[];
  /** The kernel's meters (design §2.3), sparse and quantised to 1/4096: temperature in °C (absent: the thing's
   *  resting temperature), and 0..1 for wetness, browning, melting, charring, frost and damage. Saved with the
   *  world; discrete outcomes mirror into `state` (on_fire, wet, toasted, burnt, melted, frozen, broken). */
  sim?: SimMeters;
  kind: Kind;
  solid: boolean;
  massClass: MassClass;
  huge: boolean;
  /** Seconds to live from creation; undefined = permanent. */
  ttl?: number;
  createdAt: number;
  /** Rotation about y in degrees: the paper's face (or a structure's front, +z local) points this way. Sprites
   *  keep this orientation in the world instead of turning to follow the camera. */
  yaw?: number;
  /** Built from parts instead of drawn: see shared/structure. */
  structure?: Structure;
  /** Force how this thing is drawn when it has a code-drawn figure (the gallery shows all three side by side);
   *  undefined follows the viewer's Look setting. */
  look?: 'sprite' | 'paper' | 'origami' | 'toon' | 'cel';
  /** Code-drawn things: parts moved away from their rest pose (a door left open, a propeller spinning). */
  pose?: Record<string, PartPose>;
  /** One client's own thing (traffic and its riders, you at the wheel): never shared, so it stays out of the world
   *  digest, placement, idle life and the world's cap, and inputs on it are not logged. */
  local?: boolean;
}

/** The kernel's meters (§2.3): `used` is how much of its fuel a flame that burns on (a candle's wax, a lantern's
 *  oil) has spent, `smoke` how much smoke a living thing has breathed, `dose` how long an appliance's process (a
 *  microwave's waves) has worked on it this time (sim/appliances.ts). */
export const METERS = ['temp', 'wet', 'brown', 'melt', 'char', 'frost', 'dmg', 'used', 'smoke', 'dose', 'chill'] as const;
export type Meter = (typeof METERS)[number];
export type SimMeters = Partial<Record<Meter, number>>;

/** Per-world rules, like Minecraft's game rules: both default on. */
export interface WorldRules {
  /** Fire spreads from burning things to their neighbours (direct ignition works either way). */
  fireSpread?: boolean;
  /** The kernel and its looks run at all (the phone kill switch, §2.5). */
  kernel?: boolean;
}

export interface PlayerState {
  /** Feet position. */
  pos: Vec3;
  /** Radians. yaw 0 looks toward -z; pitch > 0 looks up. */
  yaw: number;
  pitch: number;
  /** What the player carries in their hands: an entity id. It rides in front of them until it is dropped, thrown,
   *  eaten or handed to a program (engine `hold` and `release`). */
  held?: string;
}

export const TIMES_OF_DAY = ['dawn', 'day', 'sunset', 'night'] as const;
export type TimeOfDay = (typeof TIMES_OF_DAY)[number];

export interface World {
  slug: string;
  rev: number;
  player: PlayerState;
  entities: Entity[];
  createdAt: number;
  /** Which starter layout this world began as (reset restores it); undefined = the meadow. */
  preset?: string;
  /** Seed the preset was generated from, so reset rebuilds the same village. It also seeds every random stream
   *  of the engine (else `hash32(slug)` does), so replaying a command log on this world draws the same numbers. */
  seed?: number;
  /** Hills, water, roads; undefined = the flat meadow. */
  terrain?: TerrainSpec;
  /** Time of day; undefined = day. */
  sky?: TimeOfDay;
  /** Game rules; undefined = all on. */
  rules?: WorldRules;
  /** The world's clock, in minutes since the first midnight (engine/agenda.ts); undefined = noon of the first day. */
  clock?: number;
  /** Actors' lasting goals (engine/agenda.ts); undefined = none. */
  agenda?: GoalState[];
  /** Living things' needs and homes (shared/mind), by id; undefined = none yet. */
  minds?: Record<string, MindState>;
  /** What living things remember (shared/mind/memory.ts), by id; undefined = nothing yet. */
  memories?: Record<string, Episode[]>;
}

/** A goal an actor keeps (engine/agenda.ts): the steps it runs, its triggers, and how far it has got. */
export interface GoalState {
  /** `g<n>`, in the order goals were given. */
  id: string;
  who: string;
  /** The command that gave it. */
  cmd: string;
  name?: string;
  do: Step2[];
  /** Names the giving command had bound (things it made), which the steps may use. */
  names?: Record<string, string[]>;
  when?: Cond;
  until?: Cond;
  /** Time of day it runs at, minutes after midnight. */
  at?: number;
  every?: 'day' | number;
  /** Runs once that actor is done with what it is doing. */
  after?: string;
  /** Runs once the goal of that name has run (or is gone). */
  follows?: string;
  times?: number;
  state: 'wait' | 'run' | 'done';
  runs: number;
  /** Clock time it may run next. */
  due?: number;
  /** For `when`: the condition was false since the last run (a goal runs when its condition comes true). */
  armed?: boolean;
  /** `follows`: how many runs the followed goal had when this one was given; `gate`: it has run since. */
  base?: number;
  gate?: boolean;
  afterDone?: boolean;
  /** A command took its actor mid-run: run again once free. */
  resume?: boolean;
  /** The script of the run in progress. */
  script?: string;
}

export interface HealthResponse {
  ok: boolean;
  sprites: number;
  version: string;
}

export const PLAYER_RADIUS = 0.35;
export const PLAYER_EYE_HEIGHT = 1.6;
export const WORLD_RADIUS = 60;
/** How far from the centre the player and things may go: the meadow's 60 m, or out to a bigger world's rim hills. */
export function worldRadius(world: { terrain?: { rimFrom: number } }): number {
  return Math.max(WORLD_RADIUS, (world.terrain?.rimFrom ?? 0) - 2);
}
export const MAX_ENTITIES = 220;
