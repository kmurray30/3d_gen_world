/**
 * The act language, version 2 (design §3): measures, anchor references, roles with needs, conditions, steps and
 * programs. Every object is strict (an unknown key is a parse error) and every number is range-checked, never
 * clamped: zod strips unknown keys by default, and v1's tuple catches silently drop a whole `move` (§3).
 *
 * A step names things through anchor references (`self`, `self.slot2`, `self@slot`, `self%hat.grip`, a bound
 * name like `s`); which anchors a reference may match depends on the field it is in (§3.2, `FIELD_CLASS` in
 * bind.ts). Measures (`{v, u, of}`) stay relative until their task starts (§3.1, rel.ts).
 */
import { z } from 'zod';
import { ANIM, DIST, EFFECTS, HEIGHT, REL, REMOVE_HOW, SKY_TIMES, SPEED } from '../schema';
import { EXPRESSIONS } from '../gestures';
import { PART_KINDS, type PartKind } from '../figure/kinds';
import { ANCHOR_REF, sha256, canonicalJson } from '../figure/anchors';
import { CUSTOM_AT, CUSTOM_SHAPES, MAX_CUSTOM_PARTS } from '../structure/gen/custom';
import { EVENTS, FLAGS, MATERIALS } from '../props/schema';

/**
 * The contract version (design §4.3, §4.8): bumped when part kinds, anchor meanings, props or this schema change
 * meaning. Every cached program, validation and generated model is stored under the contract it was validated
 * under; at start the server drops those under an older one (builtins are re-inserted from source), and a client
 * on another contract is told to reload.
 */
export const CONTRACT = 1;

/* ----- props vocabulary (§2.1): props/schema.ts owns the lists ----- */
export { EVENTS, FLAGS, MATERIALS };
/** Per-entity simulation meters (§2.3). */
export const METERS = ['temp', 'wet', 'brown', 'melt', 'char', 'frost', 'dmg'] as const;
export type Material = (typeof MATERIALS)[number];
export type Flag = (typeof FLAGS)[number];
export type SimEventName = (typeof EVENTS)[number];
export type Meter = (typeof METERS)[number];

export const RIGS = ['biped', 'quad', 'bird', 'dragon', 'fish', 'bug', 'snake', 'prop'] as const;
const KINDS = PART_KINDS as unknown as [PartKind, ...PartKind[]];

/* ----- measures (§3.1) ----- */

/** What a measure is a fraction of: height, width, depth, largest extent, radius, slider travel, leg, arm reach,
 *  or metres (world-scale distances only, in cached programs). */
export const UNITS = ['h', 'w', 'd', 's', 'r', 'travel', 'leg', 'reach', 'm'] as const;
export type Unit = (typeof UNITS)[number];

/** An anchor reference: `role`, `role.name`, `role@type[:side]` or `role%kind[:side][.type]` (§3.2). */
export const AnchorRefSchema = z.string().regex(ANCHOR_REF, 'not an anchor reference');

export interface Rel {
  v: number;
  u: Unit;
  /** What it is measured on: default the anchor or part the step acts on, else the role itself. */
  of?: string;
}
export const RelSchema: z.ZodType<Rel> = z
  .object({
    v: z.number().finite().min(-50).max(50),
    u: z.enum(UNITS),
    of: AnchorRefSchema.optional(),
  })
  .strict();

/** A length: a measure, or the current height of an anchor above the ground under its entity, or 0. */
export type Len = Rel | { y: string } | 0;
export const LenSchema: z.ZodType<Len> = z.union([RelSchema, z.object({ y: AnchorRefSchema }).strict(), z.literal(0)]);
export type Len3 = [Len, Len, Len];
const Len3Schema = z.tuple([LenSchema, LenSchema, LenSchema]);

/* ----- roles and needs (§3.3) ----- */

