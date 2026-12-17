/**
 * Per-command budgets in the engine (engine/budget.ts): a command that runs too many steps, makes too many things or
 * runs too long stops, with its warning, and the one it is about says so.
 */
import { describe, expect, it } from 'vitest';
import { labEngine, labThing } from '../../src/shared/engine/lab';
import { MAX_MADE, OVER_LINES } from '../../src/shared/engine/budget';
import { MAX_COMMAND_S, type Engine, type EngineEvent } from '../../src/shared/engine/index';
import { MAX_BOUND_STEPS } from '../../src/shared/program/bind';
import type { Step2 } from '../../src/shared/program/schema';

function run(steps: Step2[], seconds = 5): { e: Engine; evs: EngineEvent[]; id: string } {
  const e = labEngine([labThing('man_1', 'man', [0, 0, 0])]);
  const evs: EngineEvent[] = [];
  e.on((ev) => evs.push(ev));
  const s = e.open(undefined, 'budget', { actor: 'player', verb: 'command' });
  for (const st of steps) e.append(s, st);
  e.seal(s);
  for (let i = 0; i < seconds * 30 && e.busy; i++) e.step();
  return { e, evs, id: s.id };
}
const warned = (evs: EngineEvent[], code: string) => evs.some((ev) => ev.type === 'warn' && ev.code === code);
const says = (evs: EngineEvent[]) => evs.filter((ev): ev is Extract<EngineEvent, { type: 'say' }> => ev.type === 'say').map((ev) => `${ev.id ?? ''}:${ev.text}`);

describe('per-command budgets in the engine', () => {
  it('stops a command that makes too many things, and its lead says so', () => {
    const spawns: Step2[] = Array.from({ length: MAX_MADE + 6 }, (_, i) => ({ op: 'spawn', ref: `ball_${100 + i}`, word: 'ball', at: { rel: 'near', of: 'man_1' } }));
    const { e, evs } = run([{ op: 'anim', id: 'man_1', name: 'hop' }, ...spawns], 20);
    expect(e.world.list().filter((x) => x.word === 'ball')).toHaveLength(MAX_MADE);
    expect(warned(evs, 'BUDGET_SPAWNS')).toBe(true);
    expect(says(evs)).toContain(`man_1:${OVER_LINES.spawns}`);
    expect(e.busy).toBe(false);
  });

  it('stops a command that runs too many steps', () => {
    const hops: Step2[] = Array.from({ length: MAX_BOUND_STEPS + 20 }, () => ({ op: 'say', id: 'man_1', text: 'hi', dur: 0 }));
    const { e, evs } = run(hops, 60);
    expect(warned(evs, 'BUDGET_STEPS')).toBe(true);
    expect(says(evs).filter((x) => x === 'man_1:hi')).toHaveLength(MAX_BOUND_STEPS);
    expect(says(evs).at(-1)).toBe(`man_1:${OVER_LINES.steps}`);
    expect(e.busy).toBe(false);
  });

  it('stops a command that runs past its time', () => {
    const waits: Step2[] = [{ op: 'anim', id: 'man_1', name: 'nod' }, { op: 'wait', dur: 20 }, { op: 'wait', dur: 20 }, { op: 'wait', dur: 20 }, { op: 'wait', dur: 20 }, { op: 'say', id: 'man_1', text: 'done' }];
    const { e, evs } = run(waits, MAX_COMMAND_S + 10);
    expect(warned(evs, 'TIMEOUT')).toBe(true);
    expect(says(evs)).toEqual([`man_1:${OVER_LINES.time}`]);
    expect(e.busy).toBe(false);
    expect(e.time).toBeLessThan(MAX_COMMAND_S + 1);
  });
});
