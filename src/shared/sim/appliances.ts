/**
 * Appliances act on what is in them by what it is made of, visibly and lastingly (universal rule 15: "a phone in a
 * microwave sparks, chars and stops working"). Two tables, both data:
 *
 * 1. **PROCESSES**: process × content class → what happens. A process is what an appliance (or the world) does to
 *    the things it holds or touches: `radiate` (a microwave's waves, while its turntable turns), `heat` (a toaster's
 *    slots, an oven, a fire), `cold` (a fridge), `wet` (water, rain, a puddle) and `shock` (a live slot: a fork in a
 *    toaster). The content class comes from a thing's props (its flags and material), never its word, so every word
 *    in the catalog with the right flags gets the same treatment. `radiate` rows run here (`RADIATE_ROWS`, the
 *    kernel's rows built from the table); `heat`, `cold` and `wet` are the kernel's own rows (reactions.ts: toast,
 *    melt, smoulder, ignite, short, freeze, douse, warm, chill, thaw, soggy) and their entries here say which row
 *    does it and what lasting state it leaves, for the sweep test and the docs.
 *
 * 2. **OUT_OF_ORDER**: lasting state × what a thing is → what it no longer does. A broken phone cannot call (the
 *    call fizzles with a sad bonk), a charred or soggy page cannot be read, a frozen drink cannot be drunk; burnt or
 *    charred food makes whoever eats it cough (`EAT_AFTER`). The action buttons say "Try to call someone", and
 *    typed commands, clicks and the buttons all go through the same check (`outOfOrder`).
 *
 * Everything here is deterministic: no randomness, and the beats are steps the engine runs and logs.
 */
import type { Entity } from '../types';
import type { Expression } from '../gestures';
import type { Step2 } from '../program/schema';
import { ANIM, EFFECTS } from '../schema';
/** What these tables read of a thing's props: its material and flags (props or the engine's view of them). */
export interface PropsLike {
  mat?: string;
  flags?: readonly string[];
}
const has = (p: PropsLike | null | undefined, f: string): boolean => !!p?.flags?.includes(f);

export type Effect = (typeof EFFECTS)[number];
export type Anim = (typeof ANIM)[number];

/* ----- content classes ----- */

/** What a thing is, as far as an appliance cares, first match wins. */
export const CONTENT_CLASSES = ['alive', 'electronic', 'metal', 'bursts', 'pops', 'puffs', 'watery', 'flammable', 'inert'] as const;
export type ContentClass = (typeof CONTENT_CLASSES)[number];

/** Holds water, so a microwave heats it: food, drinks, liquids, ice. */
export function watery(p: PropsLike | null): boolean {
  return !!p && (p.mat === 'food' || p.mat === 'liquid' || p.mat === 'ice' || has(p, 'edible') || has(p, 'drinkable') || has(p, 'liquid'));
}
/** Electronics: a circuit inside (a phone, a laptop, a remote, a toaster). */
export function electronic(p: PropsLike | null): boolean {
  return !!p && (p.mat === 'electronic' || has(p, 'electric'));
}

export function contentClass(p: PropsLike | null): ContentClass {
  if (!p) return 'inert';
  if (has(p, 'alive')) return 'alive';
  if (electronic(p)) return 'electronic';
  if (p.mat === 'metal' || has(p, 'conductive')) return 'metal';
  if (has(p, 'bursts')) return 'bursts';
  if (has(p, 'pops')) return 'pops';
  if (has(p, 'puffs')) return 'puffs';
  if (watery(p)) return 'watery';
  if (has(p, 'flammable')) return 'flammable';
  return 'inert';
}

/* ----- the process table ----- */

export const PROCESSES = ['radiate', 'heat', 'cold', 'wet', 'shock'] as const;
export type Process = (typeof PROCESSES)[number];

/** A moment of it: an effect on the thing, a line it says, a clip it plays. */
export interface Beat {
  fx?: Effect;
  fxDur?: number;
  line?: string;
  anim?: Anim;
  face?: Expression;
  /** Lasting states it sets (a living thing left too long in the microwave: `dead`, set as a step, so death is
   *  death.ts's: it falls, bystanders react, it stays dead). */
  state?: Record<string, boolean>;
}