const TypeSel = z.string().regex(/^[a-z]{2,8}(:[lrc])?$/);
export interface Need {
  anchors?: string[];
  flags?: Flag[];
  not?: Flag[];
  rig?: Array<(typeof RIGS)[number]>;
  kinds?: PartKind[];
  many?: true;
}
export const NeedSchema: z.ZodType<Need> = z
  .object({
    anchors: z.array(TypeSel).max(8).optional(),
    flags: z.array(z.enum(FLAGS)).max(8).optional(),
    not: z.array(z.enum(FLAGS)).max(8).optional(),
    rig: z.array(z.enum(RIGS)).max(8).optional(),
    kinds: z.array(z.enum(KINDS)).max(4).optional(),
    many: z.literal(true).optional(),
  })
  .strict();
export const ROLE_NAME = /^[a-z][a-z0-9_]{0,15}$/;
export const RolesSchema = z.record(z.string().regex(ROLE_NAME), NeedSchema).refine((r) => 'self' in r, 'a program needs a self role');

/* ----- conditions (§3.4) ----- */

export type Cmp = '<' | '<=' | '>' | '>=';
export type Cond =
  | { fits: string; into: string; unit?: true }
  | { free: string }
  | { has: string; flag?: Flag; anchor?: string; kind?: PartKind }
  | { mat: string; is: Material }
  | { held: string; by: string }
  | { liftable: string; by: string }
  | { state: string; key: string; eq?: boolean | number | string }
  | { meter: string; key: Meter; gte?: number; lt?: number }
  | { cmp: [Len, Cmp, Len] }
  | { near: [string, string]; within: Rel }
  | { chance: number }
  /** A hand free for `for` (or for anything): the working hand empty, both for a thing carried in both arms
   *  (engine/hands.ts). */
  | { handfree: string; for?: string }
  /** On its own feet: not sitting, lying, riding or knocked out. */
  | { standing: string }
  /** Riding something (on a horse, a scooter, in a car's seat). */
  | { mounted: string }
  /** An openable thing is open (its primary door or lid); one with nothing to open is. */
  | { open: string }
  /** Not shut in anything: not inside a closed refrigerator, microwave or box. */
  | { loose: string }
  /** No command or goal but the one asking has it busy. */
  | { idle: string }
  /** A liquid container with water in it (sim/liquids.ts). */
  | { filled: string }
  /** Somewhere water is got from: a well, a fountain, a pond, a sink, a puddle (sim/liquids.ts). */
  | { water: string }
  /** A thing that makes a flame, lit (a candle, a torch, a lighter: sim/flame.ts). */
  | { lit: string }
  | { not: Cond }
  | { all: Cond[] }
  | { any: Cond[] };

/** A role, a bound name, or in a streamed step an entity id (§3.2). */
const Role = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
export const CondSchema: z.ZodType<Cond> = z.lazy(() =>
  z.union([
    z.object({ fits: Role, into: AnchorRefSchema, unit: z.literal(true).optional() }).strict(),
    z.object({ free: AnchorRefSchema }).strict(),
    z.object({ has: Role, flag: z.enum(FLAGS).optional(), anchor: TypeSel.optional(), kind: z.enum(KINDS).optional() }).strict(),
    z.object({ mat: Role, is: z.enum(MATERIALS) }).strict(),
    z.object({ held: Role, by: Role }).strict(),
    z.object({ liftable: Role, by: Role }).strict(),
    z.object({ state: Role, key: z.string().max(32), eq: z.union([z.boolean(), z.number(), z.string().max(40)]).optional() }).strict(),
    z.object({ meter: Role, key: z.enum(METERS), gte: z.number().optional(), lt: z.number().optional() }).strict(),
    z.object({ cmp: z.tuple([LenSchema, z.enum(['<', '<=', '>', '>=']), LenSchema]) }).strict(),
    z.object({ near: z.tuple([Role, Role]), within: RelSchema }).strict(),
    z.object({ chance: z.number().min(0).max(1) }).strict(),
    z.object({ handfree: Role, for: Role.optional() }).strict(),
    z.object({ standing: Role }).strict(),
    z.object({ mounted: Role }).strict(),
    z.object({ open: Role }).strict(),
    z.object({ loose: Role }).strict(),
    z.object({ idle: Role }).strict(),
    z.object({ filled: Role }).strict(),
    z.object({ water: Role }).strict(),
    z.object({ lit: Role }).strict(),
    z.object({ not: CondSchema }).strict(),
    z.object({ all: z.array(CondSchema).min(1).max(8) }).strict(),
    z.object({ any: z.array(CondSchema).min(1).max(8) }).strict(),
  ]),
);

