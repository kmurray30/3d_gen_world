/**
 * The reaction table (design §2.4) as data: each row says what a thing must be (its requirement on props and
 * state), how a meter moves while the row's condition holds, and what happens when the meter crosses its
 * threshold. The kernel (kernel.ts) runs the rows over every active thing in sorted id order each tick, after heat
 * and water have been exchanged; outcomes go through the `Outcomes` it passes in, so the table never touches the
 * engine directly.
 *
 * Rows that need physics the kernel does not simulate yet (impact, magnet, shock, noise) are left out; their
 * meters and states are already in the schema.
 */
import type { Entity, Meter } from '../types';
import type { Expression } from '../gestures';
import type { Props } from '../props/schema';
import type { Step2 } from '../program/schema';
import { PROCESS_TABLE, beatSteps, contentClass, watery, type Effect, type Treatment } from './appliances';
import { ELECTRONIC_BREAK_C, FLAME_C, FLEE_C, HURT_C, OIL_FUEL_S, SHRINK_SPENT, TOAST_C, WAX_FUEL_S, has, heatOf } from './materials';

/** What a row sees of one thing this tick. */
export interface RowCtx {
  e: Entity;
  p: Props | null;
  /** The meters, read and written in place (the kernel quantises them afterwards). */
  m: Partial<Record<Meter, number>>;
  /** Its temperature now (the resting temperature when it has no `temp` meter). */
  temp: number;
  /** The hottest contact source it touches this tick (°C), if any: a toaster slot, a burning thing it sits on. */
  contact: number | null;
  /** Seconds this tick covers. */
  dt: number;
  /** Seconds a thing of its material and size burns before it is used up. */
  burnS: number;
  /** What it sits in or on (a toaster, for a slice in its slot). */
  host: Entity | null;
  /** The thing whose heat reaches it most this tick, if any. */
  hotFrom: string | null;
  /** The burning building it is inside, if any. */
  inside: string | null;
  /** A thing that makes a flame (a candle, a lantern, a torch, a lighter): whether its flame is lit; null otherwise. */
  flame: 'lit' | 'out' | null;
  /** Whether a command or verb is moving it now (a living thing doing something does not flee). */
  busy: () => boolean;
  /** A microwave's waves on it this tick (their power; 0 for none): sim/appliances.ts. */
  rad: number;
}

/** What a row may do when it fires. */
export interface Outcomes {
  state(e: Entity, key: string, value: boolean): void;
  /** Swap the thing's word (`becomes`): meters and states carry over. */
  become(e: Entity, word: string): void;
  effect(e: Entity, name: Effect, dur: number): void;
  /** Steps on the thing (an appliance's beat: a clip, a line, an effect, a swell). */
  run(e: Entity, steps: Step2[]): void;
  /** Out of the thing it is in, landing in front of it. */
  hopOut(e: Entity): void;
  /** Call a shared verb with the thing as `self` (the melt row calls `melt`). */
  call(e: Entity, verb: string): void;
  /** Play a whole-body clip (fall_over). */
  anim(e: Entity, name: string): void;
  /** A line, and a face. */
  say(e: Entity, text: string): void;
  face(e: Entity, x: Expression): void;
  /** Move away from a thing (out of a fire's heat). */
  flee(e: Entity, from: string): void;
  /** A burnt-out thing: removed, with ash where it stood (a structure is left standing, charred). */
  burnOut(e: Entity): void;
  /** Lights out: every light mover off (a broken lamp, a soaked phone, a candle put out). */
  lightsOff(e: Entity): void;
  /** Its flame lit (a candle's wick catches): the flame shows, and a candle or a lantern is on fire. */
  flameOn(e: Entity): void;
}

export interface Row {
  id: string;
  /** Whether the row applies to this thing at all. */
  requires: (c: RowCtx) => boolean;
  /** Move the row's meter for this tick (called every tick the row applies). */
  accrue?: (c: RowCtx) => void;
  /** Whether the row's threshold is crossed and its outcome has not happened yet. */
  crossed: (c: RowCtx) => boolean;
  fire: (c: RowCtx, o: Outcomes) => void;
}