export interface Treatment {
  /** `radiate`: heat it toward this (°C) while it works (things that hold water). */
  heat?: number;
  /** The moment it starts working on it. */
  onset?: Beat;
  /** Again every half second while it works (sparks, arcs, steam). */
  during?: Beat;
  /** What it ends as: after this long under it (`dose`, seconds) or once this hot (`temp`, °C). */
  result?: {
    after: { dose: number } | { temp: number };
    /** States set on it (lasting). */
    states?: Record<string, boolean>;
    /** States set on the appliance it is in (an egg bursts all over the microwave's inside). */
    host?: Record<string, boolean>;
    /** Char it at least this much (the look: darkened). */
    char?: number;
    /** Grow it by this factor (a marshmallow swells, popcorn puffs up). */
    scale?: number;
    /** It catches fire (heat past its ignition point: the kernel's own ignite row lights it). */
    ignite?: true;
    /** Its lights go out (a screen goes black). */
    lightsOff?: true;
    /** It hops out of the appliance (what nothing happens to pops back out of a slot). */
    hopOut?: true;
    beat: Beat;
  };
  /** Left in it this long more (`dose`, seconds), it dies (a living thing: dead stays dead, universal rule 10). */
  fatal?: { dose: number; beat: Beat };
  /** How fast the dose wears off out of it, per second (default 2: a phone's sparking stops at once; a living
   *  thing's frazzle stays with it, so a second go in finishes it). */
  decay?: number;
  /** What the living thing remembers of whoever shut it in (mind/memory.ts ACTS), once the result has happened. */
  remember?: string;
  /** The kernel row that does it, for processes the kernel's own rows run (reactions.ts). */
  row?: string;
  /** The lasting state it is left in (one of them), what the sweep test checks; none for "nothing happens". */
  expect: string[];
  /** The visible effect the sweep test checks for (an effect event, or a line said). */
  shows: Effect | 'line' | 'move' | 'none';
  note: string;
}

const SPARKS: Beat = { fx: 'sparks', fxDur: 0.8 };
const ARCS: Beat = { fx: 'arcs', fxDur: 0.7 };