/* ----- steps (§3.5) ----- */

const T = z.number().finite();
const Sec = T.min(0).max(20);
const Deg = T.min(-1080).max(1080);
const Ref = AnchorRefSchema;
const Id = AnchorRefSchema;
/** `call.roles` values: an entity (a world id, a role) or entity.hint. */
const RoleValue = z.string().regex(/^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,40})?$/);
const Name = z.string().regex(ROLE_NAME);
/** A spawned or detached thing's ref, in the id grammar. */
const NewName = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const Params = z.record(z.string().max(32), z.union([z.number(), z.boolean(), z.string().max(40)]));
const Word = z.string().trim().min(1).max(60);
const delay = Sec.optional();

export const SIDES = ['front', 'back', 'left', 'right', 'above'] as const;
export type Place2 =
  | { rel: (typeof REL)[number]; of?: string; dist?: (typeof DIST)[number] | Len; height?: (typeof HEIGHT)[number] }
  | { anchor: string; alt?: string[]; side?: (typeof SIDES)[number]; dist?: Len };
/** A place: the relation form (strict, no catches, `of` takes a role), or an anchor with fallbacks. */
export const Place2Schema: z.ZodType<Place2> = z.union([
  z.object({ rel: z.enum(REL), of: Id.optional(), dist: z.union([z.enum(DIST), LenSchema]).optional(), height: z.enum(HEIGHT).optional() }).strict(),
  z.object({ anchor: Ref, alt: z.array(Ref).max(3).optional(), side: z.enum(SIDES).optional(), dist: LenSchema.optional() }).strict(),
]);

const dim = T.min(0.1).max(30).optional();
/** A streamed build's custom part (schema.ts CustomPartSchema made strict and range-checked). */
export const CustomPart2Schema = z
  .object({
    name: z.string().trim().max(24).optional(),
    shape: z.enum(CUSTOM_SHAPES),
    w: dim,
    d: dim,
    h: dim,
    r: dim,
    sides: T.int().min(3).max(24).optional(),
    mat: z.string().trim().max(24).optional(),
    color: z.string().trim().max(24).optional(),
    on: z.string().trim().max(24).optional(),
    at: z.enum(CUSTOM_AT).optional(),
    dx: T.min(-30).max(30).optional(),
    dz: T.min(-30).max(30).optional(),
    rot: T.min(-360).max(360).optional(),
    lean: z.tuple([T.min(-5).max(5), T.min(-5).max(5)]).optional(),
    noInk: z.boolean().optional(),
  })
  .strict();
export type CustomPart2 = z.infer<typeof CustomPart2Schema>;

export const REACH_LIMBS = ['handL', 'handR', 'hands', 'footL', 'footR', 'head', 'mouth'] as const;
export type ReachLimb = (typeof REACH_LIMBS)[number];
export const PICK_BY = ['nearest', 'farthest', 'free', 'primary'] as const;
type V = { delay?: number };
type Sv = string | number | boolean;

