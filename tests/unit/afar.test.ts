/**
 * The player does things from where they stand (engine/body.ts): the action buttons close the laptop, make toast,
 * pick things up, swing them and throw at things within REACH_M without moving the player or turning their view, the arm
 * gesturing at the thing; sitting still seats them (put on the seat, their view their own); things out of reach
 * get no buttons but their own act; and a replay of the log does it all the same.
 */
import { describe, expect, it } from 'vitest';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { PLAYER_BODY, REACH_M, bodyPart } from '../../src/shared/engine/body';
import { planActions, runAction, type ActionSlot } from '../../src/shared/engine/player-actions';
import type { Vec3 } from '../../src/shared/types';
import { run, thing, warnings, world } from './program-helpers';

const flat = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const START: Vec3 = [0, 0, 6];

/** A room: a laptop on a table 2.5 m ahead, a toaster, a woman, a chair, a brick, a piggy bank, a ball; a stool far
 *  off. The player stands at START looking down -z, a little down. */
function room(): Engine {
  const e = world(
    thing('t', 'table', [0, 0, 3.5]),
    thing('lap', 'laptop', [0, 0, 0]),
    thing('to', 'toaster', [1.6, 0, 4.2]),
    thing('w', 'woman', [-1.4, 0, 3.8]),
    thing('ch', 'chair', [-2.2, 0, 5.5]),
    thing('br', 'brick', [0.6, 0, 5.4]),
    thing('pb', 'piggy bank', [-0.6, 0, 5.4]),
    thing('b', 'ball', [0.9, 0, 6.2]),
    thing('far', 'stool', [0, 0, -9]),
  );
  e.world.attach('lap', 't', '@top');
  e.world.player.pos = [...START];
  e.world.player.yaw = 0;
  e.world.player.pitch = -0.2;
  return e;
}

/** Run `seconds`, checking every step that the player stood still and looked the same way. */
function still(e: Engine, seconds: number): { reached: boolean } {
  let reached = false;
  for (let t = 0; t < seconds; t += 1 / 30) {
    run(e, 1 / 30);
    expect(e.world.player.pos).toEqual(START);
    expect(e.world.player.yaw).toBe(0);
    expect(e.world.player.pitch).toBe(-0.2);
    reached ||= (e.world.transient.get(PLAYER_BODY)?.ik?.w ?? 0) > 0.5;
  }
  return { reached };
}

const label = (e: Engine, id: string | null, slot: ActionSlot) => planActions(e, id)[slot]?.label;

describe('from where they stand', () => {
  it('"Close laptop" from 2.5 m: the lid shuts, the arm points at it, and the player never moves or turns', () => {
    const e = room();
    const w = warnings(e);
    expect(flat(e.world.worldPos(e.world.get('lap')!), START)).toBeGreaterThan(2.4);
    expect(e.world.get('lap')!.state.op_lid).not.toBe(false);
    const a = planActions(e, 'lap').interact;
    expect(a.label).toBe('Close laptop');
    runAction(e, a.run!);
    expect(e.rooted).toBe(true);
    expect(e.hijacked).toBe(false);
    // the hand goes out toward the laptop: nearer to it than it hangs
    const hand0 = bodyPart(e.body!, e.world.worldPos(e.body!), 'handR')!;
    const lap = e.world.worldPos(e.world.get('lap')!);
    let nearest = flat(hand0, lap);
    for (let i = 0; i < 30; i++) {
      const { reached } = still(e, 0.05);
      void reached;
      if (e.body) nearest = Math.min(nearest, flat(bodyPart(e.body, e.world.worldPos(e.body), 'handR')!, lap));
    }
    expect(nearest).toBeLessThan(flat(hand0, lap) - 0.3);
    still(e, 3);
    expect(e.world.get('lap')!.state.op_lid).toBe(false);
    expect(e.body).toBeUndefined();
    expect(w.codes().filter((c) => c !== 'EMPTY' && c !== 'UNREACHABLE')).toEqual([]);
  });

  it('a thing\'s own verb ("Make toast") runs beside a gesture of the arm at it', () => {
    const e = room();
    const a = planActions(e, 'to').interact;
    expect(a.label).toBe('Make toast');
    expect(a.run).toMatchObject({ kind: 'steps', at: 'to' });
    runAction(e, a.run!);
    expect(e.body).toBeDefined();
    expect(still(e, 1.5).reached).toBe(true);
    expect(e.body).toBeUndefined();
  });

  it('a tap on a thing works it and gestures at it, from where they stand', () => {
    const e = room();
    e.poke('to');
    expect(e.body).toBeDefined();
    expect(still(e, 1.5).reached).toBe(true);
  });

  it('picks things up from afar: it glides into their hands', () => {
    const e = room();
    const from = e.world.worldPos(e.world.get('br')!);
    runAction(e, planActions(e, 'br').hold!.run!);
    expect(e.world.player.held).toBe('br');
    // on its way, then in front of them
    run(e, 0.1);
    const mid = e.world.get('br')!.pos;
    expect(flat(mid, from)).toBeGreaterThan(0.01);
    still(e, 0.4);
    const at = e.world.get('br')!.pos;
    expect(flat(at, START)).toBeLessThan(1);
    expect(at[1]).toBeGreaterThan(0.8);
  });

  it('sits on the chair from where they stand: put on it, looking where they looked; up again beside it', () => {
    const e = room();
    e.world.player.yaw = 0.4;
    runAction(e, planActions(e, 'ch').interact.run!);
    run(e, 2);
    expect(e.body?.parent).toBe('ch');
    expect(flat(e.world.player.pos, e.world.worldPos(e.world.get('ch')!))).toBeLessThan(0.5);
    expect(e.world.player.yaw).toBe(0.4);
    expect(e.free('stand')).toBe(true);
    for (let t = 0; t < 4 && e.body; t += 0.1) run(e, 0.1);
    expect(e.body).toBeUndefined();
    expect(flat(e.world.player.pos, [-2.2, 0, 5.5])).toBeLessThan(1.5);
    expect(e.world.player.yaw).toBe(0.4);
  });

  it('offers nothing but its own act for a thing out of reach', () => {
    const e = room();
    expect(flat(e.world.worldPos(e.world.get('far')!), START)).toBeGreaterThan(REACH_M + 1);
    const plan = planActions(e, 'far');
    expect(plan.interact?.label).toBe('Interact: stool');
    expect(plan.hold).toMatchObject({ disabled: true });
    // the rest keep their places, greyed out (universal rule 21)
    expect(plan.use).toMatchObject({ label: 'Use', disabled: true });
    expect(plan.extra).toMatchObject({ label: 'Throw', disabled: true });
    expect(plan.evil).toMatchObject({ label: 'Mischief', disabled: true });
  });
});

