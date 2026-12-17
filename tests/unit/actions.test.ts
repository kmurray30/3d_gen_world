/**
 * Actions people ask for that used to fail (design §1.10 "As built: blows, parts that come off, whirling"): a
 * code-drawn body part coming off as a thing of its own (a head, an arm, a wheel), a body knocked out by losing its
 * head, a snake and other long light creatures picked up, a held thing whirled round over the head, a blow with a
 * held tool, and the validator reading the part references the model writes loosely.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Engine, STEP_S } from '../../src/shared/engine/index';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { labEngine } from '../../src/shared/engine/lab';
import { queryOffers, tooBigToHold } from '../../src/shared/engine/offers';
import { whirlAngle, KNOCKED_TILT } from '../../src/shared/engine/tasks';
import { LIBRARY } from '../../src/shared/program/library';
import { canLift } from '../../src/shared/program/rel';
import { figureProps, propsOf } from '../../src/shared/props/figureProps';
import type { Step2 } from '../../src/shared/program/schema';
import type { World } from '../../src/shared/types';
import { mockScript } from '../../src/server/llm/mock-scripts';
import { CommandValidator, kindRef } from '../../src/server/llm/validate';
import { buildSystemPrompt } from '../../src/server/llm/prompt';
import { Vocab } from '../../src/server/vocab';
import { compactWorld } from '../../src/client/net/api';
import { restLift } from '../../src/client/render/figure/view';
import { thing, warnings } from './program-helpers';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { anchorByName } from '../../src/shared/figure/anchors';
import { anchorWorld } from '../../src/shared/figure/pose';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));

/** An engine on the fixed step with the whole library, idle life off. */
function cast(...things: ReturnType<typeof thing>[]): Engine {
  return labEngine(things, { programs: LIBRARY });
}

/** Stream v2 steps as a typed command does, and run until it is over (and `more` seconds after). */
function command(e: Engine, steps: Step2[], more = 0): void {
  const s = e.open(undefined, 'test');
  for (const st of steps) e.append(s, st);
  e.seal(s);
  for (let t = 0; e.busy && t < 40; t += STEP_S) e.step();
  for (let t = 0; t < more; t += STEP_S) e.step();
}

/** What the server would stream for a command answered by the mock LLM, validated against the client's world. */
async function served(e: Engine, text: string): Promise<{ steps: Step2[]; errors: string[] }> {
  const context = compactWorld(e, undefined, 40);
  const v = new CommandValidator(vocab, context, undefined, text);
  const steps: Step2[] = [];
  const errors: string[] = [];
  for (const raw of mockScript(text, context)) {
    const got = await v.handle(raw);
    errors.push(...got.errors);
    if (got.step) steps.push(got.step);
  }
  return { steps, errors };
}

