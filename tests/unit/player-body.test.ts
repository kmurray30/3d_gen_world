/**
 * The player's body (engine/body.ts): "I pick up the cheese" gives the player a body where they stand that reaches
 * out and takes it from there (no walking over, the view never moved), then hands back with the cheese in their
 * hands; "I sit on the chair" puts them on it and keeps them seated until they move; a walk of their own can be
 * fought off where the body stands; and a replay of the log does it all the same.
 */
import { describe, expect, it } from 'vitest';
import type { Engine } from '../../src/shared/engine/index';
import type { Step2 } from '../../src/shared/program/schema';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { PLAYER_BODY, bodyRefs, bodySpecFor, boxRound, castPlayer, headroom, inBoxes, isPersonWord, partBoxes } from '../../src/shared/engine/body';
import type { Vec3 } from '../../src/shared/types';
import { getFigure } from '../../src/shared/figure/items';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { queryOffers } from '../../src/shared/engine/offers';
import { resolvePlayerCollisions } from '../../src/shared/engine/collide';
import { compactWorld } from '../../src/client/net/api';
import { run, settle, thing, warnings, world } from './program-helpers';

/** A typed command of these steps, as the client streams one. */
function command(e: Engine, text: string, ...steps: Step2[]): void {
  const s = e.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const st of steps) e.append(s, st);
  e.seal(s);
}

/** Steps until the player has their body back (at most `limit` seconds); the seconds it took. */
function untilFree(e: Engine, limit = 20): number {
  let t = 0;
  while (e.body && t < limit) {
    run(e, 0.1);
    t += 0.1;
  }
  return t;
}

const flat = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** The kitchen corner: cheese on a table, a chair, a ball, the player a few metres off looking at them; a stool
 *  far down the room. */
function kitchen(): Engine {
  const e = world(thing('c', 'cheese', [2, 0, 3]), thing('t', 'table', [2, 0, 2.4]), thing('ch', 'chair', [-2, 0, 3]), thing('b', 'ball', [0.5, 0, 5.5]), thing('far', 'stool', [0, 0, -9]));
  e.world.player.pos = [0, 0, 6];
  e.world.player.yaw = 0;
  return e;
}

