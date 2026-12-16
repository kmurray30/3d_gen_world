/**
 * The player's hands: what they pick up rides in front of them; they drop it, put it on a thing, throw it or eat
 * it; a program that takes it (the toaster's insert) takes it out of their hands; and a replay of the log does it
 * all the same.
 */
import { describe, expect, it } from 'vitest';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { queryOffers } from '../../src/shared/engine/offers';
import { run, settle, thing, world } from './program-helpers';

const near = (a: number[], b: number[], tol: number) => Math.hypot(a[0] - b[0], a[2] - b[2]) < tol;

describe('the player carries things', () => {
  it('picks a thing up, carries it in front, and drops it on the ground ahead', () => {
    const e = world(thing('c', 'cheese', [2, 0, 5]));
    e.world.player.pos = [0, 0, 5];
    e.world.player.yaw = 0;
    expect(e.hold('c')).toBe(true);
    expect(e.world.player.held).toBe('c');
    run(e, 0.2);
    const c = e.world.get('c')!;
    // yaw 0 looks toward -z: it rides ahead of them (smaller z), at chest height
    expect(c.pos[2]).toBeLessThan(5);
    expect(c.pos[1]).toBeGreaterThan(0.5);
    // walking carries it along
    e.world.player.pos = [3, 0, 2];
    run(e, 0.1);
    expect(near(c.pos, [3, 0, 1.4], 0.6)).toBe(true);
    expect(e.release('drop')).toBe('c');
    expect(e.world.player.held).toBeUndefined();
    settle(e);
    run(e, 1.5);
    expect(c.pos[1]).toBeLessThan(0.05);
    expect(near(c.pos, [3, 0, 1.4], 1)).toBe(true);
  });

  it('puts what it carries on a table, where it stays', () => {
    const e = world(thing('c', 'cheese', [2, 0, 5]), thing('t', 'table', [0, 0, 3]));
    e.world.player.pos = [0, 0, 5];
    e.hold('c');
    run(e, 0.1);
    e.release('place', 't');
    run(e, 2);
    expect(e.world.get('c')!.parent).toBe('t');
  });

  it('throws it a few metres the way they look, and eats food', () => {
    const e = world(thing('b', 'ball', [1, 0, 5]), thing('c', 'cheese', [2, 0, 5]));
    e.world.player.pos = [0, 0, 5];
    e.hold('b');
    run(e, 0.1);
    e.release('throw');
    run(e, 3);
    const b = e.world.get('b')!;
    expect(5 - b.pos[2]).toBeGreaterThan(3);
    e.hold('c');
    const said: string[] = [];
    e.on((ev) => ev.type === 'say' && said.push(ev.text));
    e.release('eat');
    expect(e.world.has('c')).toBe(false);
    expect(said[0]).toMatch(/cheese/i);
  });

  it('offers the toaster its insert with what the player carries, and the insert takes it out of their hands', () => {
    const e = world(thing('c', 'cheese', [2, 0, 5]), thing('t', 'toaster', [0, 0.9, 4]));
    e.world.player.pos = [0, 0, 5];
    e.hold('c');
    run(e, 0.1);
    const ins = queryOffers(e, 'player', { target: 't' }).find((o) => o.verb === 'insert')!;
    expect(ins).toMatchObject({ ok: true, roles: { self: 't', item: 'c' } });
    // holding something, the pick-up offer on the carried thing itself says it is held
    expect(queryOffers(e, 'player', { target: 'c' }).find((o) => o.verb === 'pick_up')?.ok).toBe(false);
    const s = e.open(undefined, 'put the cheese in the toaster');
    e.append(s, { op: 'call', verb: 'insert', roles: ins.roles });
    e.seal(s);
    settle(e);
    run(e, 0.5);
    // a wedge does not fit: one slice of it goes in (§2.7), and the rest stays in their hands
    expect(e.world.list().filter((x) => x.parent === 't').map((x) => x.word)).toEqual([expect.stringMatching(/cheese/)]);
    expect(e.world.player.held).toBe('c');
    // a slice they carry goes in whole and leaves their hands
    e.release('drop');
    const slice = e.world.list().find((x) => x.parent === 't')!;
    e.hold(slice.id);
    run(e, 0.1);
    expect(e.world.player.held).toBe(slice.id);
    const again = queryOffers(e, 'player', { target: 't' }).find((o) => o.verb === 'insert' && o.ok)!;
    const s2 = e.open(undefined, 'put it back in');
    e.append(s2, { op: 'call', verb: 'insert', roles: again.roles });
    e.seal(s2);
    settle(e);
    expect(e.world.get(slice.id)!.parent).toBe('t');
    expect(e.world.player.held).toBeUndefined();
  });

  it('replays the same: hold and release are logged inputs', () => {
    const start = () => world(thing('c', 'cheese', [2, 0, 5]), thing('t', 'table', [0, 0, 3]));
    const e = start();
    const w0 = e.snapshot();
    e.startLog(new CommandLog());
    e.world.player.pos = [0, 0, 5];
    run(e, 0.2);
    e.hold('c');
    run(e, 0.5);
    e.world.player.pos = [0.5, 0, 4.5];
    run(e, 0.3);
    e.release('place', 't');
    run(e, 2);
    const again = replay(w0, e.log!, { idle: false });
    expect(again.world.get('c')!.parent).toBe('t');
    expect(again.world.get('c')!.pos).toEqual(e.world.get('c')!.pos);
  });
});
