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
import type { Props } from '../props/schema';
import { ELECTRONIC_BREAK_C, FLAME_C, HURT_C, TOAST_C, has, heatOf } from './materials';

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
}

/** What a row may do when it fires. */
export interface Outcomes {
  state(e: Entity, key: string, value: boolean): void;
  /** Swap the thing's word (`becomes`): meters and states carry over. */
  become(e: Entity, word: string): void;
  effect(e: Entity, name: 'smoke' | 'steam' | 'sparks' | 'drip', dur: number): void;
  /** Call a shared verb with the thing as `self` (the melt row calls `melt`). */
  call(e: Entity, verb: string): void;
  /** Play a whole-body clip (fall_over). */
  anim(e: Entity, name: string): void;
  /** A burnt-out thing: removed, with ash where it stood (a structure is left standing, charred). */
  burnOut(e: Entity): void;
  /** Lights out: every light mover off (a broken lamp, a soaked phone). */
  lightsOff(e: Entity): void;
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

/** A meltable thing's melting point: its material's (wax 60, plastic 160, ice 0), else 60 °C (cheese, chocolate,
 *  butter). Only `meltable` things melt: bread is food but never melts. */
export function meltPoint(p: Props): number | null {
  return has(p, 'meltable') ? (heatOf(p).melt ?? 60) : null;
}

/** A thing that burns as a contained flame (a candle's wick, a lantern): its props emit heat while it is on fire,
 *  so it lights things near its flame but is not itself consumed, and its fire never spreads on its own. */
export function containedFlame(p: Props | null): boolean {
  return !!p?.emits?.some((x) => x.event === 'heat' && x.when === 'on_fire');
}

export const ROWS: readonly Row[] = [
  {
    // water puts a fire out (before ignition, so a soaked thing never relights in the same tick)
    id: 'douse',
    requires: (c) => isOn(c.e, 'on_fire'),
    crossed: (c) => (c.m.wet ?? 0) >= 0.5,
    fire: (c, o) => {
      o.state(c.e, 'on_fire', false);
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
      const to = c.p?.becomes?.melt;
      if (to) o.become(c.e, to);
      else o.call(c.e, 'melt');
    },
  },
  {
    id: 'ignite',
    requires: (c) => (has(c.p, 'flammable') || !!c.e.structure) && !containedFlame(c.p),
    crossed: (c) => !isOn(c.e, 'on_fire') && !isOn(c.e, 'burnt_out') && has(c.p, 'flammable') && (c.m.wet ?? 0) < 0.3 && c.temp >= heatOf(c.p!).ignite,
    fire: (c, o) => {
      o.state(c.e, 'on_fire', true);
      c.m.temp = Math.max(c.temp, FLAME_C);
    },
  },
  {
    // a burning thing chars until it is used up; one that cannot burn (stone set alight by a command) scorches and
    // goes out after its burn time
    id: 'burn',
    requires: (c) => isOn(c.e, 'on_fire') && !containedFlame(c.p),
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
    id: 'hurt',
    requires: (c) => has(c.p, 'alive') || has(c.p, 'breakable'),
    accrue: (c) => {
      if (c.temp > HURT_C) add(c, 'dmg', 0.1 * c.dt);
    },
    crossed: (c) => (c.m.dmg ?? 0) >= 1 && !isOn(c.e, has(c.p, 'alive') ? 'knocked_out' : 'broken'),
    fire: (c, o) => {
      if (has(c.p, 'alive')) {
        o.state(c.e, 'knocked_out', true);
        o.anim(c.e, 'fall_over');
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
  if ((p.mat === 'electronic' || has(p, 'electric')) && t > ELECTRONIC_BREAK_C) return true;
  if ((has(p, 'alive') || has(p, 'breakable')) && t > HURT_C) return true;
  return false;
}