export const PROCESS_TABLE: Record<Process, Partial<Record<ContentClass, Treatment>>> = {
  // a microwave's waves, while its turntable turns: what holds water heats, metal arcs, circuits fry, dry things burn
  radiate: {
    // a living thing shut in (engine/contain.ts keeps it in while the door is shut): it panics, sparks fly off it,
    // it comes out frazzled, singed and furious; cooked again before it has recovered, it does not come out
    alive: {
      onset: { ...SPARKS, line: 'AAAH! Bzzt! Let me OUT!', face: 'scared', anim: 'shake' },
      during: { fx: 'sparks', fxDur: 0.6 },
      result: { after: { dose: 1.5 }, states: { frazzled: true, charred: true }, char: 0.3, beat: { fx: 'smoke', fxDur: 4, line: 'Ow! OW! *cough* You MONSTER!', anim: 'shake', face: 'angry' } },
      fatal: { dose: 7, beat: { fx: 'smoke', fxDur: 8, line: '*fzzt*... x_x', state: { dead: true } } },
      decay: 0.02,
      remember: 'microwaved',
      expect: ['frazzled', 'charred'],
      shows: 'sparks',
      note: 'kept in by the shut door, it panics and zaps: out it comes frazzled, singed and furious; twice running and it is dead',
    },
    electronic: {
      onset: { ...SPARKS, line: 'Bzzt! Krrk-krrk!', anim: 'shake' },
      during: { fx: 'sparks', fxDur: 0.6 },
      result: { after: { dose: 1.5 }, states: { broken: true, charred: true, sparking: true }, char: 0.55, lightsOff: true, beat: { fx: 'smoke', fxDur: 8, line: 'POP! *fizzle*', anim: 'hop' } },
      expect: ['broken', 'charred'],
      shows: 'sparks',
      note: 'sparks and pops, comes out charred and dead',
    },
    metal: {
      onset: { ...ARCS, line: 'Krzzt! Crackle-crackle!' },
      during: ARCS,
      result: { after: { dose: 2.5 }, states: { charred: true }, char: 0.35, beat: { fx: 'smoke', fxDur: 5, line: 'Fzzt...' } },
      expect: ['charred'],
      shows: 'arcs',
      note: 'lightning arcs flash round it, then it smokes, scorched',
    },
    bursts: {
      heat: 100,
      onset: { fx: 'steam', fxDur: 1, anim: 'wobble' },
      result: { after: { temp: 75 }, states: { burst: true, hot: true }, host: { gunked: true }, beat: { fx: 'splat', fxDur: 0.6, line: 'BANG!', anim: 'bounce' } },
      expect: ['burst'],
      shows: 'splat',
      note: 'heated through, it explodes all over the inside',
    },
    pops: {
      heat: 100,
      onset: { anim: 'wobble' },
      during: { fx: 'popcorn', fxDur: 0.5 },
      result: { after: { temp: 70 }, states: { popped: true, hot: true }, scale: 1.4, beat: { fx: 'popcorn', fxDur: 1.2, line: 'Pop! Pop-pop-pop!', anim: 'bounce' } },
      expect: ['popped'],
      shows: 'popcorn',
      note: 'pops and puffs up',
    },
    puffs: {
      heat: 100,
      onset: { anim: 'wobble' },
      result: { after: { temp: 55 }, states: { puffed: true, hot: true }, scale: 1.8, beat: { fx: 'steam', fxDur: 1, line: 'Fwoomp!', anim: 'pulse' } },
      expect: ['puffed'],
      shows: 'steam',
      note: 'swells up to twice its size',
    },
    watery: {
      heat: 100,
      during: { fx: 'steam', fxDur: 0.6 },
      expect: ['hot'],
      shows: 'steam',
      note: 'heats through and steams (the kernel melts what melts: cheese, ice)',
    },
    flammable: {
      during: { fx: 'smoke', fxDur: 0.6 },
      result: { after: { dose: 2 }, ignite: true, beat: { line: 'Whoosh!' } },
      expect: ['on_fire'],
      shows: 'smoke',
      note: 'smokes, then catches fire inside (the fire is the kernel\'s)',
    },
    inert: { expect: [], shows: 'none', note: 'nothing happens; the microwave just hums' },
  },
  // a toaster's slots, an oven, a fire: the kernel's own rows
  heat: {
    alive: { row: 'inert', onset: { line: 'Yikes! Hot!', face: 'scared', anim: 'hop' }, expect: [], shows: 'move', note: 'never cooked: it climbs straight back out' },
    electronic: { row: 'short', expect: ['broken', 'charred'], shows: 'sparks', note: 'past 120 °C it pops, sparks and chars' },
    metal: { row: 'inert (and the live slot)', expect: [], shows: 'move', note: 'heat does nothing to it: it pops back out (and a live slot zaps whoever pushed it in: shock)' },
    watery: { row: 'toast / melt / warm', expect: ['hot', 'toasted', 'melted'], shows: 'none', note: 'bread toasts then burns, cheese and ice melt; what heat does nothing to pops back out' },
    flammable: { row: 'smoulder / ignite', expect: ['on_fire'], shows: 'smoke', note: 'smoulders, then catches' },
    inert: { row: 'inert', expect: [], shows: 'move', note: 'a slot pops it back out' },
  },
  // a fridge: cools; a freezer (≤ 0 °C) freezes water
  cold: {
    // a living thing shut in the fridge: it shivers, frosted, and comes out cold and cross
    alive: {
      row: 'shiver',
      result: { after: { dose: 3 }, states: { cold: true, shivering: true }, beat: { fx: 'snow', fxDur: 2, line: 'B-b-b-brrr! S-so c-cold!', anim: 'shake', face: 'sad' } },
      remember: 'chilled',
      expect: ['shivering'],
      shows: 'snow',
      note: 'shut in the cold, it shivers under frost; it warms up again once it is out',
    },
    watery: { row: 'chill / freeze', expect: ['cold'], shows: 'none', note: 'chills; below 0 °C a drink freezes solid, and thaws again outside' },
    metal: { row: 'chill', expect: ['cold'], shows: 'none', note: 'chills' },
    electronic: { row: 'chill', expect: ['cold'], shows: 'none', note: 'chills' },
  },
  // water: rain, a spray, a puddle, a bucket thrown
  wet: {
    electronic: { row: 'short', expect: ['broken'], shows: 'sparks', note: 'shorts out: sparks, dead' },
    flammable: { row: 'douse / soggy', expect: ['soggy'], shows: 'none', note: 'a fire goes out; paper goes soggy (and cannot be read until it dries)' },
  },
  // a live slot (an electric thing's slot): metal pushed in shocks whoever put it there
  shock: {
    metal: {
      onset: { fx: 'sparks', fxDur: 1.2, line: 'BZZZZT!' },
      result: { after: { dose: 0 }, states: { charred: true }, char: 0.25, beat: { fx: 'smoke', fxDur: 3 } },
      expect: ['charred'],
      shows: 'sparks',
      note: 'zaps whoever is nearest: they jolt, yelp, and their hair stands on end',
    },
  },
};