describe('a body part comes off', () => {
  it("knocks a head off: the head is a thing of its own, the body is dead and lies there, and it's picked up", () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]), thing('woman_1', 'woman', [1.5, 0, 1]));
    const w = warnings(e);
    command(e, [{ op: 'detach', id: 'man_1', part: 'man_1%head', ref: 'head' }], 2);
    const man = e.world.get('man_1')!;
    const head = e.world.list().find((x) => x.state.piece_of === 'man_1')!;
    expect(head).toBeTruthy();
    expect(head.word).toBe('man#head');
    expect(man.state.off_head).toBe(true);
    expect(man.state.dead).toBe(true);
    expect(man.state.knocked_out).toBeUndefined();
    expect(man.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    // it fell to the ground, and it is no longer alive: a thing a woman can pick up
    expect(head.parent).toBeUndefined();
    expect(head.pos[1]).toBeCloseTo(e.world.ground(head.pos[0], head.pos[2]), 3);
    expect(e.props(head)?.flags).toContain('holdable');
    expect(e.props(head)?.flags).not.toContain('alive');
    expect(canLift(e, e.world.get('woman_1')!, head)).toBe(true);
    command(e, [{ op: 'call', verb: 'pick_up', roles: { self: 'woman_1', item: head.id } }]);
    expect(head.parent).toBe('woman_1');
    // idle life leaves a dead body where it lies
    e.idle.enabled = true;
    const at = [...man.pos];
    for (let i = 0; i < 30 * 30; i++) e.step();
    expect(man.pos).toEqual(at);
    expect(man.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    expect(w.codes()).toEqual([]);
  });

  it('a head knocked off falls past the knight who stands by, to the ground', async () => {
    // the head pops out toward the player, behind the knight who struck (solid, as things spawned in a world are)
    const e = cast(thing('knight_1', 'knight', [-2, 0, -4], { solid: true }), thing('man_1', 'man', [1, 0, -4], { solid: true }), thing('sword_1', 'sword', [-1, 0, -3]));
    e.world.player.pos = [-8, 0, -4];
    const lands: Array<string | undefined> = [];
    e.on((ev) => {
      if (ev.type === 'land' && ev.id === 'man_1_head') lands.push(ev.on);
    });
    const { steps } = await served(e, "the knight cuts off the man's head with the sword");
    command(e, steps, 2);
    const head = e.world.get('man_1_head')!;
    expect(lands).toEqual([undefined]);
    expect(head.parent).toBeUndefined();
    expect(head.pos[1]).toBeCloseTo(0, 3);
  });

  it('draws a knocked-out body lying on the ground, not across the air at half its height', () => {
    const man = thing('man_1', 'man', [0, 0, 0]);
    expect(restLift(man, 1.78, 0.25)).toBeCloseTo(0.89, 5);
    man.tilt = KNOCKED_TILT;
    expect(restLift(man, 1.78, 0.25)).toBeLessThan(0.35);
    // a kettle tipped in a hand turns about its middle as before
    expect(restLift({ ...man, parent: 'woman_1' }, 1.78, 0.25)).toBeCloseTo(0.89, 5);
  });

  it('puts the head back on: the body stays dead until it is brought back to life', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]));
    command(e, [{ op: 'detach', id: 'man_1', part: 'man_1%head', ref: 'head' }], 1);
    const head = e.world.list().find((x) => x.state.piece_of === 'man_1')!;
    // not without its head
    command(e, [{ op: 'set', id: 'man_1', state: { dead: false } }], 1);
    expect(e.world.get('man_1')!.state.dead).toBe(true);
    command(e, [{ op: 'reattach', id: head.id }], 1);
    const man = e.world.get('man_1')!;
    expect(e.world.has(head.id)).toBe(false);
    expect(man.state.off_head).toBeUndefined();
    expect(man.state.dead).toBe(true);
    expect(man.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    command(e, [{ op: 'set', id: 'man_1', state: { dead: false } }], 1);
    expect(man.state.dead).toBe(false);
    expect(man.tilt).toBeCloseTo(0, 5);
  });

  it('takes off an arm, a dog its tail and a car a wheel the same way; only a head kills', () => {
    const e = cast(thing('robot_1', 'robot', [0, 0, 0]), thing('dog_1', 'dog', [2, 0, 0]), thing('car_1', 'car', [-4, 0, 0]));
    command(e, [
      { op: 'detach', id: 'robot_1', part: 'robot_1%upper_arm:r', ref: 'arm' },
      { op: 'detach', id: 'dog_1', part: 'dog_1%tail', ref: 'tail' },
      { op: 'detach', id: 'car_1', part: 'car_1.wheelL', ref: 'wheel' },
    ]);
    for (const id of ['robot_1', 'dog_1', 'car_1']) {
      const piece = e.world.list().find((x) => x.state.piece_of === id);
      expect(piece, id).toBeTruthy();
      expect(e.world.get(id)!.state.knocked_out).toBeUndefined();
      expect(e.world.get(id)!.state.dead).toBeUndefined();
    }
  });

  it('knocks out and brings round with set state knocked_out', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]));
    command(e, [{ op: 'set', id: 'man_1', state: { knocked_out: true } }]);
    expect(e.world.get('man_1')!.tilt).toBeCloseTo(KNOCKED_TILT, 5);
    expect(queryOffers(e, 'man_1').every((o) => !o.ok)).toBe(true);
    command(e, [{ op: 'set', id: 'man_1', state: { knocked_out: false } }]);
    expect(e.world.get('man_1')!.tilt).toBeCloseTo(0, 5);
  });
});

describe('picking up long, light and living things', () => {
  it('holds by girth, not length: a snake, a spear and a broom are held; a big box is not', () => {
    // a man 1.78 m tall
    expect(tooBigToHold([0.44, 0.88, 1.63], 1.78)).toBe(false);
    expect(tooBigToHold([0.34, 0.34, 2.3], 1.78)).toBe(false);
    expect(tooBigToHold([0.9, 1.05, 1.8], 1.78)).toBe(true);
    expect(tooBigToHold([0.3, 0.3, 3.2], 1.78)).toBe(true);
    for (const w of ['snake', 'cat', 'dog', 'baby', 'spear', 'broom', 'stick', 'axe', 'lasso', 'flag']) expect(figureProps(w)?.flags, w).toContain('holdable');
    // people are not picked up like things, nor a horse
    for (const w of ['man', 'girl', 'horse', 'cow']) expect(figureProps(w)?.flags, w).not.toContain('holdable');
    // a tool weighs what it does, not what its drawing's volume of metal would
    expect(figureProps('axe')!.mass!).toBeLessThan(5);
    // a piece of a creature weighs its share of the creature
    expect(propsOf('man#head')!.mass!).toBeLessThan(0.2 * figureProps('man')!.mass!);
  });

  it('a man picks up a snake: offered, and it ends in his arms', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]), thing('snake_1', 'snake', [1.5, 0, 0]));
    const offer = queryOffers(e, 'man_1', { target: 'snake_1', verbs: ['pick_up'] })[0];
    expect(offer).toMatchObject({ ok: true, verb: 'pick_up' });
    command(e, [{ op: 'call', verb: 'pick_up', roles: { self: 'man_1', item: 'snake_1' } }]);
    expect(e.world.get('snake_1')!.parent).toBe('man_1');
  });

  it('a dog too heavy for a boy is still too heavy', () => {
    const e = cast(thing('boy_1', 'boy', [0, 0, 0]), thing('dog_1', 'dog', [1.5, 0, 0]));
    expect(queryOffers(e, 'boy_1', { target: 'dog_1', verbs: ['pick_up'] })[0]).toMatchObject({ ok: false, why: 'too_heavy' });
  });
});