const add = (c: RowCtx, k: Meter, v: number) => {
  c.m[k] = Math.min(1, (c.m[k] ?? 0) + v);
};
const isOn = (e: Entity, k: string) => e.state[k] === true;
/** A thing is hot (as a state) from this, and cold to this (°C). */
export const HOT_C = 50;
export const COLD_C = 6;
/** Something one carries about (not a creature, not a building): what keeps being hot or cold as a state. */
const portable = (c: RowCtx) => has(c.p, 'holdable') && !has(c.p, 'alive') && !c.e.structure;

/** A meltable thing's melting point: its material's (wax 60, plastic 160, ice 0), else 60 °C (cheese, chocolate,
 *  butter). Only `meltable` things melt: bread is food but never melts. */
export function meltPoint(p: Props): number | null {
  return has(p, 'meltable') ? (heatOf(p).melt ?? 60) : null;
}

/** A thing that burns as a contained flame (a candle's wick, a lantern): its props emit heat while it is on fire,
 *  so it lights things near its flame, and it burns its fuel down rather than catching (a candle shrinks to a stub,
 *  a lantern runs dry). */
export function containedFlame(p: Pick<Props, 'emits'> | null): boolean {
  return !!p?.emits?.some((x) => x.event === 'heat' && x.when === 'on_fire');
}

/** A contained flame still in its holder: one knocked over has spilled, and burns like anything else. */
export function contained(e: Entity, p: Props | null): boolean {
  return containedFlame(p) && e.state.spilled !== true;
}

/** Seconds of fuel a contained flame has: a candle's wax, else a lantern's oil. */
export function fuelS(p: Props | null): number {
  return has(p, 'meltable') ? WAX_FUEL_S : OIL_FUEL_S;
}

/** How much of its height a burning candle has lost (0..SHRINK_SPENT): wax flames shrink as they burn. */
export function shrinkOf(e: Pick<Entity, 'sim'>, p: Pick<Props, 'flags' | 'emits'> | null): number {
  return containedFlame(p) && has(p, 'meltable') ? Math.min(1, e.sim?.used ?? 0) * SHRINK_SPENT : 0;
}

/** Where a thing catches: its material's point, lower as it dries and chars (melted cheese smoulders, then flares). */
export function ignitePoint(p: Props, char: number): number {
  return heatOf(p).ignite * (1 - 0.5 * Math.min(1, char));
}

/**
 * The microwave's rows, built from the process table (appliances.ts): its waves accumulate a `dose` on what is
 * inside; the thing's class says what shows when they start, what repeats while they work, and what it ends as.
 * (Heating what holds water is the kernel's exchange: it pulls the thing toward the row's `heat`.)
 */
