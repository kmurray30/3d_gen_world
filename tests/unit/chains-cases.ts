/**
 * The chain sentences (tests/unit/chains.test.ts; scripts/chains-live.ts runs them through the real model). Chains of actions (design "As built (chains, preconditions and agendas)"): typed sentences, each with the
 * program a model would write for it in goal style (the calls and the timing glue, never the walk-overs or the
 * pick-ups), run on the engine. The planner fills in what each verb needs first (picking up, freeing a hand,
 * opening, getting up or off), says why when it cannot, and the agenda runs goals at their triggers.
 */
import type { ExpectStatic } from 'vitest';
import { STEP_S, type Engine, type EngineEvent } from '../../src/shared/engine/index';
import { labEngine } from '../../src/shared/engine/lab';
import { handsOf } from '../../src/shared/engine/hands';
import { CommandLog } from '../../src/shared/engine/log';
import { LIBRARY } from '../../src/shared/program/library';
import type { Entity } from '../../src/shared/types';
import { labThing as thing } from '../../src/shared/engine/lab';

export type Steps = unknown[];

export interface Log {
  says: Array<{ t: number; id?: string; text: string }>;
  fails: Array<{ t: number; actor: string; verb: string; reason: string }>;
  warns: string[];
  done: Map<string, number>;
  anims: Array<{ t: number; id: string; name: string }>;
}

export interface Case {
  text: string;
  things: Entity[];
  /** Commands before the sentence (holding, sitting, riding), each run to its end. */
  setup?: Steps[];
  /** Before the sentence: the clock, a thing's state. */
  prep?: (e: Engine) => void;
  steps: Steps;
  /** Later commands: [seconds after the sentence, steps]. */
  later?: Array<[number, Steps | ((e: Engine) => void)]>;
  /** Seconds to run (else till nothing is busy, at most 40). */
  run?: number;
  /** What must be true after (given the test runner's expect). */
  check: (e: Engine, log: Log, expect: ExpectStatic) => void;
  /** Warning codes this sentence may raise (a failure it is about). */
  allow?: string[];
}

const call = (verb: string, roles: Record<string, string>) => ({ op: 'call', verb, roles });
const holder = (e: Engine, item: string) => e.world.get(item)?.parent;
const inHand = (e: Engine, who: string, item: string) => {
  const h = handsOf(e, who);
  return h.r === item || h.l === item || h.both === item;
};
const said = (log: Log, re: RegExp, id?: string) => log.says.some((s) => re.test(s.text) && (id === undefined || s.id === id));
const hold = (item: string, who: string, side: 'r' | 'l' = 'r') => [{ op: 'attach', id: item, to: who, where: `${who}@hand:${side}` }];

/** A case's world with its setup commands run and its prep done (recording its inputs, with `record`). */
export function prepare(c: Case, record = false): Engine {
  const e = labEngine(c.things, { programs: LIBRARY });
  if (record) e.startLog(new CommandLog());
  for (const st of c.setup ?? []) {
    command(e, st.map((step) => ({ step })), 'setup');
    for (let i = 0; e.busy && i < 600; i++) e.step();
  }
  c.prep?.(e);
  return e;
}

/** A typed command: its steps (with what the server resolved for each, if anything) streamed into one script. */
function command(e: Engine, steps: Array<{ step: unknown; res?: unknown }>, text: string): string {
  const s = e.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const x of steps) e.append(s, x.step as never, x.res as never);
  e.seal(s);
  return s.id;
}

/** Run the sentence's steps (the case's own, or a model's) and its later commands on a prepared engine. */
export function perform(e: Engine, c: Case, steps: Array<{ step: unknown; res?: unknown }>): Log {
  const log: Log = { says: [], fails: [], warns: [], done: new Map(), anims: [] };
  let t = 0;
  e.on((ev: EngineEvent) => {
    if (ev.type === 'say') log.says.push({ t, id: ev.id, text: ev.text });
    else if (ev.type === 'planFail') log.fails.push({ t, actor: ev.actor, verb: ev.verb, reason: ev.reason });
    else if (ev.type === 'warn') log.warns.push(`${ev.code}: ${ev.msg}`);
    else if (ev.type === 'scriptDone') log.done.set(ev.id, t);
    else if (ev.type === 'anim') log.anims.push({ t, id: ev.id, name: ev.name });
  });
  command(e, steps, c.text);
  const later = [...(c.later ?? [])];
  const end = c.run ?? 40;
  for (; t < end; t += STEP_S) {
    while (later.length && later[0][0] <= t) {
      const [, x] = later.shift()!;
      if (typeof x === 'function') x(e);
      else command(e, x.map((step) => ({ step })), 'later');
    }
    if (c.run === undefined && !later.length && !e.busy) break;
    e.step();
  }
  return log;
}