/** The treatment for a thing under a process (null: nothing special). */
export function treatment(proc: Process, p: PropsLike | null): Treatment | null {
  return PROCESS_TABLE[proc][contentClass(p)] ?? null;
}

/** A beat as steps on a thing. */
export function beatSteps(id: string, b: Beat | undefined): Step2[] {
  if (!b) return [];
  const par: Step2[] = [];
  if (b.anim) par.push({ op: 'anim', id, name: b.anim, times: 1 });
  if (b.fx) par.push({ op: 'effect', name: b.fx, id, dur: b.fxDur ?? 1 });
  if (b.line) par.push({ op: 'say', id, text: b.line, dur: 1.6 });
  if (b.face || b.state) par.push({ op: 'set', id, ...(b.face ? { expression: b.face } : {}), ...(b.state ? { state: b.state } : {}) });
  return par.length ? [par.length === 1 ? par[0] : { op: 'par', do: par }] : [];
}

/** The steps a live slot's zap plays on its victim (a person, or the player): a jolt, a yelp, hair on end for a few
 *  seconds. */
export function zapSteps(victim: string, person: boolean): Step2[] {
  if (!person) return [{ op: 'par', do: [{ op: 'anim', id: victim, name: 'shake', times: 3 }, { op: 'say', id: victim, text: 'BZZZT! Yeowch!', dur: 1.8 }] }];
  return [
    {
      op: 'par',
      do: [
        { op: 'anim', id: victim, name: 'shake', times: 3 },
        { op: 'effect', name: 'sparks', id: victim, dur: 1 },
        { op: 'set', id: victim, expression: 'surprised', state: { frazzled: true } },
        { op: 'say', id: victim, text: 'BZZZT! Yeowch!', dur: 1.8 },
      ],
    },
    { op: 'wait', dur: 3 },
    { op: 'set', id: victim, expression: 'neutral', state: { frazzled: false } },
  ];
}

/* ----- lasting states and what they stop ----- */

/** What a device does: the verbs a dead one cannot (its own act, a click, included). */
export const DEVICE_VERBS: ReadonlySet<string> = new Set(['phone', 'photograph', 'play_music', 'record', 'cook', 'toast', 'switch', 'toggle', 'press', 'operate', 'turn', 'poke']);
/** What paper is for. */
export const READ_VERBS: ReadonlySet<string> = new Set(['read', 'poke', 'open']);

export interface OutOfOrder {
  state: string;
  /** Which things it stops (by what they are). */
  of: (p: PropsLike | null) => boolean;
  verbs: ReadonlySet<string>;
  /** What the thing does instead (said by it), and what whoever tried says. */
  line: string;
  fx: Effect;
  anim: Anim;
  sigh: string;
}