const radiating = (c: RowCtx): Treatment | null => (c.rad > 0 || (c.m.dose ?? 0) > 0 ? (PROCESS_TABLE.radiate[contentClass(c.p)] ?? null) : null);
const DOSE_DECAY = 2;
const resultDone = (c: RowCtx, t: Treatment): boolean => {
  const r = t.result;
  if (!r) return true;
  if (r.states) return Object.keys(r.states).every((k) => c.e.state[k] === true);
  if (r.ignite) return isOn(c.e, 'on_fire') || isOn(c.e, 'burnt');
  return false;
};
export const RADIATE_ROWS: readonly Row[] = [
  {
    id: 'radiate',
    requires: (c) => c.rad > 0 || (c.m.dose ?? 0) > 0,
    accrue: (c) => {
      if (c.rad > 0) c.m.dose = (c.m.dose ?? 0) + c.dt;
      else c.m.dose = Math.max(0, (c.m.dose ?? 0) - (radiating(c)?.decay ?? DOSE_DECAY) * c.dt);
    },
    // the moment the waves start on it: its first tick
    crossed: (c) => c.rad > 0 && (c.m.dose ?? 0) <= c.dt + 1e-6 && !!radiating(c)?.onset,
    fire: (c, o) => o.run(c.e, beatSteps(c.e.id, radiating(c)!.onset)),
  },
  {
    id: 'radiate_during',
    requires: (c) => c.rad > 0 && !!radiating(c)?.during,
    crossed: () => true,
    fire: (c, o) => {
      const d = radiating(c)!.during!;
      if (d.fx) o.effect(c.e, d.fx, d.fxDur ?? 0.6);
    },
  },
  {
    id: 'radiate_result',
    requires: (c) => c.rad > 0 && !!radiating(c)?.result,
    crossed: (c) => {
      const t = radiating(c)!;
      if (resultDone(c, t)) return false;
      const a = t.result!.after;
      // (after no dose at all: the moment the waves start, once)
      if ('dose' in a) return a.dose === 0 ? (c.m.dose ?? 0) <= c.dt + 1e-6 : (c.m.dose ?? 0) >= a.dose;
      return c.temp >= a.temp;
    },
    fire: (c, o) => {
      const r = radiating(c)!.result!;
      for (const [k, v] of Object.entries(r.states ?? {})) o.state(c.e, k, v);
      if (c.host) for (const [k, v] of Object.entries(r.host ?? {})) o.state(c.host, k, v);
      if (r.char) c.m.char = Math.max(c.m.char ?? 0, r.char);
      if (r.lightsOff) o.lightsOff(c.e);
      // past its ignition point: the ignite row below lights it this same tick
      // (a candle or a lantern is lit instead: its flame is its fire)
      if (r.ignite && c.p) {
        if (containedFlame(c.p)) o.state(c.e, 'on_fire', true);
        else c.m.temp = Math.max(c.temp, ignitePoint(c.p, c.m.char ?? 0) + 1);
      }
      const steps = beatSteps(c.e.id, r.beat);
      if (r.scale) steps.push({ op: 'set', id: c.e.id, scale: Math.min(5, Math.round(c.e.scale * r.scale * 1000) / 1000), dur: 0.6 });
      if (steps.length) o.run(c.e, steps);
      if (r.hopOut) o.hopOut(c.e);
    },
  },
  {
    // left in too long (a living thing cooked twice running): dead, and dead stays dead
    id: 'radiate_fatal',
    requires: (c) => c.rad > 0 && !!radiating(c)?.fatal && !isOn(c.e, 'dead'),
    crossed: (c) => (c.m.dose ?? 0) >= radiating(c)!.fatal!.dose,
    fire: (c, o) => o.run(c.e, beatSteps(c.e.id, radiating(c)!.fatal!.beat)),
  },
];

