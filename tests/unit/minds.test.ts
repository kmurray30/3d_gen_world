/**
 * Placeholder minds (shared/mind; design §5 and "As built (fuzz, budgets and costs, minds)"): needs drift, NPCs pick
 * simple goals themselves through the same planner, below commands and goals; deterministic, saved and in the
 * digest; a soul can replace a mind through the same interface.
 */
import { describe, expect, it } from 'vitest';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import { labThing } from '../../src/shared/engine/lab';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { demoWorld } from '../../src/shared/demo-world';
import { LIBRARY } from '../../src/shared/program/library';
import { MIND_EVERY, traitsOf } from '../../src/shared/mind/system';
import type { Mind, MindSelf } from '../../src/shared/mind/types';
import type { Entity, Vec3, World } from '../../src/shared/types';
import type { Step2 } from '../../src/shared/program/schema';

function world(things: Entity[], player: Vec3 = [0, 1.6, 30]): World {
  return { slug: 'minds', rev: 1, player: { pos: player, yaw: 0, pitch: 0 }, entities: things, createdAt: 0, seed: 3 };
}

/** An engine with life on (minds and idle), recording its inputs. */
function live(w: World): { e: Engine; minds: Array<{ t: number; id: string; goal: string; target?: string }>; says: Array<{ id?: string; text: string }> } {
  const e = new Engine(w);
  e.fixedStep = true;
  e.startLog(new CommandLog());
  for (const p of LIBRARY) e.programs.add(p);
  const minds: Array<{ t: number; id: string; goal: string; target?: string }> = [];
  const says: Array<{ id?: string; text: string }> = [];
  e.on((ev: EngineEvent) => {
    if (ev.type === 'mind') minds.push({ t: e.time, id: ev.id, goal: ev.goal, ...(ev.target ? { target: ev.target } : {}) });
    if (ev.type === 'say') says.push({ id: ev.id, text: ev.text });
  });
  return { e, minds, says };
}

const run = (e: Engine, seconds: number) => {
  for (let i = 0; i < seconds * 30; i++) e.step();
};
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** Set a thing's needs before its mind is first asked. */
function needs(e: Engine, id: string, n: Partial<Record<'hunger' | 'tired' | 'bored' | 'social' | 'curious' | 'scared', number>>): void {
  Object.assign(e.minds.stateOf(e.world.get(id)!), { hunger: 0, tired: 0, bored: 0, social: 0, curious: 0, scared: 0, ...n });
}