export const OUT_OF_ORDER: readonly OutOfOrder[] = [
  { state: 'broken', of: electronic, verbs: DEVICE_VERBS, line: "*bonk* ...nothing. It's dead.", fx: 'smoke', anim: 'shake', sigh: 'Aw, it\u2019s broken.' },
  { state: 'charred', of: (p) => p?.mat === 'paper', verbs: READ_VERBS, line: 'It crumbles. Too charred to read.', fx: 'dust', anim: 'shake', sigh: 'Ugh, all burnt.' },
  { state: 'soggy', of: (p) => p?.mat === 'paper', verbs: READ_VERBS, line: "A soggy mess. The ink's run.", fx: 'drip', anim: 'wobble', sigh: 'Eww, soggy.' },
  { state: 'frozen', of: (p) => has(p, 'drinkable') || has(p, 'liquid'), verbs: new Set(['drink', 'pour']), line: "It's frozen solid!", fx: 'snow', anim: 'shake', sigh: 'Brr. Solid ice.' },
];

/** Why a thing cannot do a verb now (it is broken, charred, soggy, frozen), or null. */
export function outOfOrder(e: Pick<Entity, 'state'> | undefined, p: PropsLike | null, verb: string): OutOfOrder | null {
  if (!e) return null;
  for (const o of OUT_OF_ORDER) if (e.state[o.state] === true && o.verbs.has(verb) && o.of(p)) return o;
  return null;
}

/** Whether a thing is out of service for what it is for at all (a dead phone, a soggy page, a frozen drink): its
 *  own pranks (a prank call, a lecture from the page) are off too. */
export function outOfService(e: Pick<Entity, 'state'> | undefined, p: PropsLike | null): OutOfOrder | null {
  if (!e) return null;
  return OUT_OF_ORDER.find((o) => e.state[o.state] === true && o.of(p)) ?? null;
}

/** The thing tries and fails, visibly: it shakes, puffs and says so; whoever tried sighs (a person looks sad). */
export function fizzleSteps(id: string, o: OutOfOrder, by?: string, byPerson = false): Step2[] {
  const out: Step2[] = [
    { op: 'par', do: [{ op: 'anim', id, name: o.anim, times: 2 }, { op: 'effect', name: o.fx, id, dur: 1 }, { op: 'say', id, text: o.line, dur: 2 }] },
  ];
  if (by && by !== id) {
    const sigh: Step2 = { op: 'say', id: by, text: o.sigh, dur: 1.6 };
    out.push(byPerson ? { op: 'par', do: [{ op: 'set', id: by, expression: 'sad' }, { op: 'anim', id: by, name: 'shrug' }, sigh] } : sigh);
  }
  return out;
}

/** What eating it does besides (burnt food makes the eater cough, hot food fans the mouth, frozen food chills). */
export interface EatAfter {
  when: (e: Pick<Entity, 'state'>) => boolean;
  line: string;
  fx?: Effect;
  anim: Anim;
}
export const EAT_AFTER: readonly EatAfter[] = [
  { when: (e) => e.state.burnt === true || e.state.charred === true, line: '*cough cough* Ugh, burnt!', fx: 'smoke', anim: 'gasp' },
  { when: (e) => e.state.hot === true, line: 'Hot! Hot! Hot!', fx: 'steam', anim: 'gasp' },
  { when: (e) => e.state.frozen === true || e.state.cold === true, line: 'Brain freeze!', anim: 'shake_head' },
];
export function eatAfter(e: Pick<Entity, 'state'> | undefined): EatAfter | null {
  return e ? (EAT_AFTER.find((x) => x.when(e)) ?? null) : null;
}
export function eatAfterSteps(eater: string, a: EatAfter): Step2[] {
  const par: Step2[] = [{ op: 'anim', id: eater, name: a.anim, times: 1 }, { op: 'say', id: eater, text: a.line, dur: 1.8 }];
  if (a.fx) par.push({ op: 'effect', name: a.fx, id: eater, dur: 1.2 });
  return [{ op: 'par', do: par }];
}
