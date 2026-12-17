/**
 * Dead is dead (design "As built (dead is dead)", engine/death.ts): a living thing that loses its head, or is cut
 * in half, is dead for good. The body falls and stays down, does nothing of its own (no mind, no idle life, no
 * goals), a command that has it act fails with a bystander's line, its head stays off (a thing of its own), and all
 * of it lasts through time, a save and load, an undo of a later command and a replay. Knocked out stays temporary.
 */
import { describe, expect, it } from 'vitest';
import { Engine, STEP_S, type EngineEvent } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { labEngine } from '../../src/shared/engine/lab';
import { KNOCKED_TILT } from '../../src/shared/engine/tasks';
import { planActions } from '../../src/shared/engine/player-actions';
import { queryOffers } from '../../src/shared/engine/offers';
import { LIBRARY } from '../../src/shared/program/library';
import type { Step2 } from '../../src/shared/program/schema';
import type { Entity, World } from '../../src/shared/types';
import { thing } from './program-helpers';

/** A cast on the fixed step with the whole library; idle life and minds on, as the game runs. */
function cast(...things: Entity[]): Engine {
  const e = labEngine(things, { programs: LIBRARY });
  e.idle.enabled = true;
  return e;
}

/** Stream v2 steps as a typed command does, and run until it is over (and `more` seconds after). */
function command(e: Engine, steps: Step2[], more = 0): void {
  const s = e.open(undefined, 'test');
  for (const st of steps) e.append(s, st);
  e.seal(s);
  for (let t = 0; e.busy && t < 40; t += STEP_S) e.step();
  seconds(e, more);
}

function seconds(e: Engine, s: number): void {
  for (let i = 0, n = Math.round(s / STEP_S); i < n; i++) e.step();
}

function events(e: Engine): EngineEvent[] {
  const out: EngineEvent[] = [];
  e.on((ev) => out.push(ev));
  return out;
}

const behead: Step2[] = [
  { op: 'call', verb: 'strike', roles: { self: 'woman_1', target: 'man_1', tool: 'sword_1' } },
  { op: 'detach', id: 'man_1', part: 'man_1%head', ref: 'head' },
];

/** A woman, a man, a sword, a boy and a dog in a yard. */
function yard(): Engine {
  return cast(
    thing('woman_1', 'woman', [-2, 0, 0]),
    thing('man_1', 'man', [1, 0, 0]),
    thing('sword_1', 'sword', [-1, 0, 1.5]),
    thing('boy_1', 'boy', [4, 0, 2]),
    thing('dog_1', 'dog', [3, 0, -3]),
  );
}

const headOf = (e: Engine) => e.world.list().find((x) => x.state.piece_of === 'man_1');