describe('whirl and strike', () => {
  it('whirls at a steady speed all the way round, back where it began', () => {
    for (const n of [1, 4]) {
      expect(whirlAngle(0, n)).toBe(0);
      expect(whirlAngle(1, n)).toBeCloseTo(360 * n, 6);
      let last = -1;
      for (let k = 0; k <= 1.0001; k += 0.01) {
        const a = whirlAngle(Math.min(1, k), n);
        expect(a).toBeGreaterThanOrEqual(last);
        last = a;
      }
    }
  });

  it('the man picks up the snake and whirls it round over his head in his right hand', () => {
    const e = cast(thing('man_1', 'man', [0, 0, 0]), thing('snake_1', 'snake', [1.5, 0, 0]));
    const w = warnings(e);
    const s = e.open(undefined, 'whirl');
    e.append(s, { op: 'call', verb: 'whirl', roles: { self: 'man_1', item: 'snake_1' } });
    e.seal(s);
    let most = 0;
    let handUp = false;
    for (let t = 0; e.busy && t < 20; t += STEP_S) {
      e.step();
      const a = e.world.transient.get('snake_1')?.whirl ?? 0;
      most = Math.max(most, a);
      // while it whirls, the snake is in his right hand, raised to the top of his head (1.78 m tall)
      if (a > 0) {
        expect(e.world.get('snake_1')!.anchor).toBe('@handR');
        const man = e.world.get('man_1')!;
        const fig = figureOfEntity(man)!;
        handUp ||= anchorWorld(man, fig, anchorByName(fig, 'handR')!).at[1] > 1.65;
      }
    }
    expect(most).toBeGreaterThan(360 * 3.5);
    expect(handUp).toBe(true);
    expect(e.world.transient.get('snake_1')?.whirl).toBeUndefined();
    expect(e.world.get('snake_1')!.parent).toBe('man_1');
    expect(w.codes().filter((c) => c !== 'UNREACHABLE')).toEqual([]);
  });

  it('a free thing whirled turns on the spot and ends facing as it began', () => {
    const e = cast(thing('lasso_1', 'lasso', [0, 0, 0], { yaw: 30 }));
    command(e, [{ op: 'anim', id: 'lasso_1', name: 'whirl', times: 2 }]);
    expect(e.world.get('lasso_1')!.yaw).toBe(30);
  });

  it('the knight strikes the man with a sword: picks it up, walks up and swings', () => {
    const e = cast(thing('knight_1', 'knight', [-2, 0, 0]), thing('man_1', 'man', [1, 0, 0]), thing('sword_1', 'sword', [-1, 0, 1.5]));
    command(e, [{ op: 'call', verb: 'strike', roles: { self: 'knight_1', target: 'man_1', tool: 'sword_1' } }]);
    const knight = e.world.get('knight_1')!;
    expect(e.world.get('sword_1')!.parent).toBe('knight_1');
    expect(e.world.get('sword_1')!.anchor).toBe('@handR');
    // beside the man now
    const d = Math.hypot(knight.pos[0] - 1, knight.pos[2]);
    expect(d).toBeLessThan(1.6);
    expect(e.world.get('man_1')!.state.knocked_out).toBeUndefined();
  });
});