describe('minds', () => {
  it('a hungry woman eats the apple near her, by herself', () => {
    const { e, minds } = live(world([labThing('woman_1', 'woman', [0, 0, 0]), labThing('apple_2', 'apple', [2, 0, 1])]));
    needs(e, 'woman_1', { hunger: 0.9 });
    run(e, 15);
    expect(minds.find((m) => m.goal === 'eat')).toMatchObject({ id: 'woman_1', target: 'apple_2' });
    expect(e.world.has('apple_2')).toBe(false);
    // eating served the need
    expect(e.world.minds.get('woman_1')!.hunger).toBeLessThan(0.3);
  });

  it('a tired man sits on the chair nearby', () => {
    const { e, minds } = live(world([labThing('man_1', 'man', [0, 0, 0]), labThing('chair_2', 'chair', [2.5, 0, 0])]));
    needs(e, 'man_1', { tired: 0.95 });
    run(e, 12);
    expect(minds.find((m) => m.goal === 'sit')).toMatchObject({ id: 'man_1', target: 'chair_2' });
    expect(e.world.get('man_1')!.parent).toBe('chair_2');
  });

  it('a seated man curious about something across the room gets up first (the planner), then walks over', () => {
    const { e, minds } = live(world([labThing('man_1', 'man', [0, 0, 0]), labThing('chair_2', 'chair', [1, 0, 0])]));
    needs(e, 'man_1', { tired: 0.95 });
    run(e, 10);
    expect(e.world.get('man_1')!.parent).toBe('chair_2');
    // a ball appears 7 m off: something new
    const s = e.open(undefined, 'a ball appears', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'spawn', ref: 'ball_9', word: 'ball', at: { rel: 'near', of: 'chair_2', dist: { v: 7, u: 'm' } } } as Step2);
    e.seal(s);
    run(e, 1);
    needs(e, 'man_1', { curious: 0.95, tired: 0.4, bored: 0.2 });
    run(e, 15);
    const go = minds.find((m) => m.goal === 'go');
    expect(go).toMatchObject({ id: 'man_1', target: 'ball_9' });
    const man = e.world.get('man_1')!;
    expect(man.parent).toBeUndefined();
    expect(flat(man.pos, e.world.get('ball_9')!.pos)).toBeLessThan(3);
  });

  it('greets the player who comes near, and a person beside it', () => {
    const { e, minds, says } = live(world([labThing('man_2', 'man', [0, 0, 0]), labThing('woman_1', 'woman', [6, 0, 6])], [0, 1.6, 2.5]));
    needs(e, 'man_2', { social: 0.95 });
    needs(e, 'woman_1', { social: 0.95 });
    run(e, 4);
    expect(minds.find((m) => m.id === 'man_2' && m.goal === 'greet')).toMatchObject({ target: 'player' });
    expect(says.some((s) => s.id === 'man_2' && /hello|hi|nice/i.test(s.text))).toBe(true);
    // the woman, far from anyone, greets nobody
    expect(minds.some((m) => m.id === 'woman_1' && m.goal === 'greet')).toBe(false);
  });

  it('flees a fire, crying out; the brave stay unless it is right by them', () => {
    expect(traitsOf(labThing('woman_1', 'woman')).bravery).toBeLessThan(0.7);
    expect(traitsOf(labThing('man_3', 'man')).bravery).toBeGreaterThanOrEqual(0.7);
    const { e, minds, says } = live(world([labThing('woman_1', 'woman', [0, 0, 0]), labThing('man_3', 'man', [-4, 0, 3]), labThing('crate_2', 'crate', [-2, 0, 1], { state: { on_fire: true }, effects: ['fire'] })]));
    const start = flat(e.world.get('woman_1')!.pos, e.world.get('crate_2')!.pos);
    run(e, 6);
    expect(minds.find((m) => m.id === 'woman_1')).toMatchObject({ goal: 'flee', target: 'crate_2' });
    expect(says).toContainEqual({ id: 'woman_1', text: 'Fire!' });
    expect(flat(e.world.get('woman_1')!.pos, e.world.get('crate_2')!.pos)).toBeGreaterThan(start + 2);
    expect(minds.some((m) => m.id === 'man_3' && m.goal === 'flee')).toBe(false);
  });

  it('a cat runs from a thing thrown its way', () => {
    expect(traitsOf(labThing('cat_2', 'cat')).bravery).toBeLessThan(0.7);
    const { e, minds } = live(world([labThing('cat_2', 'cat', [0, 0, 0]), labThing('ball_5', 'ball', [-6, 0, 0])]));
    const s = e.open(undefined, 'throw the ball', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'move', id: 'ball_5', to: { rel: 'near', of: 'cat_2' }, style: 'arc', dur: 1.2 } as Step2);
    e.seal(s);
    run(e, 3);
    expect(minds.find((m) => m.id === 'cat_2' && m.goal === 'flee')).toMatchObject({ target: 'ball_5' });
  });

  it("a player's command comes first: the mind leaves its thing alone, and stops its own intent", () => {
    const { e, minds } = live(world([labThing('man_1', 'man', [0, 0, 0]), labThing('apple_2', 'apple', [4, 0, 0]), labThing('chair_3', 'chair', [-4, 0, 2])]));
    needs(e, 'man_1', { hunger: 0.9 });
    run(e, 0.5);
    expect(e.minds.doing('man_1')).toBe('eat');
    // the player tells him to sit: his eating stops, he sits, and his mind starts nothing while the command runs
    const s = e.open(undefined, 'the man sits on the chair', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'call', verb: 'sit', roles: { self: 'man_1', target: 'chair_3' } } as Step2);
    e.seal(s);
    const before = minds.length;
    for (let i = 0; i < 30 * 8 && e.busy; i++) {
      e.step();
      // checked just after each mind step (the tick counts on after minds run)
      if ((e.tick - 1) % MIND_EVERY === 0) expect(e.minds.doing('man_1')).toBeUndefined();
    }
    expect(e.world.get('man_1')!.parent).toBe('chair_3');
    expect(minds.length).toBe(before);
    expect(e.world.has('apple_2')).toBe(true);
  });

  it('an agenda goal comes before a mind', () => {
    const { e } = live(world([labThing('man_1', 'man', [0, 0, 0]), labThing('apple_2', 'apple', [4, 0, 0])]));
    needs(e, 'man_1', { hunger: 0.9 });
    const s = e.open(undefined, 'the man dances every 3 seconds', { actor: 'player', verb: 'command' });
    e.append(s, { op: 'goal', id: 'man_1', every: 3, do: [{ op: 'call', verb: 'dance', roles: { self: 'man_1' } }] } as Step2);
    e.seal(s);
    for (let i = 0; i < 30 * 6; i++) {
      e.step();
      if (e.agenda.running('man_1')) expect(e.minds.doing('man_1')).toBeUndefined();
    }
  });

  it('is deterministic: needs are saved and in the digest, and a replay of the log decides the same', () => {
    const w = demoWorld('minds-det', () => null, () => null, 0);
    const a = live(w);
    run(a.e, 40);
    expect(a.minds.length).toBeGreaterThan(5);
    const b = live(w);
    run(b.e, 40);
    expect(b.minds).toEqual(a.minds);
    expect(digest(b.e.world)).toBe(digest(a.e.world));
    // in the digest
    const d = digest(a.e.world);
    const st = [...a.e.world.minds.values()][0];
    st.hunger += 0.01;
    expect(digest(a.e.world)).not.toBe(d);
    st.hunger -= 0.01;
    // saved and loaded
    const saved = a.e.world.toWorld();
    expect(Object.keys(saved.minds ?? {}).length).toBe(a.e.world.minds.size);
    expect(digest(new Engine(JSON.parse(JSON.stringify(saved))).world)).toBe(digest(saved));
    // replayed from the log
    const r = replay(w, a.e.log!);
    expect(digest(r.world)).toBe(digest(a.e.world));
  });

  it('a soul can take over a mind through the same interface', () => {
    const { e, minds, says } = live(world([labThing('man_1', 'man', [0, 0, 0])]));
    const asked: string[] = [];
    const soul: Mind = {
      name: 'soul',
      reflex: (_w, self: MindSelf) => {
        asked.push(self.e.id);
        return asked.length === 1 ? { goal: 'greet', steps: [{ op: 'say', id: self.e.id, text: 'I have a soul now.' }], urgency: 0.5 } : null;
      },
    };
    e.minds.setMind('man_1', soul);
    run(e, 2);
    expect(asked.length).toBeGreaterThan(3);
    expect(minds[0]).toMatchObject({ id: 'man_1', goal: 'greet' });
    expect(says).toContainEqual({ id: 'man_1', text: 'I have a soul now.' });
  });

  it('keeps a mind step cheap on the demo world', () => {
    const { e } = live(demoWorld('minds-perf', () => null, () => null, 0));
    run(e, 20);
    const times: number[] = [];
    for (let i = 0; i < 30 * 40; i++) {
      e.step();
      if ((e.tick - 1) % MIND_EVERY === 0) times.push(e.minds.lastMs);
    }
    times.sort((x, y) => x - y);
    // the median against §7.7's 0.4 ms, with room for a busy test machine
    expect(times[times.length >> 1]).toBeLessThan(1.5);
  });
});