describe('a head off is death', () => {
  it('the woman cuts off his head: he is dead, falls and stays down; the head is a thing on the ground', () => {
    const e = yard();
    command(e, behead, 1);
    const man = e.world.get('man_1')!;
    expect(man.state.dead).toBe(true);
    expect(man.state.off_head).toBe(true);
    expect(man.state.knocked_out).toBeUndefined();
    expect(man.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    const head = headOf(e)!;
    expect(head.word).toBe('man#head');
    expect(head.parent).toBeUndefined();
    expect(head.pos[1]).toBeCloseTo(e.world.ground(head.pos[0], head.pos[2]), 3);
    // a minute of the world going on around him: he lies where he fell, and the head lies where it landed
    const at = [...man.pos];
    const headAt = [...head.pos];
    const evs = events(e);
    seconds(e, 60);
    expect(man.pos).toEqual(at);
    expect(man.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    expect(e.world.get(head.id)?.pos).toEqual(headAt);
    expect(man.state.off_head).toBe(true);
    // no mind, no idle life, no gesture, no line of his own
    expect(e.minds.eligible(man)).toBe(false);
    expect(e.idle.living(man)).toBe(false);
    expect(evs.filter((ev) => 'id' in ev && ev.id === 'man_1' && (ev.type === 'mind' || ev.type === 'anim' || ev.type === 'say'))).toEqual([]);
    for (const ch of ['xz', 'y', 'facing', 'gesture'] as const) expect(e.scheduler.claimant('man_1', ch)).toBeUndefined();
    expect(e.world.minds.has('man_1')).toBe(false);
  });

  it('a body cut in half and a dog that loses its head are dead too; an arm or a tail is not', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]), thing('dog_1', 'dog', [3, 0, 0]), thing('robot_1', 'robot', [-3, 0, 0]), thing('cat_1', 'cat', [6, 0, 0]));
    command(e, [
      { op: 'detach', id: 'man_1', part: 'man_1%torso', ref: 'top' },
      { op: 'detach', id: 'dog_1', part: 'dog_1%head', ref: 'dhead' },
      { op: 'detach', id: 'robot_1', part: 'robot_1%upper_arm:r', ref: 'arm' },
      { op: 'detach', id: 'cat_1', part: 'cat_1%tail', ref: 'tail' },
    ], 1);
    expect(e.world.get('man_1')!.state.dead).toBe(true);
    expect(e.world.get('dog_1')!.state.dead).toBe(true);
    expect(e.world.get('robot_1')!.state.dead).toBeUndefined();
    expect(e.world.get('cat_1')!.state.dead).toBeUndefined();
  });

  it('a man walking when the blow lands stops where he falls', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]));
    e.run([{ op: 'move', id: 'man_1', to: { rel: 'near', of: 'player', height: 'ground' }, speed: 'slow', style: 'walk', dest: [0, 0, 8] }], 'idle_walk');
    seconds(e, 1);
    command(e, [{ op: 'detach', id: 'man_1', part: 'man_1%head', ref: 'head' }], 0.5);
    const at = [...e.world.get('man_1')!.pos];
    seconds(e, 10);
    expect(e.world.get('man_1')!.pos).toEqual(at);
  });

  it('what he held falls from his hand', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]), thing('sword_1', 'sword', [0.5, 0, 0.5]));
    e.idle.enabled = false;
    command(e, [{ op: 'call', verb: 'pick_up', roles: { self: 'man_1', item: 'sword_1' } }]);
    expect(e.world.get('sword_1')!.parent).toBe('man_1');
    command(e, [{ op: 'set', id: 'man_1', state: { dead: true } }], 2);
    expect(e.world.get('sword_1')!.parent).toBeUndefined();
    expect(e.world.get('man_1')!.tilt).toBeCloseTo(KNOCKED_TILT, 5);
  });

  it('those near react: the boy screams and runs, the dog starts and runs, the woman with the sword says a line', () => {
    const e = yard();
    const evs = events(e);
    const boyAt = [...e.world.get('boy_1')!.pos];
    command(e, behead, 3);
    const says = evs.filter((ev): ev is Extract<EngineEvent, { type: 'say' }> => ev.type === 'say');
    expect(says.some((s) => s.id === 'boy_1' && /Aaah|Eek|Yikes|Oh no|Help/.test(s.text))).toBe(true);
    expect(says.some((s) => s.id === 'woman_1')).toBe(true);
    // the boy ran off, away from the body
    const boy = e.world.get('boy_1')!;
    const man = e.world.get('man_1')!;
    expect(Math.hypot(boy.pos[0] - man.pos[0], boy.pos[2] - man.pos[2])).toBeGreaterThan(Math.hypot(boyAt[0] - man.pos[0], boyAt[2] - man.pos[2]) + 1);
  });
});