describe('hitting and throwing whatever they hold', () => {
  /** What is said, in order. */
  const said = (e: Engine) => {
    const out: string[] = [];
    e.on((ev: EngineEvent) => {
      if (ev.type === 'say') out.push(ev.text);
    });
    return out;
  };

  /** Standing next to the woman (a swing only meets what is within the arm's and the thing's reach). */
  const beside = (e: Engine): Vec3 => {
    e.world.player.pos = [-1.4, 0, 4.5];
    return [-1.4, 0, 4.5];
  };

  it('"Swing piggy bank" next to the woman: it meets her where they look, she says ow, and the piggy bank breaks on her', () => {
    const e = room();
    const words = said(e);
    e.hold('pb');
    run(e, 0.4);
    const at = beside(e);
    const plan = planActions(e, 'w', [-1.4, 1.2, 3.8]);
    // the hands hand it over, the use button swings it, the throw button throws it (universal rules 20 and 21)
    expect(plan.hold.label).toBe('Give piggy bank to woman');
    expect(plan.use.label).toBe('Swing piggy bank');
    expect(plan.extra.label).toBe('Throw piggy bank at woman');
    runAction(e, plan.use.run!);
    for (let t = 0; t < 5; t += 1 / 30) {
      run(e, 1 / 30);
      expect(e.world.player.pos).toEqual(at);
    }
    // she says what she thinks of it (the reaction table's pain lines), and remembers
    expect(words.length).toBeGreaterThan(0);
    expect(e.memory.memoryOf('w').some((x) => x.who === 'player' && x.kind === 'strike')).toBe(true);
    expect(e.world.has('pb')).toBe(false);
    expect(e.world.get('w')!.state.knocked_out).not.toBe(true);
  });

  it('something hard and heavy knocks someone out; from out of reach the swing meets nothing', () => {
    const e = room();
    e.hold('br');
    run(e, 0.4);
    // from where they stood, 2.6 m off: the brick is swung and she is not touched
    runAction(e, planActions(e, 'w', [-1.4, 1.2, 3.8]).use.run!);
    still(e, 2);
    expect(e.world.get('w')!.state.knocked_out).toBeUndefined();
    beside(e);
    expect(label(e, 'w', 'use')).toBe('Swing brick');
    runAction(e, planActions(e, 'w', [-1.4, 1.2, 3.8]).use.run!);
    run(e, 3);
    expect(e.world.get('w')!.state.knocked_out).toBe(true);
    // with nothing looked at, the swing and a plain throw
    expect(label(e, null, 'use')).toBe('Swing brick');
    expect(label(e, null, 'extra')).toBe('Throw brick');
  });

  it('"Throw ball at woman": it flies to her from where they stand, she says ouch, and it lands by her', () => {
    const e = room();
    const words = said(e);
    e.hold('b');
    run(e, 0.4);
    const a = planActions(e, 'w').extra;
    expect(a.label).toBe('Throw ball at woman');
    runAction(e, a.run!);
    expect(e.world.player.held).toBeUndefined();
    still(e, 3);
    expect(words).toContain('Ouch!');
    expect(flat(e.world.get('b')!.pos, e.world.worldPos(e.world.get('w')!))).toBeLessThan(1.5);
  });
});

describe('a replay of things done from afar', () => {
  it('replays closing the laptop, a tap, a pick up, a swing and a throw to the same digest', () => {
    const live = room();
    const w0 = live.snapshot();
    live.startLog(new CommandLog());
    runAction(live, planActions(live, 'lap').interact.run!);
    run(live, 2);
    live.poke('to');
    run(live, 1);
    runAction(live, planActions(live, 'pb').hold!.run!);
    run(live, 0.5);
    expect(planActions(live, 'to').use.label).toBe('Swing piggy bank');
    runAction(live, planActions(live, 'to').use!.run!);
    run(live, 2.5);
    // (out of reach of the toaster the swing met nothing: the piggy bank is let go of for the brick)
    live.release('drop');
    run(live, 0.5);
    runAction(live, planActions(live, 'br').hold!.run!);
    run(live, 0.5);
    runAction(live, planActions(live, 'w').extra.run!);
    run(live, 3);
    expect(live.world.get('w')!.state.knocked_out).toBe(true);
    expect(live.world.player.pos).toEqual(START);
    const want = digest(live.world);
    const a = replay(w0, live.log!, { idle: false });
    const b = replay(w0, CommandLog.from(JSON.parse(JSON.stringify(live.log!))), { idle: false });
    expect(digest(a.world)).toBe(want);
    expect(digest(b.world)).toBe(want);
  });
});