describe('the player gets a body when a command makes them do something', () => {
  it('"I pick up the cheese": a body where they stand reaches for it from there, and hands back with the cheese held', () => {
    const e = kitchen();
    const w = warnings(e);
    command(e, 'i pick up the cheese', { op: 'call', verb: 'pick_up', roles: { self: 'player', item: 'c' } });
    const b = e.body!;
    expect(b).toMatchObject({ id: PLAYER_BODY, word: 'man', kind: 'human' });
    // where the player stood, facing where they looked (yaw 0 looks toward -z: the figure is turned half round)
    expect(flat(b.pos, [0, 0, 6])).toBeLessThan(1e-6);
    expect(Math.abs(b.yaw!)).toBeCloseTo(180, 3);
    expect(b.scale * b.heightM).toBeCloseTo(1.75, 2);
    // it does it from here: the player's walking is theirs, and nothing moves or turns them
    expect(e.rooted).toBe(true);
    expect(e.hijacked).toBe(false);
    // it reaches: a hand held out at some point, toward the cheese; the player never moves
    let reached = false;
    let inHand = false;
    for (let i = 0; i < 200 && e.body; i++) {
      run(e, 0.05);
      reached ||= (e.world.transient.get(PLAYER_BODY)?.ik?.w ?? 0) > 0.5;
      inHand ||= e.world.get('c')?.parent === PLAYER_BODY;
      expect(e.world.player.pos).toEqual([0, 0, 6]);
      expect(e.world.player.yaw).toBe(0);
      if (e.body) expect(flat(e.body.pos, [0, 0, 6])).toBeLessThan(1e-9);
    }
    expect(reached).toBe(true);
    expect(inHand).toBe(true);
    // handed back: no body, the cheese in the player's hands, the player where they stood
    expect(e.body).toBeUndefined();
    expect(e.world.has(PLAYER_BODY)).toBe(false);
    expect(e.world.player.held).toBe('c');
    expect(e.world.player.pos).toEqual([0, 0, 6]);
    run(e, 0.2);
    // it rides in front of them like anything they pick up
    expect(e.world.get('c')!.parent).toBeUndefined();
    expect(e.world.get('c')!.pos[1]).toBeGreaterThan(0.5);
    expect(w.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
  });

  it('"I sit on the chair": seated until they move, then up and handed back, still carrying what they carried', () => {
    const e = kitchen();
    expect(e.hold('b')).toBe(true);
    command(e, 'i sit on the chair', { op: 'call', verb: 'sit', roles: { self: 'player', target: 'ch' } });
    // what they carried is in the body's right hand
    expect(e.world.player.held).toBeUndefined();
    expect(e.world.get('b')).toMatchObject({ parent: PLAYER_BODY, anchor: '@handR' });
    settle(e);
    run(e, 3);
    // sat: the body stays, on the chair, the player with it, no command running
    expect(e.body?.parent).toBe('ch');
    expect(e.hijacked).toBe(false);
    expect(flat(e.world.player.pos, [-2, 0, 3])).toBeLessThan(0.5);
    // they move: it stands up, and they have their body back
    expect(e.free('stand')).toBe(true);
    expect(e.hijacked).toBe(true);
    expect(untilFree(e)).toBeLessThan(3);
    expect(e.world.player.held).toBe('b');
    expect(e.world.has('ch')).toBe(true);
    expect(flat(e.world.player.pos, [-2, 0, 3])).toBeLessThan(1.5);
    expect(e.world.player.pos[1]).toBeLessThan(0.05);
  });

  it('a walk of their own takes them along (never turning them); fighting it off stops it where the body stands', () => {
    const e = kitchen();
    e.world.player.yaw = 0.7;
    command(e, 'i walk to the stool', { op: 'move', id: 'player', to: { rel: 'near', of: 'far' }, style: 'walk' });
    run(e, 0.8);
    expect(e.rooted).toBe(false);
    expect(e.hijacked).toBe(true);
    const at = e.world.worldPos(e.body!);
    expect(flat(e.world.player.pos, at)).toBeLessThan(1e-6);
    expect(flat(at, [0, 0, 6])).toBeGreaterThan(0.5);
    expect(e.world.player.yaw).toBe(0.7);
    expect(e.free('struggle')).toBe(true);
    expect(e.body).toBeUndefined();
    expect(e.busy).toBe(false);
    expect(flat(e.world.player.pos, at)).toBeLessThan(1e-6);
    // nothing walks on
    run(e, 3);
    expect(flat(e.world.player.pos, at)).toBeLessThan(1e-6);
    expect(e.free('struggle')).toBe(false);
  });

  it('a walk up to something within reach is not walked: they do it from there', () => {
    const e = kitchen();
    command(e, 'i close in on the cheese', { op: 'move', id: 'player', to: { rel: 'near', of: 'c' }, style: 'walk' }, { op: 'anim', id: 'player', name: 'wave' } as Step2);
    for (let i = 0; i < 40; i++) {
      run(e, 0.1);
      expect(e.world.player.pos).toEqual([0, 0, 6]);
    }
  });

  it('keeps the player as themselves where a place, a face or a say names them, and makes no body for those', () => {
    const needs = () => false;
    const say: Step2 = { op: 'say', id: 'player', text: 'hi' };
    const come: Step2 = { op: 'move', id: 'dog_1', to: { rel: 'near', of: 'player' }, face: 'player' };
    expect(bodyRefs(say, false, needs)).toEqual({ step: say, acts: false });
    expect(bodyRefs(come, false, needs)).toEqual({ step: come, acts: false });
    // embodied, the same steps still name the player there
    expect(bodyRefs(come, true, needs).step).toEqual(come);
    const walk: Step2 = { op: 'move', id: 'player', to: { rel: 'near', of: 'dog_1' }, face: 'player' };
    expect(bodyRefs(walk, false, needs)).toEqual({ step: { op: 'move', id: PLAYER_BODY, to: { rel: 'near', of: 'dog_1' }, face: 'player' }, acts: true });
    const hold: Step2 = { op: 'attach', id: 'cup_1', to: 'player', where: 'player@hand:r' };
    expect(bodyRefs(hold, false, needs)).toEqual({ step: { op: 'attach', id: 'cup_1', to: PLAYER_BODY, where: `${PLAYER_BODY}@hand:r` }, acts: true });
    // a call's role makes a body when it needs one: self always, others when the verb's programs give them needs
    const fetch: Step2 = { op: 'call', verb: 'walk', roles: { self: 'dog_1', target: 'player' } };
    expect(bodyRefs(fetch, false, needs).acts).toBe(false);
    expect(bodyRefs(fetch, true, needs).step).toEqual({ op: 'call', verb: 'walk', roles: { self: 'dog_1', target: PLAYER_BODY } });
    expect(bodyRefs({ op: 'call', verb: 'hug', roles: { self: 'dog_1', other: 'player' } }, false, (v, r) => v === 'hug' && r === 'other').acts).toBe(true);
  });

  it('is the avatar when it is a code-drawn person, at its height; else a man', () => {
    expect(bodySpecFor('boy', 1.4)).toEqual({ word: 'boy', heightM: 1.4 });
    expect(bodySpecFor('zorblax', 1.5)).toEqual({ word: 'man', heightM: 1.5 });
    expect(bodySpecFor('dog', 0.6)).toEqual({ word: 'man', heightM: 0.6 });
    const e = kitchen();
    e.bodySpec = bodySpecFor('boy', 1.4);
    command(e, 'i wave', { op: 'call', verb: 'wave', roles: { self: 'player' } });
    expect(e.body?.word).toBe('boy');
    expect(e.body!.scale * e.body!.heightM).toBeCloseTo(1.4, 3);
  });

  it('is nothing the offers, the collisions or the world line see', () => {
    const e = kitchen();
    command(e, 'i sit on the chair', { op: 'call', verb: 'sit', roles: { self: 'player', target: 'ch' } });
    settle(e);
    expect(queryOffers(e, 'player', { radius: 20 }).some((o) => Object.values(o.roles).includes(PLAYER_BODY))).toBe(false);
    e.world.get(PLAYER_BODY)!.parent = undefined;
    expect(resolvePlayerCollisions(e.world, [...e.world.get(PLAYER_BODY)!.pos]).map((x) => x.id)).not.toContain(PLAYER_BODY);
    e.world.get(PLAYER_BODY)!.parent = 'ch';
    expect(compactWorld(e).entities.map((x) => x.id)).not.toContain(PLAYER_BODY);
  });
});

describe('the action buttons do what the player does themselves', () => {
  it('offers "Sit on chair" and "Eat toast", and pressing one gives the player a body to do it', () => {
    const e = world(thing('ch', 'chair', [1, 0, 4]), thing('t', 'toast', [-1, 0, 4]), thing('d', 'door', [3, 0, 3]));
    e.world.player.pos = [0, 0, 5];
    expect(planActions(e, 'ch').interact.label).toBe('Sit on chair');
    expect(planActions(e, 'd').interact.label).toBe('Open door');
    // toast is eaten out of the hand, not off the floor by looking at it (universal rule 18)
    expect(Object.values(planActions(e, 't')).map((a) => a.label)).not.toContain('Eat toast');
    const h = world(thing('t', 'toast', [-1, 0, 4]));
    h.world.player.pos = [0, 0, 5];
    h.hold('t');
    expect(planActions(h, null).use.label).toBe('Eat toast');
    const sit = planActions(e, 'ch').interact;
    expect(sit.run).toMatchObject({ kind: 'steps', text: 'i sit on the chair' });
    runAction(e, sit.run!);
    expect(e.body).toBeDefined();
    settle(e);
    expect(e.body?.parent).toBe('ch');
  });
});

describe('one of them: the player is never cloned', () => {
  /** Everyone in the world who is a person. */
  const people = (e: Engine) => e.world.list().filter((x) => isPersonWord(x.word));

  it('sat on the bunk bed, clicking it climbs the top bunk themselves: no boy who looks just like them', () => {
    const e = world(thing('bb', 'bunk bed', [0, 0, 3]));
    e.world.player.pos = [0, 0, 6];
    const w = warnings(e);
    runAction(e, planActions(e, 'bb').interact.run!);
    settle(e);
    expect(e.body?.parent).toBe('bb');
    // the bunk bed's act (a boy climbs to the top bunk) is the player's when they click it
    expect(e.poke('bb')).toBe(true);
    let most = 0;
    for (let i = 0; i < 100; i++) {
      run(e, 0.1);
      most = Math.max(most, people(e).length);
    }
    expect(most).toBe(1);
    expect(people(e)[0].id).toBe(PLAYER_BODY);
    expect(e.body).toMatchObject({ parent: 'bb', anchor: '@top' });
    expect(e.hijacked).toBe(false);
    // they walk off: up and handed back, nobody left on the bed
    expect(e.free('stand')).toBe(true);
    untilFree(e);
    expect(e.world.has(PLAYER_BODY)).toBe(false);
    expect(people(e)).toEqual([]);
    expect(w.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
  });

  it('a second command that wants a body while it has one uses that one, and it hands back once', () => {
    const e = kitchen();
    command(e, 'i sit on the chair', { op: 'call', verb: 'sit', roles: { self: 'player', target: 'ch' } });
    settle(e);
    command(e, 'i jump', { op: 'anim', id: 'player', name: 'jump' } as Step2);
    command(e, 'i sit on the chair', { op: 'call', verb: 'sit', roles: { self: 'player', target: 'ch' } });
    for (let i = 0; i < 60; i++) {
      run(e, 0.1);
      expect(e.world.list().filter((x) => x.id === PLAYER_BODY || x.word === 'man')).toHaveLength(1);
    }
    expect(e.body?.parent).toBe('ch');
    e.free('stand');
    untilFree(e);
    expect(e.world.list().filter((x) => x.word === 'man')).toEqual([]);
  });

  it('clicking the chair sits the player in it; an act of someone coming out of a door stays a stranger', () => {
    const e = kitchen();
    e.poke('ch');
    expect(e.body).toBeDefined();
    settle(e);
    expect(e.body?.parent).toBe('ch');
    expect(e.world.list().filter((x) => x.word === 'man')).toHaveLength(1);
    const chair = getFigure('chair')!.act!.v2!.click[0];
    // no walk over: they are put on it from where they stand
    expect(castPlayer(chair, 'ch', isPersonWord)?.[0]).toMatchObject({ op: 'attach', id: 'player', to: 'ch' });
    const door = { ...chair, steps: [{ op: 'operate', id: 'self', part: 'self.door', to: 'open' } as Step2, ...chair.steps] };
    expect(castPlayer(door, 'ch', isPersonWord)).toBeNull();
    const dog = { ...chair, steps: [{ ...chair.steps[0], word: 'dog' } as Step2, ...chair.steps.slice(1)] };
    expect(castPlayer(dog, 'ch', isPersonWord)).toBeNull();
  });

  it('replays a click the player acts out to the same digest, logging only the click', () => {
    const live = world(thing('bb', 'bunk bed', [0, 0, 3]));
    live.world.player.pos = [0, 0, 6];
    const w0 = live.snapshot();
    live.startLog(new CommandLog());
    live.poke('bb');
    run(live, 6);
    const log = live.log!;
    expect(log.entries.map((x) => x.type)).not.toContain('embody');
    const want = digest(live.world);
    expect(digest(replay(w0, log, { idle: false }).world)).toBe(want);
  });
});

describe('the room over a seat', () => {
  it('finds the top bunk over the bottom one, open sky over the top, and the space between the decks', () => {
    const e = world(thing('bb', 'bunk bed', [0, 0, 3]));
    const bb = e.world.get('bb')!;
    const at = e.world.worldPos(bb);
    const parts = partBoxes(bb, at);
    const over = headroom(parts, at[0], at[2], 0.7);
    expect(over).toBeGreaterThan(0.9);
    expect(over).toBeLessThan(1.6);
    expect(headroom(parts, at[0], at[2], 1.7)).toBe(Infinity);
    expect(headroom(parts, at[0] + 5, at[2], 0.7)).toBe(Infinity);
    // between the decks is in no part, but in the box round the bed
    const between: Vec3 = [at[0], (over + 0.6) / 2, at[2]];
    expect(inBoxes(parts, between, 0)).toBe(false);
    expect(inBoxes([boxRound(parts)], between)).toBe(true);
    expect(inBoxes([boxRound(parts)], [at[0], 1, at[2] + 3])).toBe(false);
  });
});

describe('a replay of a log with the body in it', () => {
  it('replays a walk, a struggle and a sit-and-stand to the same digest', () => {
    const live = kitchen();
    const w0 = live.snapshot();
    live.startLog(new CommandLog());
    command(live, 'i walk to the stool', { op: 'move', id: 'player', to: { rel: 'near', of: 'far' }, style: 'walk' });
    run(live, 1);
    // the player looks round while it walks (logged), then fights it off
    live.world.player.pitch = -0.3;
    run(live, 0.3);
    live.free('struggle');
    run(live, 0.5);
    command(live, 'i sit on the chair', { op: 'call', verb: 'sit', roles: { self: 'player', target: 'ch' } });
    settle(live);
    run(live, 1);
    live.free('stand');
    untilFree(live);
    command(live, 'i pick up the ball', { op: 'call', verb: 'pick_up', roles: { self: 'player', item: 'b' } });
    untilFree(live);
    run(live, 0.5);
    expect(live.world.player.held).toBe('b');
    const want = digest(live.world);
    const log = live.log!;
    expect(log.entries.filter((x) => x.type === 'embody')).toHaveLength(3);
    expect(log.entries.filter((x) => x.type === 'free').map((x) => (x as { how: string }).how)).toEqual(['struggle', 'stand']);
    const a = replay(w0, log, { idle: false });
    const b = replay(w0, CommandLog.from(JSON.parse(JSON.stringify(log))), { idle: false });
    expect(digest(a.world)).toBe(want);
    expect(digest(b.world)).toBe(want);
    expect(a.world.player.held).toBe('b');
    expect(a.world.player.pos).toEqual(live.world.player.pos);
    // without the struggle, the first walk runs on: just after it, the body is still walking
    const fewer = CommandLog.from(JSON.parse(JSON.stringify(log)));
    const at = fewer.entries.findIndex((x) => x.type === 'free');
    const until = fewer.entries[at].tick + 5;
    fewer.entries.splice(at, 1);
    const cut = replay(w0, log, { idle: false, until });
    const kept = replay(w0, fewer, { idle: false, until });
    expect(cut.world.has(PLAYER_BODY)).toBe(false);
    expect(kept.world.has(PLAYER_BODY)).toBe(true);
    expect(digest(kept.world)).not.toBe(digest(cut.world));
  });
});