/** A clock time a goal names: "HH:MM" (24 hours) or a part of the day. */
export const DAY_TIMES = { midnight: 0, dawn: 6 * 60, morning: 8 * 60, noon: 12 * 60, afternoon: 15 * 60, sunset: 18 * 60, evening: 19 * 60, dusk: 19 * 60, night: 22 * 60 } as const;
export const CLOCK_TIME = /^(?:[01]?[0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * A goal for an actor's agenda (design "As built (chains, preconditions and agendas)"; streamed commands only): its
 * `do` steps run, as a command of their own, when its triggers hold: `when` a condition comes true, `at` a time of
 * the world's clock, `every` day (at `at`) or every so many seconds, `after` another actor (or the same one) is done
 * with what it is doing, `follows` another goal (by name) has run; `until` a condition comes true it repeats, and
 * then stops. `times` caps the runs. Player commands come first, then goals, then idle life. `stop` drops the
 * actor's goals (the named one only, with `name`).
 */
export type Goal2 = {
  op: 'goal';
  id: string;
  do?: Step2[];
  name?: string;
  when?: Cond;
  at?: string;
  every?: 'day' | number;
  until?: Cond;
  after?: string;
  follows?: string;
  times?: number;
  stop?: true;
};

export type Step2 =
  | ({ op: 'spawn'; ref: string; word: string; alt?: string[]; at: Place2; face?: string; scale?: number } & V)
  | ({ op: 'move'; id: string; to?: Place2; by?: Len3; speed?: (typeof SPEED)[number]; dur?: number; style?: 'walk' | 'hop' | 'slide' | 'fly' | 'arc'; face?: string } & V)
  | ({ op: 'set'; id: string; word?: string; scale?: number; tilt?: number; face?: string; state?: Record<string, Sv>; expression?: (typeof EXPRESSIONS)[number]; alt?: string[]; params?: Record<string, Sv>; dur?: number } & V)
  | ({ op: 'anim'; id: string; name: (typeof ANIM)[number]; times?: number } & V)
  | ({ op: 'attach'; id: string; to: string; where?: string; unit?: true } & V)
  | ({ op: 'drop'; id: string } & V)
  | ({ op: 'detach'; id: string; part: string; ref?: string } & V)
  | ({ op: 'reattach'; id: string; part?: string } & V)
  | ({ op: 'operate'; id: string; part: string | string[]; to?: string | number; dur?: number; screens?: true } & V)
  | ({ op: 'pose'; id: string; part: string; rot?: [number, number, number]; move?: Len3 | { to: string; off?: Len3 }; roll?: true; scale?: number; spin?: [number, number, number]; times?: number; dur?: number } & V)
  | ({ op: 'remove'; id: string; how?: (typeof REMOVE_HOW)[number] } & V)
  | ({ op: 'say'; id?: string; text: string; dur?: number } & V)
  | ({ op: 'effect'; name: (typeof EFFECTS)[number]; id?: string; at?: Place2; dur?: number; loop?: boolean } & V)
  | { op: 'wait'; dur: number; until?: Cond }
  | { op: 'par'; do: Step2[] }
  | ({ op: 'build'; ref: string; word: string; at: Place2; gen?: string; params?: Record<string, Sv>; parts?: CustomPart2[] } & V)
  | ({ op: 'sky'; time: (typeof SKY_TIMES)[number] } & V)
  | { op: 'if'; cond: Cond; then: Step2[]; else?: Step2[] }
  | { op: 'each'; in: string; as: string; do: Step2[] }
  | { op: 'pick'; as: string; from: string; by: (typeof PICK_BY)[number]; to?: string }
  | ({ op: 'reach'; id: string; limb: ReachLimb; to?: string; off?: Len3; bring?: string; alt?: string[]; lean?: boolean; follow?: boolean; meet?: boolean; back?: boolean; hold?: number; times?: number; dur?: number } & V)
  | ({ op: 'roll'; id: string; by?: Len; to?: Place2; speed?: (typeof SPEED)[number] } & V)
  | ({ op: 'emit'; id: string; event: SimEventName; at?: string; temp?: number; power?: number; dur?: number } & V)
  | { op: 'use'; id: string; at: string; as?: string; for?: string; do: Step2[]; else?: Step2[] }
  | { op: 'call'; verb: string; roles: Record<string, string>; prog?: string }
  | Goal2;
export type Op2 = Step2['op'];
export type StepOf<O extends Op2> = Extract<Step2, { op: O }>;

export const Step2Schema: z.ZodType<Step2> = z.lazy(() =>
  z.discriminatedUnion('op', [
    // today's ops with typed fields
    z.object({ op: z.literal('spawn'), ref: NewName, word: Word, alt: z.array(Word).max(5).optional(), at: Place2Schema, face: Id.optional(), scale: T.min(0.2).max(5).optional(), delay }).strict(),
    z
      .object({ op: z.literal('move'), id: Id, to: Place2Schema.optional(), by: Len3Schema.optional(), speed: z.enum(SPEED).optional(), dur: Sec.optional(), style: z.enum(['walk', 'hop', 'slide', 'fly', 'arc']).optional(), face: Id.optional(), delay })
      .strict()
      .refine((m) => (m.to === undefined) !== (m.by === undefined), 'a move takes exactly one of to and by'),
    z
      .object({
        op: z.literal('set'),
        id: Id,
        word: Word.optional(),
        scale: T.min(0.2).max(5).optional(),
        tilt: T.min(-180).max(180).optional(),
        face: Id.optional(),
        state: z.record(z.string().max(32), z.union([z.boolean(), z.number(), z.string().max(40)])).optional(),
        expression: z.enum(EXPRESSIONS).optional(),
        alt: z.array(Word).max(5).optional(),
        params: Params.optional(),
        dur: Sec.optional(),
        delay,
      })
      .strict(),
    z.object({ op: z.literal('anim'), id: Id, name: z.enum(ANIM), times: T.int().min(1).max(10).optional(), delay }).strict(),
    z.object({ op: z.literal('attach'), id: Id, to: Id, where: Ref.optional(), unit: z.literal(true).optional(), delay }).strict(),
    z.object({ op: z.literal('drop'), id: Id, delay }).strict(),
    z.object({ op: z.literal('detach'), id: Id, part: Ref, ref: NewName.optional(), delay }).strict(),
    z.object({ op: z.literal('reattach'), id: Id, part: Ref.optional(), delay }).strict(),
    z
      .object({ op: z.literal('operate'), id: Id, part: z.union([Ref, z.array(Ref).min(1).max(40)]), to: z.union([z.string().max(20), T.min(0).max(1)]).optional(), dur: Sec.optional(), screens: z.literal(true).optional(), delay })
      .strict(),
    z
      .object({
        op: z.literal('pose'),
        id: Id,
        part: Ref,
        rot: z.tuple([Deg, Deg, Deg]).optional(),
        move: z.union([Len3Schema, z.object({ to: Ref, off: Len3Schema.optional() }).strict()]).optional(),
        roll: z.literal(true).optional(),
        scale: T.min(0).max(10).optional(),
        spin: z.tuple([Deg, Deg, Deg]).optional(),
        times: T.int().min(1).max(20).optional(),
        dur: Sec.optional(),
        delay,
      })
      .strict(),
    z.object({ op: z.literal('remove'), id: Id, how: z.enum(REMOVE_HOW).optional(), delay }).strict(),
    z.object({ op: z.literal('say'), id: Id.optional(), text: z.string().trim().min(1).max(120), dur: Sec.optional(), delay }).strict(),
    z.object({ op: z.literal('effect'), name: z.enum(EFFECTS), id: Id.optional(), at: Place2Schema.optional(), dur: Sec.optional(), loop: z.boolean().optional(), delay }).strict(),
    z.object({ op: z.literal('wait'), dur: Sec, until: CondSchema.optional() }).strict(),
    z.object({ op: z.literal('par'), do: z.array(Step2Schema).min(1).max(32) }).strict(),
    // streamed commands only (§3.10)
    z.object({ op: z.literal('build'), ref: NewName, word: Word, at: Place2Schema, gen: z.string().max(24).optional(), params: Params.optional(), parts: z.array(CustomPart2Schema).max(MAX_CUSTOM_PARTS).optional(), delay }).strict(),
    z.object({ op: z.literal('sky'), time: z.enum(SKY_TIMES), delay }).strict(),
    // new ops
    z.object({ op: z.literal('if'), cond: CondSchema, then: z.array(Step2Schema).max(40), else: z.array(Step2Schema).max(40).optional() }).strict(),
    z.object({ op: z.literal('each'), in: Ref, as: Name, do: z.array(Step2Schema).min(1).max(20) }).strict(),
    z.object({ op: z.literal('pick'), as: Name, from: Ref, by: z.enum(PICK_BY), to: Ref.optional() }).strict(),
    z
      .object({
        op: z.literal('reach'),
        id: Id,
        limb: z.enum(REACH_LIMBS),
        to: Ref.optional(),
        off: Len3Schema.optional(),
        bring: Ref.optional(),
        alt: z.array(Ref).max(3).optional(),
        lean: z.boolean().optional(),
        follow: z.boolean().optional(),
        meet: z.boolean().optional(),
        back: z.boolean().optional(),
        hold: Sec.optional(),
        times: T.int().min(1).max(10).optional(),
        dur: Sec.optional(),
        delay,
      })
      .strict(),
    z.object({ op: z.literal('roll'), id: Id, by: LenSchema.optional(), to: Place2Schema.optional(), speed: z.enum(SPEED).optional(), delay }).strict(),
    z.object({ op: z.literal('emit'), id: Id, event: z.enum(EVENTS), at: Ref.optional(), temp: T.min(-80).max(1200).optional(), power: T.min(0).max(10).optional(), dur: Sec.optional(), delay }).strict(),
    z.object({ op: z.literal('use'), id: Id, at: Ref, as: Name.optional(), for: Id.optional(), do: z.array(Step2Schema).min(1).max(40), else: z.array(Step2Schema).max(20).optional() }).strict(),
    z.object({ op: z.literal('call'), verb: Name, roles: z.record(Name, RoleValue), prog: z.string().regex(/^[0-9a-f]{16}$/).optional() }).strict(),
    z
      .object({
        op: z.literal('goal'),
        id: Id,
        do: z.array(Step2Schema).min(1).max(16).optional(),
        name: Name.optional(),
        when: CondSchema.optional(),
        at: z.union([z.string().regex(CLOCK_TIME), z.enum(Object.keys(DAY_TIMES) as [keyof typeof DAY_TIMES, ...Array<keyof typeof DAY_TIMES>])]).optional(),
        every: z.union([z.literal('day'), T.min(2).max(3600)]).optional(),
        until: CondSchema.optional(),
        after: Id.optional(),
        follows: Name.optional(),
        times: T.int().min(1).max(50).optional(),
        stop: z.literal(true).optional(),
      })
      .strict()
      .refine((g) => !!g.do !== !!g.stop, 'a goal has steps to do, or stop: true'),
  ]),
) as unknown as z.ZodType<Step2>;

/* ----- programs (§3.6) ----- */

export interface Program {
  v: 2;
  class: 'shared' | 'thing';
  verb: string;
  roles: Record<string, Need>;
  setup?: Step2[];
  /** Preconditions (design "As built (chains, preconditions and agendas)"): what must hold before its steps run.
   *  When a `call` starts, the engine's planner makes each hold that does not (engine/plan.ts): it picks a thing
   *  up, frees a hand, opens what it is shut in, stands up, gets off; or the actor says why it cannot. */
  pre?: Cond[];
  steps: Step2[];
  note?: string;
}
export const ProgramSchema: z.ZodType<Program> = z
  .object({
    v: z.literal(2),
    class: z.enum(['shared', 'thing']),
    verb: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    roles: RolesSchema,
    setup: z.array(Step2Schema).max(12).optional(),
    pre: z.array(CondSchema).min(1).max(6).optional(),
    steps: z.array(Step2Schema).min(1).max(40),
    note: z.string().max(200).optional(),
  })
  .strict() as unknown as z.ZodType<Program>;

/** A program's hash: the first 16 hex digits of the SHA-256 of its canonical JSON (what `call.prog` pins). */
export function programHash(p: Program): string {
  return sha256(canonicalJson(p)).slice(0, 16);
}

/** The ops only streamed commands may use (§3.10). */
export const STREAMED_ONLY: ReadonlySet<Op2> = new Set<Op2>(['build', 'sky', 'goal']);
