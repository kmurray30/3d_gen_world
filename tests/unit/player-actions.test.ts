/**
 * The player's action buttons: pick the cheese up, look at the toaster and one button already says "Put cheese in
 * toaster"; and the rest of what the five buttons offer, each in its fixed place (universal rule 21), and that pressing them does it.
 */
import { describe, expect, it } from 'vitest';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { run, settle, thing, world } from './program-helpers';

const labels = (p: ReturnType<typeof planActions>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v!.disabled ? `(${v!.label})` : v!.label]));

describe('the action buttons', () => {
  it('picks the cheese up, then offers to put it in the toaster, and does', () => {
    const e = world(thing('c', 'cheese', [1, 0, 5]), thing('t', 'toaster', [0, 0.9, 4]));
    e.world.player.pos = [0, 0, 5];
    // nothing looked at, nothing held: all five are there, greyed out
    expect(labels(planActions(e, null))).toEqual({ interact: '(Interact)', hold: '(Pick up)', use: '(Use)', extra: '(Throw)', evil: '(Mischief)' });
    const atCheese = planActions(e, 'c');
    expect(labels(atCheese)).toMatchObject({ interact: 'Interact: cheese', hold: 'Pick up cheese' });
    runAction(e, atCheese.hold!.run!);
    run(e, 0.1);
    expect(e.world.player.held).toBe('c');
    const atToaster = planActions(e, 't');
    expect(labels(atToaster)).toMatchObject({ hold: 'Put down cheese', use: 'Put cheese in toaster', extra: 'Throw cheese at toaster', interact: 'Make toast' });
    // by itself, food is eaten
    expect(planActions(e, null).use.label).toBe('Eat cheese');
    runAction(e, atToaster.use!.run!);
    settle(e);
    expect(e.world.list().some((x) => x.parent === 't' && /cheese/.test(x.word))).toBe(true);
    // with empty hands the toaster's own verb
    e.release('drop');
    run(e, 1);
    expect(labels(planActions(e, 't')).interact).toBe('Make toast');
  });

  it('puts a carried thing on a table, throws what is not food, and calls a dog over from afar', () => {
    const e = world(thing('b', 'ball', [1, 0, 5]), thing('t', 'table', [0, 0, 2]), thing('d', 'dog', [4, 0, 0]));
    e.world.player.pos = [0, 0, 5];
    runAction(e, planActions(e, 'b').hold!.run!);
    run(e, 0.1);
    const atTable = planActions(e, 't');
    // whatever is carried can be smacked into what is looked at; with nothing looked at it is thrown
    expect(labels(atTable)).toMatchObject({ hold: 'Put ball on table', use: 'Hit table with ball', extra: 'Throw ball at table' });
    expect(planActions(e, null).extra.label).toBe('Throw ball');
    runAction(e, atTable.hold.run!);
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
