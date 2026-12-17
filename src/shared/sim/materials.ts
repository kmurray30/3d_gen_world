/**
 * Material thresholds (design §2.3): where each material ignites, how long it burns, where it melts and where it
 * toasts, in °C and seconds. Flags still decide whether a row applies at all: only `flammable` things ignite, only
 * `meltable` ones melt and only `toastable` ones brown, so a wooden chair has an ignition point but a stone one
 * never needs one.
 */
import type { Flag, Material, Props, SizeClass } from '../props/schema';

export interface MaterialHeat {
  /** Ignition point, °C, for `flammable` things. */
  ignite: number;
  /** Seconds a thing of it burns before it is used up. */
  burnS: number;
  /** Melting point, °C, for `meltable` things. */
  melt?: number;
}

/** The table, with plain values for the materials §2.3 leaves out (a flammable plastic toy, a leather jacket). */
export const MATERIAL_HEAT: Record<Material, MaterialHeat> = {
  paper: { ignite: 230, burnS: 3 },
  wood: { ignite: 300, burnS: 20 },
  cloth: { ignite: 250, burnS: 6 },
  plastic: { ignite: 400, burnS: 10, melt: 160 },
  wax: { ignite: 250, burnS: 30, melt: 60 },
  food: { ignite: 300, burnS: 30 },
  ice: { ignite: 9999, burnS: 1, melt: 0 },
  plant: { ignite: 300, burnS: 20 },
  leather: { ignite: 300, burnS: 10 },
  foam: { ignite: 250, burnS: 5, melt: 120 },
  rubber: { ignite: 350, burnS: 15, melt: 180 },
  flesh: { ignite: 9999, burnS: 1 },
  electronic: { ignite: 9999, burnS: 1 },
  metal: { ignite: 9999, burnS: 1 },
  glass: { ignite: 9999, burnS: 1 },
  ceramic: { ignite: 9999, burnS: 1 },
  stone: { ignite: 9999, burnS: 1 },
  liquid: { ignite: 9999, burnS: 1 },
};

/** Browning starts here (°C), for `toastable` things in contact heat. */
export const TOAST_C = 120;
/** A burning thing is a heat source this hot (°C). */
export const FLAME_C = 600;
/** Electronics break at this temperature (°C). */
export const ELECTRONIC_BREAK_C = 120;
/** Living and breakable things take heat damage above this (°C). */
export const HURT_C = 60;
/** A living thing this warm moves away from the heat, if it is free to (°C). */
export const FLEE_C = 45;
/** Living bodies warm and cool this much slower than their size alone says: they are mostly water. */
export const ALIVE_HEAT_K = 0.2;
/** The air. */
export const AMBIENT_C = 20;
/** Seconds a candle's wax (a meltable flame) or a lantern's oil lasts while lit. */
export const WAX_FUEL_S = 300;
export const OIL_FUEL_S = 600;
/** How much of its height a candle has lost when its wax is all burnt: a stub is left. */
export const SHRINK_SPENT = 0.85;

/**
 * Flame heat (owner: "holding a candle to something close enough can also light it on fire"). A heat source at
 * least FLAME_MIN_C hot is a flame: it heats from the flame itself (its emit anchor, wherever the thing is: on a
 * table, in a hand, carried in front of the player), by distance d from the flame to the nearest surface of the
 * heated thing, through f(d) = 1 / (1 + (d / d0)²), where d0 is the flame's own size (FLAME_D0_MIN..FLAME_D0_MAX,
 * half the flame part's largest extent). The thing is pulled toward 20 + (T − 20)·f at FLAME_RATE[its size] × f per
 * second, so with a 600 °C candle flame (d0 3 cm):
 *
 *   paper held in the flame (f ≈ 1): 230 °C in about 0.8 s;  2 cm off: about 1.5 s;  5 cm off: never (≈ 170 °C)
 *   a sofa (large) against it: about 4 s;  a plank house wall (huge): about 20 s
 *   anything 10 cm off or more: f < 0.09, under 75 °C, never catches; 30 cm: f ≈ 0.01, a heat too weak to count
 *
 * Heat below FLAME_WEAK of the flame's does not count at all (the thing cools at its own rate), so a candle on a
 * table 30 cm from a book, a lit fireplace walked past or a candle carried through a room light nothing. Burning
 * things spread by the burning-thing rule (kernel.ts), which reaches about half their size.
 */
export const FLAME_MIN_C = 300;
export const FLAME_RATE: Record<SizeClass, number> = { tiny: 0.6, small: 0.45, medium: 0.2, large: 0.1, huge: 0.03 };
export const FLAME_D0_MIN = 0.03;
export const FLAME_D0_MAX = 0.5;
/** How far out a flame is looked for, in flame sizes (f below 0.01 there). */
export const FLAME_SEARCH = 10;
/** A flame's heat weaker than this share of it is not counted. */
export const FLAME_WEAK = 0.05;
/** The falloff of flame heat with distance `d` from a flame of size `d0`. */
export const flameFalloff = (d: number, d0: number): number => 1 / (1 + (d / d0) * (d / d0));

/** How fast a thing of each size cools toward its resting temperature, per second (§2.3): a slice cools in a
 *  second or two, a house over half a minute. */
export const COOL_RATE: Record<SizeClass, number> = { tiny: 1, small: 1, medium: 0.3, large: 0.1, huge: 0.03 };

/** Where a thing rests when nothing heats or cools it: a snowball keeps below freezing, a hot thing stays hot. */
export function restTemp(p: Pick<Props, 'flags' | 'mat'> | null): number {
  if (!p) return AMBIENT_C;
  if (p.flags.includes('cold') || p.mat === 'ice') return -10;
  // (but only a thing the heat cannot hurt: a "hot" person, glass or candle — the flag comes from a part named
  // flame — rests at the air's temperature, or its own rows would read it as burning, breaking or melting)
  if (p.flags.includes('hot') && !p.flags.some((f) => f === 'alive' || f === 'breakable' || f === 'meltable')) return 80;
  return AMBIENT_C;
}

/** A thing's ignition point, burn time and melting point, from its material (and `meltable` food melts at 60). */
export function heatOf(p: Pick<Props, 'mat'>): MaterialHeat {
  return MATERIAL_HEAT[p.mat];
}

export const has = (p: Pick<Props, 'flags'> | null, f: Flag): boolean => !!p && p.flags.includes(f);
