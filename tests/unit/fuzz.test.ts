/**
 * The command fuzzer (scripts/lib/fuzz.ts; design "As built (fuzz, budgets and costs, minds)"): a fixed-seed run of
 * random programs, calls, goals, player actions, typed commands, cancels, undos, saves and replays must end with no
 * crash. CI runs a short run; `npx tsx scripts/fuzz.ts` runs the full 1,000. Each crash it found has its own test
 * below.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runFuzz } from '../../scripts/lib/fuzz';
import { planActions } from '../../src/shared/engine/player-actions';
import { run, settle, thing, world } from './program-helpers';

describe('fuzz', () => {
  // the fuzzer names missing things on purpose: production keeps going where the strict test mode throws
  let strict: string | undefined;
  beforeEach(() => {
    strict = process.env.ANCHORS_STRICT;
    delete process.env.ANCHORS_STRICT;
  });
  afterEach(() => {
    if (strict !== undefined) process.env.ANCHORS_STRICT = strict;
  });

  it('200 random commands on the demo and two small worlds: no crash', async () => {
    const r = await runFuzz({ commands: 200, seed: 1 });
    expect(r.crashes.map((c) => `${c.kind} (session ${c.session}, ${c.world}): ${c.msg}`)).toEqual([]);
    expect(r.commands).toBe(200);
    expect(r.replays).toBeGreaterThan(0);
    expect(r.saves).toBeGreaterThan(0);
  }, 60_000);
});

describe('crashes the fuzzer found', () => {
  it('a move down by more than there is stops on the ground, not under it', () => {
    const e = world(thing('baby_1', 'baby', [0, 0, 0]));
    const s = e.open(undefined, 'the baby moves down', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'move', id: 'baby_1', by: [{ v: 6.8, u: 'm' }, { v: -1.2, u: 'm' }, 0] });
    e.seal(s);
    settle(e);
    const b = e.world.get('baby_1')!;
    expect(b.pos[1]).toBeGreaterThanOrEqual(e.world.ground(b.pos[0], b.pos[2]) - 1e-6);
    expect(b.pos[0]).toBeCloseTo(6.8, 1);
  });

  it('the player cannot pick up the stool they sit on (it flung itself into the sky)', () => {
    const e = world(thing('stool', 'stool', [0, 0, 1.5]));
    const s = e.open(undefined, 'i sit on the stool', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'call', verb: 'sit', roles: { self: 'player', target: 'stool' } });
    e.seal(s);
    for (let t = 0; t < 10 && (e.hijacked || !e.body?.parent); t += 0.1) run(e, 0.1);
    expect(e.body?.parent).toBe('stool');
    expect(e.hold('stool')).toBe(false);
    const plan = planActions(e, 'stool');
    expect(plan.hold?.disabled).toBe(true);
    run(e, 3);
    expect(e.world.get('stool')!.pos[1]).toBeLessThan(1);
  });
});