export const ROWS: readonly Row[] = [
  ...RADIATE_ROWS,
  {
    // water puts a fire out (before ignition, so a soaked thing never relights in the same tick)
    id: 'douse',
    requires: (c) => isOn(c.e, 'on_fire') || c.flame === 'lit',
    crossed: (c) => (c.m.wet ?? 0) >= 0.5,
    fire: (c, o) => {
      o.state(c.e, 'on_fire', false);
      // a flame drowned: its flame goes out too (a candle, a torch), or it would light again
      if (c.flame !== null) o.lightsOff(c.e);
      // the water takes the heat with it, so it does not relight as it dries
      c.m.temp = Math.min(c.temp, 100);
      o.effect(c.e, 'steam', 2.5);
    },
  },
  {
    id: 'toast',
    requires: (c) => has(c.p, 'toastable') || (c.m.brown ?? 0) > 0,
    accrue: (c) => {
      if (has(c.p, 'toastable') && c.contact !== null && c.temp >= TOAST_C) add(c, 'brown', 0.21 * c.dt);
    },
    crossed: (c) => ((c.m.brown ?? 0) >= 0.5 && !isOn(c.e, 'toasted')) || ((c.m.brown ?? 0) >= 1 && !isOn(c.e, 'burnt')),
    fire: (c, o) => {
      const b = c.m.brown ?? 0;
      if (b >= 1 && !isOn(c.e, 'burnt')) {
        o.state(c.e, 'toasted', true);
        o.state(c.e, 'burnt', true);
        o.effect(c.e, 'smoke', 2);
        const to = c.p?.becomes?.burn;
        if (to) o.become(c.e, to);
        return;
      }
      o.state(c.e, 'toasted', true);
      const to = c.p?.becomes?.toast;
      if (to) o.become(c.e, to);
    },
  },
  {
    id: 'melt',
    requires: (c) => !!c.p && meltPoint(c.p) !== null,
    accrue: (c) => {
      if (c.temp >= meltPoint(c.p!)!) add(c, 'melt', 0.5 * c.dt);
    },
    crossed: (c) => (c.m.melt ?? 0) >= 1 && !isOn(c.e, 'melted'),
    fire: (c, o) => {
      o.state(c.e, 'melted', true);
      o.effect(c.e, 'drip', 2);
      // melted into a slot or a hollow, it sets there: stuck, and its host gummed up with it
      if (c.host && c.e.anchor) {
        o.state(c.e, 'stuck', true);
        o.state(c.host, 'gunked', true);
      }
      const to = c.p?.becomes?.melt;
      if (to) o.become(c.e, to);
      else o.call(c.e, 'melt');
    },
  },
  {
    // a flammable thing held against heat short of catching (melted cheese in a toaster, a chair on a stove) dries
    // and chars, smoking, and catches sooner the more it has charred. Toastable things brown instead.
    id: 'smoulder',
    requires: (c) => has(c.p, 'flammable') && !has(c.p, 'toastable') && !containedFlame(c.p) && !isOn(c.e, 'on_fire') && !isOn(c.e, 'burnt_out'),
    accrue: (c) => {
      if (c.contact !== null && c.temp >= TOAST_C && (c.m.wet ?? 0) < 0.3) add(c, 'char', (2 * c.dt) / c.burnS);
    },
    // it smoulders while the heat holds it, and stops once it is taken off the heat (so it can smoulder again)
    crossed: (c) => isOn(c.e, 'smouldering') !== ((c.m.char ?? 0) > 0.05 && c.contact !== null),
    fire: (c, o) => {
      const on = !isOn(c.e, 'smouldering');
      o.state(c.e, 'smouldering', on);
      if (on) o.effect(c.e, 'smoke', 3);
    },
  },
  {
    id: 'ignite',
    requires: (c) => (has(c.p, 'flammable') || !!c.e.structure) && !containedFlame(c.p),
    crossed: (c) => !isOn(c.e, 'on_fire') && !isOn(c.e, 'burnt_out') && has(c.p, 'flammable') && (c.m.wet ?? 0) < 0.3 && c.temp >= ignitePoint(c.p!, c.m.char ?? 0),
    fire: (c, o) => {
      o.state(c.e, 'on_fire', true);
      o.state(c.e, 'smouldering', false);
      c.m.temp = Math.max(c.temp, FLAME_C);
    },
  },
  {
    // a flame thing whose flame is out catches from another flame held to its wick (a candle lit from a candle, a
    // torch from a fire): at its material's ignition point, at most 300 °C (a wick); spent or wet, never
    id: 'kindle',
    requires: (c) => c.flame === 'out' && !isOn(c.e, 'spent') && !isOn(c.e, 'burnt_out'),
    crossed: (c) => (c.m.wet ?? 0) < 0.3 && c.temp >= Math.min(300, c.p ? heatOf(c.p).ignite : 300),
    fire: (c, o) => {
      o.flameOn(c.e);
      c.m.temp = Math.min(c.temp, 100);
    },
  },
  {
    // a lit candle burns its wax down (it shrinks to a stub) and a lantern its oil; spent, it goes out for good
    id: 'fuel',
    requires: (c) => isOn(c.e, 'on_fire') && contained(c.e, c.p),
    accrue: (c) => add(c, 'used', c.dt / fuelS(c.p)),
    crossed: (c) => (c.m.used ?? 0) >= 1,
    fire: (c, o) => {
      o.state(c.e, 'on_fire', false);
      o.state(c.e, 'spent', true);
      o.lightsOff(c.e);
      o.effect(c.e, 'smoke', 1.5);
    },
  },
  {
    // a lit candle or lantern knocked over: the wax or oil spills, and its flame is loose (it burns like anything
    // else, and what it lies on can catch)
    id: 'spill',
    requires: (c) => isOn(c.e, 'on_fire') && contained(c.e, c.p),
    crossed: (c) => Math.abs(c.e.tilt ?? 0) >= 45,
    fire: (c, o) => {
      o.state(c.e, 'spilled', true);
      o.effect(c.e, 'drip', 2);
    },
  },
  {
    // a burning thing chars until it is used up; one that cannot burn (stone set alight by a command) scorches and
    // goes out after its burn time
    id: 'burn',
    requires: (c) => isOn(c.e, 'on_fire') && !contained(c.e, c.p),
    accrue: (c) => {
      add(c, 'char', c.dt / c.burnS);
      c.m.temp = Math.max(c.m.temp ?? c.temp, FLAME_C);
    },
    crossed: (c) => (c.m.char ?? 0) >= 1,
    fire: (c, o) => {
      if (!has(c.p, 'flammable')) {
        o.state(c.e, 'on_fire', false);
        c.m.temp = Math.min(c.temp, 100);
        return;
      }
      o.burnOut(c.e);
    },
  },
  {
    id: 'short',
    requires: (c) => (c.p?.mat === 'electronic' || has(c.p, 'electric')) && !isOn(c.e, 'broken'),
    crossed: (c) => c.temp >= ELECTRONIC_BREAK_C || (has(c.p, 'electric') && (c.m.wet ?? 0) >= 0.5),
    fire: (c, o) => {
      o.state(c.e, 'broken', true);
      o.state(c.e, 'sparking', true);
      o.effect(c.e, 'sparks', 1.5);
      o.lightsOff(c.e);
      // cooked, it pops and chars (and smokes a while); drowned, it only fizzles out
      if (c.temp >= ELECTRONIC_BREAK_C) {
        o.state(c.e, 'charred', true);
        c.m.char = Math.max(c.m.char ?? 0, 0.55);
        o.effect(c.e, 'smoke', 6);
        o.run(c.e, [{ op: 'say', id: c.e.id, text: 'POP! *fizzle*', dur: 1.6 }]);
      } else o.run(c.e, [{ op: 'say', id: c.e.id, text: 'Bzzt... fzzt.', dur: 1.6 }]);
    },
  },
  {
    // portable things carry how hot or cold they are as a state for a while (steam off hot food, frost on a cold
    // drink), which fades as they come back to the air's temperature
    id: 'warm',
    requires: (c) => portable(c) && !isOn(c.e, 'on_fire'),
    crossed: (c) => (!isOn(c.e, 'hot') && c.temp >= HOT_C) || (isOn(c.e, 'hot') && c.temp < HOT_C - 10),
    fire: (c, o) => {
      const on = !isOn(c.e, 'hot');
      o.state(c.e, 'hot', on);
      if (on && watery(c.p)) o.effect(c.e, 'steam', 3);
    },
  },
  {
    id: 'chill',
    requires: portable,
    crossed: (c) => (!isOn(c.e, 'cold') && c.temp <= COLD_C) || (isOn(c.e, 'cold') && c.temp > COLD_C + 4),
    fire: (c, o) => o.state(c.e, 'cold', !isOn(c.e, 'cold')),
  },
  {
    // something the kernel froze thaws again once it is above freezing
    id: 'thaw',
    requires: (c) => isOn(c.e, 'frozen') && c.m.frost !== undefined,
    accrue: (c) => {
      if (c.temp > 0) c.m.frost = Math.max(0, (c.m.frost ?? 0) - 0.1 * c.dt);
    },
    crossed: (c) => (c.m.frost ?? 0) <= 0,
    fire: (c, o) => {
      o.state(c.e, 'frozen', false);
      o.effect(c.e, 'drip', 2);
    },
  },
  {
    // paper soaks through: soggy (it cannot be read) until it has dried out
    id: 'soggy',
    requires: (c) => c.p?.mat === 'paper' && !c.e.structure,
    crossed: (c) => (!isOn(c.e, 'soggy') && (c.m.wet ?? 0) >= 0.5) || (isOn(c.e, 'soggy') && (c.m.wet ?? 0) < 0.05),
    fire: (c, o) => {
      const on = !isOn(c.e, 'soggy');
      o.state(c.e, 'soggy', on);
      if (on) o.effect(c.e, 'drip', 2);
    },
  },
  {
    id: 'freeze',
    requires: (c) => !!c.p && (has(c.p, 'liquid') || has(c.p, 'alive') || c.p.mat === 'food' || c.p.mat === 'liquid'),
    accrue: (c) => {
      if (c.temp <= 0) add(c, 'frost', 0.2 * c.dt);
    },
    crossed: (c) => (c.m.frost ?? 0) >= 1 && !isOn(c.e, 'frozen'),
    fire: (c, o) => {
      o.state(c.e, 'frozen', true);
      const to = c.p?.becomes?.freeze;
      if (to) o.become(c.e, to);
    },
  },
  {
    // a living thing shut in the cold (a fridge) shivers under frost, by the process table (appliances.ts
    // PROCESS_TABLE.cold.alive); out of the cold it warms up and stops
    id: 'shiver',
    requires: (c) => has(c.p, 'alive') && !isOn(c.e, 'dead') && (isOn(c.e, 'shivering') || (c.m.chill ?? 0) > 0 || (c.contact !== null && c.contact <= COLD_C)),
    accrue: (c) => {
      if (c.contact !== null && c.contact <= COLD_C) c.m.chill = Math.min(1, (c.m.chill ?? 0) + c.dt / (PROCESS_TABLE.cold.alive!.result!.after as { dose: number }).dose);
      else c.m.chill = Math.max(0, (c.m.chill ?? 0) - 0.1 * c.dt);
    },
    crossed: (c) => (!isOn(c.e, 'shivering') && (c.m.chill ?? 0) >= 0.999) || (isOn(c.e, 'shivering') && (c.m.chill ?? 0) <= 0),
    fire: (c, o) => {
      const r = PROCESS_TABLE.cold.alive!.result!;
      const on = !isOn(c.e, 'shivering');
      for (const k of Object.keys(r.states ?? {})) o.state(c.e, k, on);
      if (on) o.run(c.e, beatSteps(c.e.id, r.beat));
    },
  },
  {
    // a living thing that feels the heat gets out of it, unless it is busy (putting the fire out) or cannot move
    id: 'flee',
    requires: (c) => has(c.p, 'alive') && !isOn(c.e, 'knocked_out') && !isOn(c.e, 'dead') && !isOn(c.e, 'asleep') && !isOn(c.e, 'frozen'),
    crossed: (c) => c.temp >= FLEE_C && c.hotFrom !== null && !c.busy(),
    fire: (c, o) => {
      o.face(c.e, 'scared');
      o.say(c.e, c.e.state.on_fire === true ? 'Aaah! Hot hot hot!' : 'Too hot!');
      o.flee(c.e, c.hotFrom!);
    },
  },
  {
    // smoke, not heat, is what makes someone inside a burning building pass out
    id: 'smoke',
    requires: (c) => has(c.p, 'alive') && (c.inside !== null || (c.m.smoke ?? 0) > 0),
    accrue: (c) => {
      if (c.inside !== null) add(c, 'smoke', 0.05 * c.dt);
      else c.m.smoke = Math.max(0, (c.m.smoke ?? 0) - 0.1 * c.dt);
    },
    crossed: (c) => (c.m.smoke ?? 0) >= 1 && !isOn(c.e, 'knocked_out') && !isOn(c.e, 'dead'),
    fire: (c, o) => {
      o.state(c.e, 'knocked_out', true);
      o.anim(c.e, 'fall_over');
    },
  },
  {
    // heat burns: a living thing that could not get away is burnt (and says so); a breakable thing breaks
    id: 'hurt',
    requires: (c) => has(c.p, 'alive') || has(c.p, 'breakable'),
    accrue: (c) => {
      if (c.temp > HURT_C) add(c, 'dmg', 0.1 * c.dt);
    },
    crossed: (c) => (c.m.dmg ?? 0) >= 1 && !isOn(c.e, has(c.p, 'alive') ? 'burned' : 'broken') && !isOn(c.e, 'dead'),
    fire: (c, o) => {
      if (has(c.p, 'alive')) {
        o.state(c.e, 'burned', true);
        o.face(c.e, 'sad');
        o.say(c.e, 'Ow, I got burned!');
        return;
      }
      o.state(c.e, 'broken', true);
      const to = c.p?.becomes?.break;
      if (to) o.become(c.e, to);
    },
  },
];

/**
 * Whether any row could react to heat of this temperature on this thing: the test for `inert` (§2.4), when a slot
 * heats something nothing in the table will do anything to (a sock in the toaster hops back out).
 */
export function reactsToHeat(p: Props | null, t: number): boolean {
  if (!p) return false;
  if (has(p, 'toastable') && t >= TOAST_C) return true;
  const mp = meltPoint(p);
  if (mp !== null && t > mp) return true;
  if (has(p, 'flammable') && !containedFlame(p) && t > heatOf(p).ignite) return true;
  if (has(p, 'flammable') && !containedFlame(p) && !has(p, 'toastable') && t >= TOAST_C) return true;
  if ((p.mat === 'electronic' || has(p, 'electric')) && t > ELECTRONIC_BREAK_C) return true;
  if ((has(p, 'alive') || has(p, 'breakable')) && t > HURT_C) return true;
  return false;
}