describe('typed commands (the mock LLM, validated as the server does)', () => {
  it("the knight cuts off the man's head with the sword", async () => {
    const e = cast(thing('knight_1', 'knight', [-2, 0, -4]), thing('man_1', 'man', [1, 0, -4]), thing('sword_1', 'sword', [-1, 0, -3]));
    e.world.player.pos = [0, 0, 2];
    const { steps, errors } = await served(e, "the knight cuts off the man's head with the sword");
    expect(errors).toEqual([]);
    expect(steps.map((s) => s.op)).toEqual(['call', 'detach']);
    command(e, steps, 2);
    expect(e.world.get('man_1')!.state.dead).toBe(true);
    expect(e.world.get('man_1_head')?.word).toBe('man#head');
  });

  it('the man picks up the snake and swings it around his head', async () => {
    const e = cast(thing('man_1', 'man', [0, 0, -4]), thing('snake_1', 'snake', [1.5, 0, -4]));
    e.world.player.pos = [0, 0, 2];
    const { steps, errors } = await served(e, 'the man picks up the snake and swings it around his head');
    expect(errors).toEqual([]);
    expect(steps[0]).toEqual({ op: 'call', verb: 'whirl', roles: { self: 'man_1', item: 'snake_1' } });
    command(e, steps);
    expect(e.world.get('snake_1')!.parent).toBe('man_1');
  });

  it('the woman hits the man with the stick', async () => {
    const e = cast(thing('man_1', 'man', [0, 0, -4]), thing('woman_1', 'woman', [2, 0, -4]), thing('stick_1', 'stick', [1, 0, -3]));
    const { steps, errors } = await served(e, 'the woman hits the man with the stick');
    expect(errors).toEqual([]);
    expect(steps[0]).toEqual({ op: 'call', verb: 'strike', roles: { self: 'woman_1', target: 'man_1', tool: 'stick_1' } });
    command(e, steps);
    expect(e.world.get('stick_1')!.parent).toBe('woman_1');
  });

  it('replays a beheading and a whirl to the same digest', async () => {
    const world: World = {
      slug: 'actions',
      rev: 1,
      player: { pos: [0, 0, 2], yaw: 0, pitch: 0 },
      entities: [thing('knight_1', 'knight', [-2, 0, -4]), thing('man_1', 'man', [1, 0, -4]), thing('sword_1', 'sword', [-1, 0, -3]), thing('woman_1', 'woman', [4, 0, -4]), thing('snake_1', 'snake', [5, 0, -3])],
      createdAt: 0,
      seed: 5,
    };
    // as the game runs it: idle life on (a dead man stays down)
    const live = new Engine(structuredClone(world));
    live.fixedStep = true;
    live.startLog(new CommandLog());
    for (const text of ["the knight cuts off the man's head with the sword", 'the woman picks up the snake and swings it around her head']) {
      const { steps } = await served(live, text);
      const s = live.open(undefined, text);
      for (const st of steps) live.append(s, st);
      live.seal(s);
      for (let i = 0; i < 30 * 12; i++) live.step();
    }
    const want = digest(live.world);
    const again = replay(structuredClone(world), live.log!);
    expect(digest(again.world)).toBe(want);
    expect(again.world.get('man_1')!.state.dead).toBe(true);
    expect(again.world.get('snake_1')!.parent).toBe('woman_1');
  });
});

describe('the validator and the prompt', () => {
  it('reads part references written loosely', () => {
    expect(kindRef('baby_36%armR')).toBe('baby_36%upper_arm:r');
    expect(kindRef('man_1%arm_l')).toBe('man_1%upper_arm:l');
    expect(kindRef('man_1%legL')).toBe('man_1%thigh:l');
    expect(kindRef('dog_1%paw')).toBe('dog_1%foot');
    expect(kindRef('man_1%Head')).toBe('man_1%head');
    // fine as written
    expect(kindRef('man_1%head')).toBeNull();
    expect(kindRef('car_1%wheel:l')).toBeNull();
    expect(kindRef('dog_1%tail.grip')).toBeNull();
  });

  it('keeps a pose on an arm written armR, and a detach of a head', async () => {
    const e = cast(thing('baby_1', 'baby', [0, 0, -3]), thing('man_1', 'man', [1, 0, -3]));
    const v = new CommandValidator(vocab, compactWorld(e, undefined, 40), undefined, 'x');
    const pose = await v.handle({ op: 'pose', id: 'baby_1', part: 'baby_1%armR', rot: [0, 0, 150], dur: 0.3 });
    expect(pose.errors).toEqual([]);
    expect(pose.step).toMatchObject({ op: 'pose', part: 'baby_1%upper_arm:r' });
    const off = await v.handle({ op: 'detach', id: 'man_1', part: 'man_1%head', ref: 'head' });
    expect(off.errors).toEqual([]);
    expect(off.step).toMatchObject({ op: 'detach', part: 'man_1%head', ref: 'man_1_head' });
    const strike = await v.handle({ op: 'call', verb: 'strike', roles: { self: 'man_1', target: 'baby_1' } });
    expect(strike.errors).toEqual([]);
  });

  it('teaches the model strike, whirl, parts that come off and knocked out', () => {
    const p = buildSystemPrompt(vocab);
    expect(p).toContain('whirl {self:');
    expect(p).toContain('strike {self:');
    expect(p).toContain('"man_1%head"');
    expect(p).toContain('knocked_out');
    expect(p).toContain('dead true');
    expect(p).toMatch(/slapstick/i);
  });
});
