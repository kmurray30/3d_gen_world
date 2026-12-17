/**
 * Props (design §2.1): what a thing is made of and what it can do. A material, flags, a size class, a mass, the
 * unit part one serving of it is, what it becomes when toasted, burnt, melted, frozen or broken, and the events it
 * emits (a toaster's slots heat while its lever is down). Props are data: rules infer them (infer.ts), a one-off
 * LLM batch refines them for the MVP set (props.gen.json) and hand edits win (props.overrides.json).
 */
import { z } from 'zod';

export const MATERIALS = ['wood', 'metal', 'plastic', 'glass', 'paper', 'cloth', 'leather', 'rubber', 'stone', 'ceramic', 'food', 'liquid', 'flesh', 'plant', 'wax', 'ice', 'foam', 'electronic'] as const;
export type Material = (typeof MATERIALS)[number];

export const FLAGS = [
  'flammable', 'meltable', 'toastable', 'edible', 'drinkable', 'conductive', 'magnetic', 'breakable', 'liquid', 'alive', 'container', 'openable', 'sittable', 'holdable',
  'wearable', 'rideable', 'rollable', 'floats', 'electric', 'magnet', 'sharp', 'soft', 'throwable', 'climbable', 'pourable', 'hot', 'cold',
  // sealed food that bursts when heated through (an egg), kernels that pop (popcorn), things that swell (a marshmallow)
  'bursts', 'pops', 'puffs',
] as const;
export type Flag = (typeof FLAGS)[number];

/** Size classes by the largest extent: under 0.1, 0.5, 1.5 and 5 m, else huge. */
export const SIZES = ['tiny', 'small', 'medium', 'large', 'huge'] as const;
export type SizeClass = (typeof SIZES)[number];
export function sizeClass(largest: number): SizeClass {
  return largest < 0.1 ? 'tiny' : largest < 0.5 ? 'small' : largest < 1.5 ? 'medium' : largest < 5 ? 'large' : 'huge';
}

/** `radiate`: a microwave's waves, which heat what holds water and spark on metal and electronics (sim/appliances.ts). */
export const EVENTS = ['heat', 'cold', 'wet', 'impact', 'shock', 'cut', 'magnet', 'noise', 'scare', 'radiate'] as const;
export type SimEventType = (typeof EVENTS)[number];

/** The `becomes` keys: the reaction-table rows that can swap a thing's word (§2.4). */
export const BECOMES = ['toast', 'burn', 'melt', 'freeze', 'break'] as const;

/** Measure units (§3.1). The act language's schema owns measures; an emitter's radius takes the same shape. */
export const REL_UNITS = ['h', 'w', 'd', 's', 'r', 'travel', 'leg', 'reach', 'm'] as const;
const ANCHOR_SEL = /^[A-Za-z0-9_]{0,64}(\.[A-Za-z0-9_]{1,40}|@[a-z]{2,8}(:[lrc])?|%[a-z_]{2,16}(:[lrc])?(\.[a-z]{2,8})?)?$/;
export const PropsRelSchema = z
  .object({
    v: z.number().finite().min(-50).max(50),
    u: z.enum(REL_UNITS),
    of: z.string().regex(ANCHOR_SEL).optional(),
  })
  .strict();

export const EmitSchema = z
  .object({
    event: z.enum(EVENTS),
    /** An anchor selector, a set field (§3.2): '@slot' = every slot, '@base'. */
    at: z.string().max(40).regex(ANCHOR_SEL),
    /** Must hold: a state key ('on_fire') or an anchor ('@slider' = its mover is on). */
    when: z.string().max(40).optional(),
    /** °C, for heat and cold. */
    temp: z.number().min(-80).max(1200).optional(),
    power: z.number().min(0).max(10).default(1),
    /** Default: the anchor's extent; its `of` defaults to the emitting entity. */
    radius: PropsRelSchema.optional(),
  })
  .strict();
export type Emit = z.infer<typeof EmitSchema>;

export const PropsSchema = z
  .object({
    mat: z.enum(MATERIALS),
    /** Per-part materials where they differ from `mat`: { screen: 'glass' }. */
    parts: z.record(z.string().max(40), z.enum(MATERIALS)).optional(),
    flags: z.array(z.enum(FLAGS)).max(12),
    size: z.enum(SIZES),
    /** kg; when absent, density x part volumes x fill (infer.ts). */
    mass: z.number().positive().max(1e5).optional(),
    /** The part name of one serving or one unit: 'slice', 'sheet', 'phone'. */
    unit: z.string().max(40).optional(),
    /** What the thing turns into on a reaction row (§2.4): catalog words. */
    becomes: z.partialRecord(z.enum(BECOMES), z.string().max(60)).optional(),
    emits: z.array(EmitSchema).max(4).optional(),
    /** How sure the batch was (agreement between passes); absent for rules and hand edits. */
    conf: z.number().min(0).max(1).optional(),
  })
  .strict();
export type Props = z.infer<typeof PropsSchema>;

/**
 * A hand edit (props.overrides.json): any props field replaces the merged one, and `add` and `drop` change single
 * flags without restating the list. `note` says why, for the reviewer.
 */
export const PropsOverrideSchema = PropsSchema.partial()
  .extend({
    add: z.array(z.enum(FLAGS)).optional(),
    drop: z.array(z.enum(FLAGS)).optional(),
    note: z.string().max(200).optional(),
  })
  .strict();
export type PropsOverride = z.infer<typeof PropsOverrideSchema>;

/** Material densities, kg/m³ (§2.3's table, and plain values for the materials it leaves out). */
export const DENSITY: Record<Material, number> = {
  wood: 600,
  metal: 7800,
  plastic: 950,
  glass: 2500,
  paper: 700,
  cloth: 300,
  leather: 950,
  rubber: 1100,
  stone: 2500,
  ceramic: 2500,
  food: 600,
  liquid: 1000,
  flesh: 1000,
  plant: 500,
  wax: 900,
  ice: 900,
  foam: 60,
  electronic: 2000,
};

/** Flags in the order the sheet and the files list them. */
export function sortFlags(flags: Iterable<Flag>): Flag[] {
  const set = new Set(flags);
  return FLAGS.filter((f) => set.has(f));
}
