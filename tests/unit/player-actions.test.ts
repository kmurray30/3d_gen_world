/**
 * The player's action buttons: pick the cheese up, look at the toaster and one button already says "Put cheese in
 * toaster"; and the rest of what the four buttons offer, and that pressing them does it.
 */
import { describe, expect, it } from 'vitest';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { run, settle, thing, world } from './program-helpers';

const labels = (p: ReturnType<typeof planActions>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v!.disabled ? `(${v!.label})` : v!.label]));

describe('the action buttons', () => {
  it('picks the cheese up, then offers to put it in the toaster, and does', () => {
    const e = world(thing('c', 'cheese', [1, 0, 5]), thing('t', 'toaster', [0, 0.9, 4]));
    e.world.player.pos = [0, 0, 5];
    expect(labels(planActions(e, null))).toEqual({ interact: '(Interact)', hold: '(Pick up)' });
    const atCheese = planActions(e, 'c');
    expect(labels(atCheese)).toMatchObject({ interact: 'Interact: cheese', hold: 'Pick up cheese' });
    runAction(e, atCheese.hold!.run!);
    run(e, 0.1);
    expect(e.world.player.held).toBe('c');
    const atToaster = planActions(e, 't');
    expect(labels(atToaster)).toMatchObject({ hold: 'Drop cheese', use: 'Put cheese in toaster', extra: 'Eat cheese' });
    runAction(e, atToaster.use!.run!);
    settle(e);
    expect(e.world.list().some((x) => x.parent === 't' && /cheese/.test(x.word))).toBe(true);
    // with empty hands the toaster's own verb
    e.release('drop');
    run(e, 1);
    expect(labels(planActions(e, 't')).use).toBe('Make toast');
  });

  it('puts a carried thing on a table, throws what is not food, and calls a dog over from afar', () => {
    const e = world(thing('b', 'ball', [1, 0, 5]), thing('t', 'table', [0, 0, 2]), thing('d', 'dog', [4, 0, 0]));
    e.world.player.pos = [0, 0, 5];
    runAction(e, planActions(e, 'b').hold!.run!);
    run(e, 0.1);
    const atTable = planActions(e, 't');
    // whatever is carried can be swung (engine/swing.ts: no "hit X": what the swing meets is hit); with nothing
    // looked at it is thrown
    expect(labels(atTable)).toMatchObject({ use: 'Put ball on table', extra: 'Swing ball' });
    expect(planActions(e, null).use?.label).toBe('Throw ball');
    runAction(e, atTable.use!.run!);
    expect(e.world.get('b')!.parent).toBe('t');
    const atDog = planActions(e, 'd');
    expect(atDog.extra?.label).toBe('Call dog over');
    runAction(e, atDog.extra!.run!);
    settle(e);
    const d = e.world.get('d')!.pos;
    expect(Math.hypot(d[0], d[2] - 5)).toBeLessThan(2.5);
  });

  it('says why it cannot pick a thing up', () => {
    const e = world(thing('s', 'sofa', [1, 0, 5]));
    e.world.player.pos = [0, 0, 5];
    expect(planActions(e, 's').hold).toMatchObject({ disabled: true });
  });

  it('offers to feed a carried slice of bread to a dog', () => {
    const e = world(thing('b', 'slice of bread', [1, 0, 5]), thing('d', 'dog', [0, 0, 3.5]));
    e.world.player.pos = [0, 0, 5];
    runAction(e, planActions(e, 'b').hold!.run!);
    run(e, 0.1);
    expect(planActions(e, 'd').use?.label).toBe('Feed slice of bread to dog');
  });
});