/** A case played with its own program. */
export function play(c: Case, record = false): { e: Engine; log: Log } {
  const e = prepare(c, record);
  return { e, log: perform(e, c, c.steps.map((step) => ({ step }))) };
}

const W = (id = 'woman_1', at: [number, number, number] = [0, 0, 0]) => thing(id, 'woman', at);
const M = (id = 'man_1', at: [number, number, number] = [2, 0, 1]) => thing(id, 'man', at);

export const CASES: Case[] = [
  // --- the owner's example, and implied pick-ups
  {
    text: 'the woman grabs the sword, cuts off the man\'s arm, then swings it around her head',
    things: [W(), M(), thing('sword_1', 'sword', [-1, 0, 1])],
    steps: [
      call('pick_up', { self: 'woman_1', item: 'sword_1' }),
      call('strike', { self: 'woman_1', target: 'man_1', tool: 'sword_1' }),
      { op: 'detach', id: 'man_1', part: 'man_1%upper_arm:r', ref: 'arm' },
      call('whirl', { self: 'woman_1', item: 'arm' }),
    ],
    check: (e, _log, expect) => {
      const arm = e.world.list().find((x) => x.id.startsWith('man_1#') || x.id === 'arm');
      expect(arm, 'the arm came off').toBeTruthy();
      expect(inHand(e, 'woman_1', arm!.id), 'she holds the arm').toBe(true);
      expect(inHand(e, 'woman_1', 'sword_1'), 'and the sword, in the other hand').toBe(true);
    },
  },
  {
    text: 'the woman cuts off the man\'s arm with the sword',
    things: [W(), M(), thing('sword_1', 'sword', [-1, 0, 1])],
    steps: [call('strike', { self: 'woman_1', target: 'man_1', tool: 'sword_1' }), { op: 'detach', id: 'man_1', part: 'man_1%upper_arm:r', ref: 'arm' }],
    check: (e, _log, expect) => {
      expect(inHand(e, 'woman_1', 'sword_1')).toBe(true);
      expect(e.world.list().some((x) => x.id.startsWith('man_1#') || x.id === 'arm')).toBe(true);
    },
  },
  {
    text: 'the woman swings the sword around her head',
    things: [W(), thing('sword_1', 'sword', [1.5, 0, 1])],
    steps: [call('whirl', { self: 'woman_1', item: 'sword_1' })],
    check: (e, log, expect) => {
      expect(inHand(e, 'woman_1', 'sword_1')).toBe(true);
      expect(log.fails).toEqual([]);
    },
  },
  {
    text: 'the man throws the ball at the woman',
    things: [W(), M(), thing('ball_1', 'ball', [3, 0, 2])],
    steps: [call('throw', { self: 'man_1', item: 'ball_1', target: 'woman_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      expect(holder(e, 'ball_1')).not.toBe('man_1');
      expect(log.done.size).toBeGreaterThan(0);
    },
  },
  {
    text: 'the girl gives the apple to the boy',
    things: [thing('girl_1', 'girl', [0, 0, 0]), thing('boy_1', 'boy', [2, 0, 0]), thing('apple_1', 'apple', [-1, 0, 1])],
    steps: [call('give', { self: 'girl_1', item: 'apple_1', target: 'boy_1' })],
    check: (e, _log, expect) => expect(holder(e, 'apple_1')).toBe('boy_1'),
  },
  {
    text: 'the man carries the book to the table',
    things: [M('man_1', [0, 0, 0]), thing('book_1', 'book', [1, 0, 1]), thing('table_1', 'table', [4, 0, 0])],
    steps: [call('carry', { self: 'man_1', item: 'book_1', target: 'table_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      const b = e.world.get('book_1')!;
      expect(Math.hypot(b.pos[0] - 4, b.pos[2])).toBeLessThan(1.6);
    },
  },
  {
    text: 'the woman picks up the apple and eats it',
    things: [W(), thing('apple_1', 'apple', [1, 0, 1])],
    steps: [call('pick_up', { self: 'woman_1', item: 'apple_1' }), call('eat', { self: 'woman_1', item: 'apple_1' })],
    check: (_e, log, expect) => expect(log.fails).toEqual([]),
  },
  {
    text: 'the boy drinks from the cup',
    things: [thing('boy_1', 'boy', [0, 0, 0]), thing('cup_1', 'cup', [1, 0, 1])],
    steps: [call('drink', { self: 'boy_1', item: 'cup_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      expect(inHand(e, 'boy_1', 'cup_1') || holder(e, 'cup_1') === undefined).toBe(true);
    },
  },
  {
    text: 'the dog fetches the ball to the man',
    things: [thing('dog_1', 'dog', [0, 0, 0]), M('man_1', [3, 0, 0]), thing('ball_1', 'ball', [-2, 0, 2])],
    steps: [call('fetch', { self: 'dog_1', item: 'ball_1', target: 'man_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      const b = e.world.get('ball_1')!;
      expect(Math.hypot(b.pos[0] - 3, b.pos[2])).toBeLessThan(2);
    },
  },
  {
    text: 'the man twirls the lasso',
    things: [M('man_1', [0, 0, 0]), thing('lasso_1', 'lasso', [1, 0, 1])],
    steps: [call('whirl', { self: 'man_1', item: 'lasso_1' })],
    check: (e, _log, expect) => expect(inHand(e, 'man_1', 'lasso_1')).toBe(true),
  },
  {
    text: 'the woman whacks the man with the stick',
    things: [W(), M(), thing('stick_1', 'stick', [-1, 0, 1])],
    steps: [call('strike', { self: 'woman_1', target: 'man_1', tool: 'stick_1' })],
    check: (e, _log, expect) => expect(inHand(e, 'woman_1', 'stick_1')).toBe(true),
  },
  {
    text: 'the girl throws the apple at the dog, then the dog brings it back to her',
    things: [thing('girl_1', 'girl', [0, 0, 0]), thing('dog_1', 'dog', [4, 0, 0]), thing('apple_1', 'apple', [1, 0, 1])],
    steps: [call('throw', { self: 'girl_1', item: 'apple_1', target: 'dog_1' }), call('fetch', { self: 'dog_1', item: 'apple_1', target: 'girl_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      const a = e.world.get('apple_1')!;
      const g = e.world.get('girl_1')!;
      expect(Math.hypot(a.pos[0] - g.pos[0], a.pos[2] - g.pos[2])).toBeLessThan(2);
    },
  },
  // --- full hands
  {
    text: 'the woman, holding a sword and an axe, picks up the apple',
    things: [W(), thing('sword_1', 'sword', [3, 0, 3]), thing('axe_1', 'axe', [3, 0, -3]), thing('apple_1', 'apple', [1, 0, 1])],
    setup: [hold('sword_1', 'woman_1', 'r'), hold('axe_1', 'woman_1', 'l')],
    steps: [call('pick_up', { self: 'woman_1', item: 'apple_1' })],
    check: (e, _log, expect) => {
      expect(inHand(e, 'woman_1', 'apple_1')).toBe(true);
      expect(holder(e, 'sword_1'), 'the sword is put down').not.toBe('woman_1');
      expect(inHand(e, 'woman_1', 'axe_1')).toBe(true);
    },
  },
  {
    text: 'the man, holding a cup, picks up the book',
    things: [M('man_1', [0, 0, 0]), thing('cup_1', 'cup', [3, 0, 3]), thing('book_1', 'book', [1, 0, 1])],
    setup: [hold('cup_1', 'man_1')],
    steps: [call('pick_up', { self: 'man_1', item: 'book_1' })],
    check: (e, _log, expect) => {
      expect(inHand(e, 'man_1', 'book_1')).toBe(true);
      expect(handsOf(e, 'man_1').l, 'the cup went to the other hand').toBe('cup_1');
    },
  },
  {
    text: 'the woman holding an apple whirls the sword',
    things: [W(), thing('apple_1', 'apple', [3, 0, 3]), thing('sword_1', 'sword', [1, 0, 1])],
    setup: [hold('apple_1', 'woman_1')],
    steps: [call('whirl', { self: 'woman_1', item: 'sword_1' })],
    check: (e, _log, expect) => {
      expect(handsOf(e, 'woman_1').r).toBe('sword_1');
      expect(handsOf(e, 'woman_1').l).toBe('apple_1');
    },
  },
  {
    text: 'the man holding an apple picks up the box',
    things: [M('man_1', [0, 0, 0]), thing('apple_1', 'apple', [3, 0, 3]), thing('box_1', 'box', [1.2, 0, 1])],
    setup: [hold('apple_1', 'man_1')],
    steps: [call('pick_up', { self: 'man_1', item: 'box_1' })],
    check: (e, _log, expect) => expect(holder(e, 'box_1')).toBe('man_1'),
  },
  {
    text: 'the man carrying the box picks up the apple',
    things: [M('man_1', [0, 0, 0]), thing('box_1', 'box', [1.2, 0, 1]), thing('apple_1', 'apple', [-1, 0, 1])],
    setup: [[call('pick_up', { self: 'man_1', item: 'box_1' })]],
    steps: [call('pick_up', { self: 'man_1', item: 'apple_1' })],
    check: (e, _log, expect) => {
      expect(inHand(e, 'man_1', 'apple_1')).toBe(true);
      expect(holder(e, 'box_1')).not.toBe('man_1');
    },
  },
  {
    text: 'the girl holding a cup throws the ball at the boy',
    things: [thing('girl_1', 'girl', [0, 0, 0]), thing('boy_1', 'boy', [4, 0, 0]), thing('cup_1', 'cup', [3, 0, 3]), thing('ball_1', 'ball', [1, 0, 1])],
    setup: [hold('cup_1', 'girl_1')],
    steps: [call('throw', { self: 'girl_1', item: 'ball_1', target: 'boy_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      expect(inHand(e, 'girl_1', 'cup_1')).toBe(true);
    },
  },
  // --- containers
  {
    text: 'the woman takes the bottle from the fridge and drinks from it',
    things: [W(), thing('fridge_1', 'refrigerator', [2, 0, 0]), thing('bottle_1', 'bottle', [9, 0, 9])],
    setup: [[{ op: 'attach', id: 'bottle_1', to: 'fridge_1', where: 'fridge_1@inside' }]],
    steps: [call('drink', { self: 'woman_1', item: 'bottle_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      expect(holder(e, 'bottle_1')).not.toBe('fridge_1');
    },
  },
  {
    text: 'the boy gets the apple out of the crate',
    things: [thing('boy_1', 'boy', [0, 0, 0]), thing('crate_1', 'crate', [1.5, 0, 0]), thing('apple_1', 'apple', [9, 0, 9])],
    setup: [[{ op: 'attach', id: 'apple_1', to: 'crate_1', where: 'crate_1@inside' }]],
    steps: [call('pick_up', { self: 'boy_1', item: 'apple_1' })],
    check: (e, _log, expect) => expect(inHand(e, 'boy_1', 'apple_1')).toBe(true),
  },
  {
    text: 'the man takes the apple out of the cooler',
    things: [M('man_1', [0, 0, 0]), thing('cooler_1', 'cooler', [1.5, 0, 0]), thing('apple_1', 'apple', [9, 0, 9])],
    setup: [[{ op: 'attach', id: 'apple_1', to: 'cooler_1', where: 'cooler_1@inside' }]],
    steps: [call('pick_up', { self: 'man_1', item: 'apple_1' })],
    check: (e, _log, expect) => expect(inHand(e, 'man_1', 'apple_1')).toBe(true),
  },
  {
    text: 'the man puts the bread in the toaster and toasts it',
    things: [M('man_1', [0, 0, 0]), thing('toaster_1', 'toaster', [1, 0, 0]), thing('bread_1', 'bread', [1.5, 0, 1])],
    steps: [call('insert', { self: 'toaster_1', item: 'bread_1' }), call('toast', { self: 'toaster_1' })],
    check: (e, log, expect) => {
      expect(log.fails).toEqual([]);
      expect(e.world.list().some((x) => x.parent === 'toaster_1' && x.id.startsWith('bread_1'))).toBe(true);
    },
  },
  {
    text: 'the woman eats the apple that is in the microwave',
    things: [W(), thing('microwave_1', 'microwave', [1.5, 0, 0]), thing('apple_1', 'apple', [9, 0, 9])],
    setup: [[{ op: 'attach', id: 'apple_1', to: 'microwave_1', where: 'microwave_1@inside' }]],
    steps: [call('eat', { self: 'woman_1', item: 'apple_1' })],
    check: (e, _log, expect) => expect(holder(e, 'apple_1')).not.toBe('microwave_1'),
  },
  // --- getting up and off
  {
    text: 'the man on the horse picks up the apple',
    things: [M('man_1', [0, 0, 0]), thing('horse_1', 'horse', [2, 0, 0]), thing('apple_1', 'apple', [-1.5, 0, 1])],
    setup: [[call('mount', { self: 'man_1', target: 'horse_1' })]],
    steps: [call('pick_up', { self: 'man_1', item: 'apple_1' })],
    check: (e, _log, expect) => {
      expect(holder(e, 'man_1')).not.toBe('horse_1');
      expect(inHand(e, 'man_1', 'apple_1')).toBe(true);
    },
  },
  {
    text: 'the woman sitting on the chair dances',
    things: [W(), thing('chair_1', 'chair', [1.5, 0, 0])],
    setup: [[call('sit', { self: 'woman_1', target: 'chair_1' })]],
    steps: [call('dance', { self: 'woman_1' })],
    check: (e, log, expect) => {
      expect(holder(e, 'woman_1')).toBeUndefined();
      expect(log.fails).toEqual([]);
    },
  },
  {
    text: 'the man on the horse sits on the bench',
    things: [M('man_1', [0, 0, 0]), thing('horse_1', 'horse', [2, 0, 0]), thing('bench_1', 'bench', [-2, 0, 2])],
    setup: [[call('mount', { self: 'man_1', target: 'horse_1' })]],
    steps: [call('sit', { self: 'man_1', target: 'bench_1' })],
    check: (e, _log, expect) => expect(holder(e, 'man_1')).toBe('bench_1'),
  },
  {
    text: 'the woman on the chair walks to the tree',
    things: [W(), thing('chair_1', 'chair', [1.5, 0, 0]), thing('tree_1', 'tree', [-4, 0, 0])],
    setup: [[call('sit', { self: 'woman_1', target: 'chair_1' })]],
    steps: [call('walk', { self: 'woman_1', target: 'tree_1' })],
    check: (e, _log, expect) => {
      const w = e.world.get('woman_1')!;
      expect(w.parent).toBeUndefined();
      expect(Math.hypot(w.pos[0] + 4, w.pos[2])).toBeLessThan(2.5);
    },
  },
  {
    text: 'the man sitting on the chair throws the ball at the dog',
    things: [M('man_1', [0, 0, 0]), thing('chair_1', 'chair', [1.5, 0, 0]), thing('ball_1', 'ball', [-1, 0, 1]), thing('dog_1', 'dog', [-4, 0, 0])],
    setup: [[call('sit', { self: 'man_1', target: 'chair_1' })]],
    steps: [call('throw', { self: 'man_1', item: 'ball_1', target: 'dog_1' })],
    check: (_e, log, expect) => expect(log.fails).toEqual([]),
  },
  // --- failing, and saying why
  {
    text: 'the girl swings the anvil around her head',
    things: [thing('girl_1', 'girl', [0, 0, 0]), thing('anvil_1', 'anvil', [1, 0, 1])],
    steps: [call('whirl', { self: 'girl_1', item: 'anvil_1' })],
    allow: ['PLAN_FAILED'],
    check: (e, log, expect) => {
      expect(said(log, /too heavy/i, 'girl_1')).toBe(true);
      expect(holder(e, 'anvil_1')).not.toBe('girl_1');
    },
  },
  {
    text: 'the man eats the cheese (there is none)',
    things: [M('man_1', [0, 0, 0])],
    steps: [call('eat', { self: 'man_1', item: 'cheese_1' })],
    allow: ['PLAN_FAILED', 'BIND_FAILED', 'STEP_SKIPPED'],
    check: (_e, log, expect) => expect(said(log, /where's the cheese/i, 'man_1')).toBe(true),
  },
  {
    text: 'the man whirls the car',
    things: [M('man_1', [0, 0, 0]), thing('car_1', 'car', [3, 0, 2])],
    steps: [call('whirl', { self: 'man_1', item: 'car_1' })],
    allow: ['PLAN_FAILED'],
    check: (e, log, expect) => {
      expect(said(log, /too heavy/i, 'man_1')).toBe(true);
      expect(holder(e, 'car_1')).toBeUndefined();
    },
  },
  {
    text: 'the boy carries the piano to the tree',
    things: [thing('boy_1', 'boy', [0, 0, 0]), thing('piano_1', 'piano', [2, 0, 1]), thing('tree_1', 'tree', [-4, 0, 0])],
    steps: [call('carry', { self: 'boy_1', item: 'piano_1', target: 'tree_1' })],
    allow: ['PLAN_FAILED'],
    check: (e, log, expect) => {
      expect(said(log, /heavy|can't/i, 'boy_1')).toBe(true);
      expect(holder(e, 'piano_1')).toBeUndefined();
    },
  },
  {
    text: 'the girl whirls the anvil, then waves (the wave still happens)',
    things: [thing('girl_1', 'girl', [0, 0, 0]), thing('anvil_1', 'anvil', [1, 0, 1])],
    steps: [call('whirl', { self: 'girl_1', item: 'anvil_1' }), call('wave', { self: 'girl_1' })],
    allow: ['PLAN_FAILED'],
    check: (_e, log, expect) => {
      expect(said(log, /too heavy/i, 'girl_1')).toBe(true);
      expect(log.fails.length).toBe(1);
      expect(log.done.size).toBeGreaterThan(0);
    },
  },
  {
    text: 'the girl throws the anvil at the man and he falls over (he does not: it never flew)',
    things: [thing('girl_1', 'girl', [0, 0, 0]), M('man_1', [4, 0, 0]), thing('anvil_1', 'anvil', [1, 0, 1])],
    steps: [call('throw', { self: 'girl_1', item: 'anvil_1', target: 'man_1' }), { op: 'anim', id: 'man_1', name: 'fall_over' }],
    allow: ['PLAN_FAILED'],
    check: (_e, log, expect) => {
      expect(log.fails.length).toBeGreaterThan(0);
      expect(log.anims.some((a) => a.id === 'man_1' && a.name === 'fall_over')).toBe(false);
    },
  },
  {
    text: 'the girl throws the anvil at the man, and the woman claps anyway',
    things: [thing('girl_1', 'girl', [0, 0, 0]), M('man_1', [4, 0, 0]), W('woman_1', [-3, 0, 0]), thing('anvil_1', 'anvil', [1, 0, 1])],
    steps: [call('throw', { self: 'girl_1', item: 'anvil_1', target: 'man_1' }), { op: 'say', id: 'woman_1', text: 'Bravo!' }],
    allow: ['PLAN_FAILED'],
    check: (_e, log, expect) => expect(said(log, /bravo/i, 'woman_1')).toBe(true),
  },
  // --- several actors at once
  {
    text: 'the man and the woman each pick up an apple',
    things: [W(), M('man_1', [3, 0, 0]), thing('apple_1', 'apple', [-1, 0, 1]), thing('apple_2', 'apple', [4, 0, 1])],
    steps: [{ op: 'par', do: [call('pick_up', { self: 'woman_1', item: 'apple_1' }), call('pick_up', { self: 'man_1', item: 'apple_2' })] }],
    check: (e, _log, expect) => {
      expect(inHand(e, 'woman_1', 'apple_1')).toBe(true);
      expect(inHand(e, 'man_1', 'apple_2')).toBe(true);
    },
  },
  {
    text: 'the boy waves the flag while the girl twirls the lasso',
    things: [thing('boy_1', 'boy', [0, 0, 0]), thing('girl_1', 'girl', [3, 0, 0]), thing('flag_1', 'flag', [-1, 0, 1]), thing('lasso_1', 'lasso', [4, 0, 1])],
    steps: [{ op: 'par', do: [call('whirl', { self: 'boy_1', item: 'flag_1' }), call('whirl', { self: 'girl_1', item: 'lasso_1' })] }],
    check: (e, _log, expect) => {
      expect(inHand(e, 'boy_1', 'flag_1')).toBe(true);
      expect(inHand(e, 'girl_1', 'lasso_1')).toBe(true);
    },
  },
  {
    text: 'the dog fetches the ball while the man claps',
    things: [thing('dog_1', 'dog', [0, 0, 0]), M('man_1', [3, 0, 0]), thing('ball_1', 'ball', [-2, 0, 2])],
    steps: [{ op: 'par', do: [call('fetch', { self: 'dog_1', item: 'ball_1', target: 'man_1' }), call('clap', { self: 'man_1' })] }],
    check: (_e, log, expect) => expect(log.fails).toEqual([]),
  },
  {
    text: 'both grab the same apple: one gets it',
    things: [W(), M('man_1', [2, 0, 0]), thing('apple_1', 'apple', [1, 0, 1])],
    steps: [{ op: 'par', do: [call('pick_up', { self: 'woman_1', item: 'apple_1' }), call('pick_up', { self: 'man_1', item: 'apple_1' })] }],
    allow: ['PLAN_FAILED', 'NO_SLOT'],
    check: (e, _log, expect) => expect(['woman_1', 'man_1']).toContain(holder(e, 'apple_1')),
  },
  // --- timing: after, then, stop and, at, every, until, when
  {
    text: 'the woman whirls the sword; after she is done, the man claps',
    things: [W(), M('man_1', [3, 0, 0]), thing('sword_1', 'sword', [1, 0, 1])],
    steps: [call('whirl', { self: 'woman_1', item: 'sword_1' })],
    later: [[0.5, [{ op: 'goal', id: 'man_1', after: 'woman_1', do: [{ op: 'say', id: 'man_1', text: 'Bravo!' }] }]]],
    run: 30,
    check: (_e, log, expect) => {
      const bravo = log.says.find((s) => s.text === 'Bravo!');
      const whirled = log.done.get('cmd_1');
      expect(bravo).toBeTruthy();
      expect(whirled).toBeDefined();
      expect(bravo!.t).toBeGreaterThanOrEqual(whirled! - 0.1);
    },
  },
  {
    text: 'the woman whirls the sword, then (a later command) she waves: queued',
    things: [W(), thing('sword_1', 'sword', [1, 0, 1])],
    steps: [call('whirl', { self: 'woman_1', item: 'sword_1' })],
    later: [[0.5, [{ op: 'goal', id: 'woman_1', after: 'woman_1', do: [{ op: 'say', id: 'woman_1', text: 'Done!' }] }]]],
    run: 30,
    check: (e, log, expect) => {
      const done = log.says.find((s) => s.text === 'Done!');
      expect(done).toBeTruthy();
      expect(done!.t).toBeGreaterThanOrEqual((log.done.get('cmd_1') ?? 99) - 0.1);
      expect(e.world.agenda.every((g) => g.state === 'done')).toBe(true);
    },
  },
  {
    text: 'the woman walks to the tree; stop and wave: interrupted',
    things: [W(), thing('tree_1', 'tree', [-12, 0, 0])],
    steps: [call('walk', { self: 'woman_1', target: 'tree_1' })],
    later: [[1, [{ op: 'say', id: 'woman_1', text: 'Hi!' }, { op: 'anim', id: 'woman_1', name: 'wave' }]]],
    run: 6,
    check: (e, log, expect) => {
      expect(said(log, /^Hi!$/, 'woman_1')).toBe(true);
      const w = e.world.get('woman_1')!;
      expect(Math.abs(w.pos[0] + 12)).toBeGreaterThan(3);
    },
  },
  {
    text: 'at noon the man waves (it is ten to twelve)',
    things: [M('man_1', [0, 0, 0])],
    prep: (e) => (e.world.clock = 710),
    steps: [{ op: 'goal', id: 'man_1', at: 'noon', do: [{ op: 'say', id: 'man_1', text: 'Noon!' }] }],
    run: 14,
    check: (_e, log, expect) => {
      const s = log.says.find((x) => x.text === 'Noon!');
      expect(s).toBeTruthy();
      expect(s!.t).toBeGreaterThan(9);
    },
  },
  {
    text: 'at 12:05 the woman sits on the chair',
    things: [W(), thing('chair_1', 'chair', [1.5, 0, 0])],
    prep: (e) => (e.world.clock = 720),
    steps: [{ op: 'goal', id: 'woman_1', at: '12:05', do: [call('sit', { self: 'woman_1', target: 'chair_1' })] }],
    run: 14,
    check: (e, _log, expect) => expect(holder(e, 'woman_1')).toBe('chair_1'),
  },
  {
    text: 'every morning the woman waves (the sky goes to night, then dawn)',
    things: [W()],
    prep: (e) => (e.world.clock = 475),
    steps: [{ op: 'goal', id: 'woman_1', at: 'morning', every: 'day', do: [{ op: 'say', id: 'woman_1', text: 'Morning!' }] }],
    later: [
      [10, (e) => e.setSky('night')],
      [11, (e) => e.setSky('dawn')],
    ],
    run: 140,
    check: (e, log, expect) => {
      expect(log.says.filter((x) => x.text === 'Morning!').length).toBe(2);
      expect(e.world.agenda[0].state).toBe('wait');
    },
  },
  {
    text: 'every 5 seconds the dog barks',
    things: [thing('dog_1', 'dog', [0, 0, 0])],
    steps: [{ op: 'goal', id: 'dog_1', every: 5, do: [{ op: 'say', id: 'dog_1', text: 'Woof!' }] }],
    run: 12,
    check: (_e, log, expect) => expect(log.says.filter((x) => x.text === 'Woof!').length).toBe(3),
  },
  {
    text: 'the woman waves three times, two seconds apart',
    things: [W()],
    steps: [{ op: 'goal', id: 'woman_1', every: 2, times: 3, do: [{ op: 'say', id: 'woman_1', text: 'Hey!' }] }],
    run: 12,
    check: (e, log, expect) => {
      expect(log.says.filter((x) => x.text === 'Hey!').length).toBe(3);
      expect(e.world.agenda[0].state).toBe('done');
    },
  },
  {
    text: 'until the music stops, the woman dances',
    things: [W(), thing('phone_1', 'phone', [2, 0, 0])],
    prep: (e) => (e.world.get('phone_1')!.state.music = true),
    steps: [{ op: 'goal', id: 'woman_1', until: { not: { state: 'phone_1', key: 'music' } }, do: [call('dance', { self: 'woman_1' })] }],
    later: [[8, (e) => (e.world.get('phone_1')!.state.music = false)]],
    run: 10,
    check: (e, _log, expect) => {
      expect(e.world.agenda[0].state).toBe('done');
      expect(e.world.agenda[0].runs + (e.world.agenda[0].script ? 1 : 0)).toBeGreaterThanOrEqual(0);
      expect(e.actorIdle('woman_1')).toBe(true);
    },
  },
  {
    text: 'when the dog comes near the man, he pets it',
    things: [M('man_1', [0, 0, 0]), thing('dog_1', 'dog', [8, 0, 0])],
    steps: [{ op: 'goal', id: 'man_1', when: { near: ['dog_1', 'man_1'], within: { v: 2, u: 'm' } }, do: [{ op: 'say', id: 'man_1', text: 'Good dog!' }] }],
    later: [[3, [{ op: 'move', id: 'dog_1', to: { rel: 'near', of: 'man_1', dist: 'close' } }]]],
    run: 12,
    check: (_e, log, expect) => {
      const s = log.says.find((x) => x.text === 'Good dog!');
      expect(s).toBeTruthy();
      expect(s!.t).toBeGreaterThan(3);
    },
  },
  {
    text: 'after the woman\'s whirling goal, the man claps (follows a named goal)',
    things: [W(), M('man_1', [3, 0, 0]), thing('sword_1', 'sword', [1, 0, 1])],
    steps: [
      { op: 'goal', id: 'woman_1', name: 'show', do: [call('whirl', { self: 'woman_1', item: 'sword_1' })] },
      { op: 'goal', id: 'man_1', follows: 'show', do: [{ op: 'say', id: 'man_1', text: 'Bravo!' }] },
    ],
    run: 30,
    check: (e, log, expect) => {
      const b = log.says.find((x) => x.text === 'Bravo!');
      expect(b).toBeTruthy();
      expect(inHand(e, 'woman_1', 'sword_1')).toBe(true);
      expect(b!.t).toBeGreaterThanOrEqual((log.done.get('goal_g1_1') ?? 99) - 0.1);
    },
  },
  {
    text: 'stop barking (the goal is dropped)',
    things: [thing('dog_1', 'dog', [0, 0, 0])],
    steps: [{ op: 'goal', id: 'dog_1', every: 2, do: [{ op: 'say', id: 'dog_1', text: 'Woof!' }] }],
    later: [[5, [{ op: 'goal', id: 'dog_1', stop: true }]]],
    run: 12,
    check: (e, log, expect) => {
      expect(log.says.filter((x) => x.text === 'Woof!').length).toBe(3);
      expect(e.world.agenda[0].state).toBe('done');
    },
  },
  {
    text: 'a command takes the dancer mid-goal; the goal picks up after',
    things: [W(), thing('phone_1', 'phone', [2, 0, 0])],
    prep: (e) => (e.world.get('phone_1')!.state.music = true),
    steps: [{ op: 'goal', id: 'woman_1', until: { not: { state: 'phone_1', key: 'music' } }, do: [call('dance', { self: 'woman_1' })] }],
    later: [[2, [call('wave', { self: 'woman_1' })]]],
    run: 14,
    check: (e, _log, expect) => {
      const g = e.world.agenda[0];
      expect(g.state).toBe('run');
      expect(g.resume).toBeUndefined();
    },
  },
  {
    text: 'at sunset the woman sits on the bench (the sky is set to sunset)',
    things: [W(), thing('bench_1', 'bench', [2, 0, 0])],
    steps: [{ op: 'goal', id: 'woman_1', at: 'sunset', do: [call('sit', { self: 'woman_1', target: 'bench_1' })] }],
    later: [[1, [{ op: 'sky', time: 'sunset' }]]],
    run: 12,
    check: (e, _log, expect) => expect(holder(e, 'woman_1')).toBe('bench_1'),
  },
  {
    text: 'the man spawns a ball and, every 3 seconds, kicks it (a goal names a thing its command made)',
    things: [M('man_1', [0, 0, 0])],
    steps: [
      { op: 'spawn', ref: 'ball', word: 'ball', at: { rel: 'front', of: 'man_1', dist: 'close' } },
      { op: 'goal', id: 'man_1', every: 3, times: 2, do: [{ op: 'say', id: 'man_1', text: 'Kick!' }, { op: 'move', id: 'ball', by: [{ v: 0, u: 'm' }, { v: 0, u: 'm' }, { v: 1, u: 'm' }] }] },
    ],
    run: 8,
    check: (_e, log, expect) => {
      expect(log.says.filter((x) => x.text === 'Kick!').length).toBe(2);
      expect(log.warns.filter((w) => !w.startsWith('PLAN_FAILED'))).toEqual([]);
    },
  },
  // --- the player
  {
    text: 'I whirl the sword (it is in reach: no walk over)',
    things: [thing('sword_1', 'sword', [0.5, 0, 7.5])],
    steps: [call('whirl', { self: 'player', item: 'sword_1' })],
    check: (e, _log, expect) => {
      // the player's body hands what it holds back to the player when the command ends
      expect(e.world.player.held).toBe('sword_1');
      expect(e.world.player.pos).toEqual([0, 1.6, 9]);
    },
  },
  {
    text: 'I throw the ball at the dog',
    things: [thing('ball_1', 'ball', [0.5, 0, 7.5]), thing('dog_1', 'dog', [0, 0, 3])],
    steps: [call('throw', { self: 'player', item: 'ball_1', target: 'dog_1' })],
    check: (_e, log, expect) => expect(log.fails).toEqual([]),
  },
];