describe('the dead do nothing', () => {
  it('a command for him to act fails, a bystander says so; he can still be acted on', () => {
    const e = yard();
    command(e, behead, 4);
    const evs = events(e);
    const at = [...e.world.get('man_1')!.pos];
    command(e, [
      { op: 'call', verb: 'wave', roles: { self: 'man_1' } },
      { op: 'say', id: 'man_1', text: 'I feel fine!' },
      { op: 'move', id: 'man_1', to: { rel: 'near', of: 'dog_1' }, style: 'walk' },
      { op: 'anim', id: 'man_1', name: 'wave' },
      { op: 'set', id: 'man_1', state: { knocked_out: false } },
      { op: 'goal', id: 'man_1', do: [{ op: 'call', verb: 'wave', roles: { self: 'man_1' } }], every: 5 },
    ], 2);
    const man = e.world.get('man_1')!;
    expect(man.pos).toEqual(at);
    expect(man.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    expect(evs.some((ev) => ev.type === 'planFail' && ev.actor === 'man_1')).toBe(true);
    const says = evs.filter((ev): ev is Extract<EngineEvent, { type: 'say' }> => ev.type === 'say');
    expect(says.filter((s) => s.id === 'man_1')).toEqual([]);
    // one line, once, from someone standing by
    const told = says.filter((s) => /getting up/.test(s.text));
    expect(told).toHaveLength(1);
    expect(told[0].id).not.toBe('man_1');
    expect(e.world.agenda.filter((g) => g.who === 'man_1' && g.state !== 'done')).toEqual([]);
    // offers see him as busy; the action bar never offers to wake him
    expect(queryOffers(e, 'man_1').every((o) => !o.ok)).toBe(true);
    e.world.player.pos = [man.pos[0], 1.6, man.pos[2] + 1.5];
    const plan = planActions(e, 'man_1');
    expect(JSON.stringify(plan)).not.toMatch(/Wake/);
    // but he can be acted on: shaken, and slid along the ground
    command(e, [{ op: 'anim', id: 'man_1', name: 'shake' }, { op: 'move', id: 'man_1', by: [{ v: 1, u: 'm' }, 0, 0], style: 'slide' }], 1);
    const now = e.world.get('man_1')!.pos;
    expect(Math.hypot(now[0] - at[0], now[2] - at[2])).toBeGreaterThan(0.5);
    expect(e.world.get('man_1')!.tilt).toBeCloseTo(KNOCKED_TILT, 5);
  });

  it('the head stays off: clicking it, a minute, a save and load, an undo of a later command, a replay', () => {
    const world: World = {
      slug: 'death',
      rev: 1,
      player: { pos: [0, 1.6, 6], yaw: 0, pitch: 0 },
      entities: [thing('woman_1', 'woman', [-2, 0, 0]), thing('man_1', 'man', [1, 0, 0]), thing('sword_1', 'sword', [-1, 0, 1.5]), thing('boy_1', 'boy', [4, 0, 2]), thing('ball_1', 'ball', [-4, 0, 3])],
      createdAt: 0,
      seed: 11,
    };
    const live = new Engine(structuredClone(world));
    live.fixedStep = true;
    live.startLog(new CommandLog());
    command(live, behead, 2);
    const head = headOf(live)!;
    // clicking the head (or the body) puts nothing back: they wobble where they lie
    live.poke(head.id);
    live.poke('man_1');
    seconds(live, 30);
    expect(live.world.has(head.id)).toBe(true);
    expect(live.world.get('man_1')!.state.off_head).toBe(true);
    expect(live.world.get('man_1')!.state.dead).toBe(true);
    // an undo of a later, unrelated command
    const snap = live.snapshot();
    command(live, [{ op: 'move', id: 'ball_1', by: [{ v: 2, u: 'm' }, 0, 0] }], 1);
    live.cancelAll();
    live.world.load(snap);
    expect(live.world.get('man_1')!.state.dead).toBe(true);
    expect(live.world.has(head.id)).toBe(true);
    seconds(live, 20);
    expect(live.world.get('man_1')!.state.off_head).toBe(true);
    expect(live.world.get('man_1')!.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    // save and load
    const saved = JSON.parse(JSON.stringify(live.world.toWorld())) as World;
    const loaded = new Engine(saved);
    loaded.fixedStep = true;
    expect(digest(loaded.world)).toBe(digest(live.world.toWorld()));
    seconds(loaded, 20);
    expect(loaded.world.get('man_1')!.state.dead).toBe(true);
    expect(loaded.world.has(head.id)).toBe(true);
    expect(loaded.world.get('man_1')!.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    expect(loaded.minds.eligible(loaded.world.get('man_1')!)).toBe(false);
  });

  it('replays a beheading and its aftermath to the same digest, twice', () => {
    const world: World = {
      slug: 'death-replay',
      rev: 1,
      player: { pos: [0, 1.6, 6], yaw: 0, pitch: 0 },
      entities: [thing('woman_1', 'woman', [-2, 0, 0]), thing('man_1', 'man', [1, 0, 0]), thing('sword_1', 'sword', [-1, 0, 1.5]), thing('boy_1', 'boy', [4, 0, 2]), thing('dog_1', 'dog', [3, 0, -3])],
      createdAt: 0,
      seed: 5,
    };
    const live = new Engine(structuredClone(world));
    live.fixedStep = true;
    live.startLog(new CommandLog());
    command(live, behead, 3);
    command(live, [{ op: 'call', verb: 'wave', roles: { self: 'man_1' } }, { op: 'say', id: 'man_1', text: 'Hi' }], 2);
    live.poke(headOf(live)!.id);
    seconds(live, 15);
    const want = digest(live.world);
    const a = replay(structuredClone(world), live.log!);
    const b = replay(structuredClone(world), live.log!);
    expect(digest(a.world)).toBe(want);
    expect(digest(b.world)).toBe(want);
    expect(a.world.get('man_1')!.state.dead).toBe(true);
    expect(a.world.get('man_1')!.state.off_head).toBe(true);
  });

  it('only a command asking for it brings him back, and only with his head on', () => {
    const e = yard();
    command(e, behead, 2);
    command(e, [{ op: 'set', id: 'man_1', state: { dead: false } }], 1);
    expect(e.world.get('man_1')!.state.dead).toBe(true);
    command(e, [{ op: 'reattach', id: headOf(e)!.id }, { op: 'set', id: 'man_1', state: { dead: false } }], 1);
    const man = e.world.get('man_1')!;
    expect(man.state.dead).toBe(false);
    expect(man.tilt).toBeCloseTo(0, 5);
    expect(e.minds.eligible(man)).toBe(true);
  });

  it('knocked out is still temporary', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]));
    command(e, [{ op: 'set', id: 'man_1', state: { knocked_out: true } }], 1);
    expect(e.world.get('man_1')!.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    expect(e.world.get('man_1')!.state.dead).toBeUndefined();
    command(e, [{ op: 'set', id: 'man_1', state: { knocked_out: false } }], 1);
    expect(e.world.get('man_1')!.tilt).toBeCloseTo(0, 5);
  });
});
