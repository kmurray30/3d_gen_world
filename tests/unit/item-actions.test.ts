/**
 * The action buttons on the demo world's things: what a person would expect to do with each (the owner's list):
 * a magnet pulls metal to it, a sword is swung at someone (cartoon: what it meets comes off), food goes IN a
 * microwave and comes out melted, toast comes out of the toaster, a phone calls someone who answers, and anything
 * in a container can be taken out of it.
 */
import { describe, expect, it } from 'vitest';
import { planActions, runAction, type ActionPlan } from '../../src/shared/engine/player-actions';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import { run, settle, thing, world } from './program-helpers';

const labels = (p: ActionPlan) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v!.disabled ? `(${v!.label})` : v!.label]));
const all = (p: ActionPlan) => Object.values(p).map((v) => v!.label);
const said = (e: Engine) => {
  const out: Array<{ id?: string; text: string }> = [];
  e.on((ev: EngineEvent) => {
    if (ev.type === 'say') out.push({ id: (ev as { id?: string }).id, text: ev.text });
  });
  return out;
};
/** The player takes a thing into their hands with the hold button. */
function hold(e: Engine, id: string): void {
  const a = planActions(e, id).hold!;
  expect(a.disabled).toBeFalsy();
  runAction(e, a.run!);
  run(e, 0.1);
  expect(e.world.player.held).toBe(id);
}
function press(e: Engine, target: string | null, slot: 'use' | 'extra' | 'interact' | 'hold', label: string): void {
  const a = planActions(e, target)[slot];
  expect(a?.label).toBe(label);
  runAction(e, a!.run!);
  settle(e, 40);
}

describe('item interactions on the action buttons', () => {
  it('puts food IN a microwave (never on it), cooks it and takes it out melted', () => {
    const e = world(thing('c', 'cheese', [0.6, 0, 5]), thing('mw', 'microwave', [0, 0, 4]), thing('sw', 'sword', [-1, 0, 5]));
    e.world.player.pos = [0, 0, 5];
    hold(e, 'sw');
    // a sword is too long for it: never "on the microwave"
    expect(all(planActions(e, 'mw')).some((l) => / on microwave/.test(l))).toBe(false);
    e.release('drop');
    run(e, 1);
    hold(e, 'c');
    const p = planActions(e, 'mw');
    expect(labels(p)).toMatchObject({ use: 'Put cheese in microwave', hold: 'Put down cheese' });
    expect(planActions(e, null).use.label).toBe('Eat cheese');
    press(e, 'mw', 'use', 'Put cheese in microwave');
    expect(e.world.get('c')!.parent).toBe('mw');
    expect(e.world.player.held).toBeUndefined();
    // empty-handed: start it; the cheese melts
    press(e, 'mw', 'interact', 'Start microwave');
    const c = e.world.get('c')!;
    expect(c.state.melted === true || (c.sim?.melt ?? 0) > 0 || (c.sim?.temp ?? 0) > 50).toBe(true);
    // done: the hands take it out
    press(e, 'mw', 'hold', 'Take cheese out of microwave');
    expect(e.world.player.held).toBe('c');
  });

  it('toasts bread that pops up, and takes the toast out of the toaster', () => {
    const e = world(thing('b', 'slice of bread', [0.5, 0, 5]), thing('t', 'toaster', [0, 0.8, 4.2]));
    e.world.player.pos = [0, 0, 5];
    hold(e, 'b');
    press(e, 't', 'use', 'Put slice of bread in toaster');
    expect(e.world.get('b')!.parent).toBe('t');
    // just put in: the toaster's own act toasts it, the hands take it out
    expect(labels(planActions(e, 't'))).toMatchObject({ interact: 'Make toast', hold: 'Take slice of bread out of toaster' });
    press(e, 't', 'interact', 'Make toast');
    const toast = e.world.list().find((x) => x.parent === 't')!;
    expect(toast.word).toBe('toast');
    expect(planActions(e, 't').hold.label).toBe('Take toast out of toaster');
    // looking at the toast itself says the same
    expect(planActions(e, toast.id).hold?.label).toBe('Take toast out of toaster');
    press(e, 't', 'hold', 'Take toast out of toaster');
    expect(e.world.player.held).toBe(toast.id);
    expect(e.world.get(toast.id)!.parent).toBeUndefined();
  });

  it('takes out whatever is in a container: a package, a bucket', () => {
    const e = world(thing('p', 'package', [0, 0, 4]), thing('k', 'bucket', [1, 0, 4]), thing('a', 'apple', [0.5, 0, 5]), thing('ball', 'tennis ball', [-0.5, 0, 5]));
    e.world.player.pos = [0, 0, 5];
    hold(e, 'a');
    press(e, 'p', 'use', 'Put apple in package');
    expect(e.world.get('a')!.parent).toBe('p');
    hold(e, 'ball');
    press(e, 'k', 'use', 'Put tennis ball in bucket');
    expect(e.world.get('ball')!.parent).toBe('k');
    expect(planActions(e, 'p').hold.label).toBe('Take apple out of package');
    press(e, 'k', 'hold', 'Take tennis ball out of bucket');
    expect(e.world.player.held).toBe('ball');
  });

  it('a held magnet pulls metal things: on the button, and by itself when near', () => {
    const e = world(thing('m', 'magnet', [0.4, 0, 5]), thing('n', 'nail', [3, 0, 3]), thing('s', 'sword', [-3, 0, 2]), thing('ball', 'tennis ball', [2, 0, 3]));
    e.world.player.pos = [0, 0, 5];
    hold(e, 'm');
    expect(all(planActions(e, 'ball'))).not.toContain('Use magnet on tennis ball');
    press(e, 'n', 'use', 'Use magnet on nail');
    expect(e.world.get('n')!.parent).toBe('m');
    // walk up to the sword with the magnet: it flies to it and sticks
    e.world.player.pos = [-2.6, 0, 2.6];
    e.world.player.yaw = Math.atan2(0.4, 0.6);
    // looking down at it: the magnet in the hands is low, near the sword
    e.world.player.pitch = -0.8;
    for (let i = 0; i < 90 && e.world.get('s')!.parent !== 'm'; i++) run(e, 0.1);
    expect(e.world.get('s')!.parent).toBe('m');
    // the ball is not metal: it stays where it was
    expect(e.world.get('ball')!.parent).toBeUndefined();
  });

  it('swings a sword at a man (cartoon: what it meets comes off; his head, and he is dead), and wakes him up if he can be', () => {
    const e = world(thing('s', 'sword', [0.4, 0, 5]), thing('m', 'man', [0, 0, 3.9]));
    e.world.player.pos = [0, 0, 5];
    hold(e, 's');
    // no "Hit man with sword": the sword is swung (engine/swing.ts), and looking at his head it goes through there
    const swing = planActions(e, 'm', [0, 1.55, 3.9]).use!;
    expect(swing.label).toBe('Swing sword');
    runAction(e, swing.run!);
    settle(e, 40);
    run(e, 2);
    const m = e.world.get('m')!;
    const dead = m.state.dead === true;
    expect(dead || m.state.knocked_out === true).toBe(true);
    expect(e.world.list().some((x) => x.state.piece_of === 'm')).toBe(dead);
    // no more hitting a man who is down; empty-handed, one knocked out is woken up, a dead one is not (dead is dead)
    if (e.world.player.held) e.release('drop');
    run(e, 1);
    expect(all(planActions(e, 'm')).some((l) => /^Hit /.test(l))).toBe(false);
    if (dead) {
      expect(all(planActions(e, 'm'))).not.toContain('Wake man up');
      run(e, 10);
      expect(e.world.get('m')!.state.dead).toBe(true);
      expect(e.world.list().some((x) => x.state.piece_of === 'm')).toBe(true);
    } else {
      press(e, 'm', 'interact', 'Wake man up');
      expect(e.world.get('m')!.state.knocked_out).toBe(false);
    }
    // a man knocked out comes round
    const k = world(thing('k', 'man', [0, 0, 2.5]));
    k.world.player.pos = [0, 0, 5];
    k.run([{ op: 'set', id: 'k', state: { knocked_out: true } }]);
    run(k, 1);
    press(k, 'k', 'interact', 'Wake man up');
    expect(k.world.get('k')!.state.knocked_out).toBe(false);
  });

  it('calls someone on the phone: their phone rings, they answer and come over', () => {
    const e = world(thing('ph', 'smart phone', [0.3, 0, 5]), thing('w', 'woman', [6, 0, -2]), thing('ch', 'chair', [-1.5, 0, 4]));
    const lines = said(e);
    e.world.player.pos = [0, 0, 5];
    // lying there it is only a phone: nothing of what it does in the hand (universal rule 18)
    expect(all(planActions(e, 'ph')).some((l) => /Call|photo|music/i.test(l))).toBe(false);
    hold(e, 'ph');
    // the use button uses the phone on what is looked at: someone is called (from any distance), a thing is
    // photographed, and with nothing looked at it plays music
    expect(labels(planActions(e, 'w'))).toMatchObject({ use: 'Call woman' });
    expect(labels(planActions(e, 'ch'))).toMatchObject({ use: 'Take a photo of chair' });
    expect(labels(planActions(e, null))).toMatchObject({ use: 'Play music', interact: '(Interact)' });
    press(e, 'w', 'use', 'Call woman');
    expect(lines.some((l) => l.id === 'w' && /Hello/.test(l.text))).toBe(true);
    expect(lines.some((l) => l.id === 'player' || l.id === undefined)).toBe(true);
    const w = e.world.get('w')!.pos;
    expect(Math.hypot(w[0], w[2] - 5)).toBeLessThan(3);
    // a photo: flash and click; music: notes
    press(e, 'ch', 'use', 'Take a photo of chair');
    expect(lines.some((l) => /Click/.test(l.text))).toBe(true);
    press(e, null, 'use', 'Play music');
    expect(lines.some((l) => /La la/.test(l.text))).toBe(true);
  });
});
