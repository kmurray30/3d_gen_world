/**
 * Sub-scripts (design §3.8): `if`, `each`, `use` and `call` run their steps as child scripts of the command. A child
 * never takes a thing from its own command; another command's claim makes the whole chain lose the thing. Calls
 * nest at most four deep and never cycle; an `each` runs at most eight members (§3.9). A `par`'s branches start in
 * the same tick (float up's rise and flap).
 */
import { describe, expect, it } from 'vitest';
import type { Program } from '../../src/shared/program/schema';
import { STEP_S } from '../../src/shared/engine/index';
import { extentsOf } from '../../src/shared/program/rel';
import { run, settle, thing, warnings, world } from './program-helpers';
import { FLOAT_UP, SIT } from './programs.fixtures';

const P = (verb: string, steps: string, roles = '{"self":{}}', cls = 'shared'): Program => JSON.parse(`{"v":2,"class":"${cls}","verb":"${verb}","roles":${roles},"steps":${steps}}`);

const says = (e: ReturnType<typeof world>): string[] => {
  const out: string[] = [];
  e.on((ev) => {
    if (ev.type === 'say') out.push(ev.text);
  });
  return out;
};

describe('child scripts and claims', () => {
  it('never makes a command lose a thing to its own child, however deep', () => {
    // the par's move and the move two ifs down both claim the man: the inner one takes over, and nobody loses him
    const prog = P(
      'drift',
      `[{"op":"par","do":[
         {"op":"move","id":"self","by":[{"v":1,"u":"h","of":"self"},0,0],"style":"walk","dur":2},
         {"op":"if","cond":{"has":"self","anchor":"head"},"then":[{"op":"wait","dur":0.3},{"op":"if","cond":{"has":"self","anchor":"hand:r"},"then":[
           {"op":"move","id":"self","by":[0,0,{"v":1,"u":"h","of":"self"}],"style":"walk","dur":0.5}]}]}]},
       {"op":"move","id":"self","by":[0,{"v":0.2,"u":"h","of":"self"},0],"style":"fly","dur":0.3},
       {"op":"say","id":"self","text":"done"}]`,
    );
    const e = world(thing('m', 'man'));
    const w = warnings(e);
    const said = says(e);
    const s = e.runProgram(prog, { self: 'm' })!;
    run(e, 0.5);
    expect(s.lost.size).toBe(0);
    settle(e);
    expect(said).toEqual(['done']);
    expect(s.lost.size).toBe(0);
    expect(w.all).toEqual([]);
    // the inner move ran (forward, +z), the outer one was cut short (x short of a whole height)
    const m = e.world.get('m')!;
    expect(m.pos[2]).toBeGreaterThan(1);
    expect(m.pos[0]).toBeLessThan(1);
  });

  it('loses a thing up the whole chain when another command takes it two ifs deep', () => {
    const prog = P(
      'wander',
      `[{"op":"if","cond":{"has":"self","anchor":"head"},"then":[{"op":"if","cond":{"has":"self","anchor":"hand:r"},"then":[
         {"op":"move","id":"self","by":[0,0,{"v":3,"u":"h","of":"self"}],"style":"walk","dur":3},
         {"op":"say","id":"self","text":"inner"}]}]},
       {"op":"say","id":"self","text":"outer"},
       {"op":"say","id":"other","text":"still here"}]`,
      '{"self":{},"other":{}}',
    );
    const e = world(thing('m', 'man'), thing('w', 'woman', [3, 0, 0]), thing('r', 'rock', [-6, 0, 0]));
    const said = says(e);
    const s = e.runProgram(prog, { self: 'm', other: 'w' })!;
    run(e, 0.5);
    const script = e.open(undefined, 'the man walks to the left');
    e.append(script, { op: 'move', id: 'm', to: { rel: 'near', of: 'r', height: 'ground' }, style: 'walk' });
    e.seal(script);
    settle(e);
    expect(s.lost.has('m')).toBe(true);
    // nothing more happens to the man in the program that lost him; the woman's step still runs
    expect(said).toEqual(['still here']);
    expect(e.world.get('m')!.pos[0]).toBeLessThan(-3);
  });

  it('ends a use and frees its seat when the seat is removed mid-approach', () => {
    const e = world(thing('s', 'sofa'), thing('m', 'man', [-5, 0, 5]));
    const w = warnings(e);
    const said = says(e);
    e.runProgram(SIT, { self: 'm', target: 's' });
    run(e, 0.3);
    expect(e.occupancy.entries()).toEqual(['s#seatR=m']);
    e.removeEntity('s');
    settle(e);
    expect(e.busy).toBe(false);
    expect(e.occupancy.entries()).toEqual([]);
    expect(e.world.get('m')!.parent).toBeUndefined();
    expect(said).toEqual([]);
    expect(w.codes().filter((c) => c !== 'STEP_SKIPPED' && c !== 'EMPTY')).toEqual([]);
  });

  it('counts commands as busy, not their child scripts', () => {
    const e = world(thing('s', 'sofa'), thing('m', 'man', [-3, 0, 3]));
    e.runProgram(SIT, { self: 'm', target: 's' });
    run(e, 0.3);
    expect(e.busy).toBe(true);
    expect(e.scheduler.scripts.size).toBe(1);
    settle(e);
    expect(e.busy).toBe(false);
  });
});

describe('call', () => {
  it('nests at most four calls deep (BUDGET_DEPTH)', () => {
    const e = world(thing('m', 'man'));
    for (let i = 0; i < 7; i++) {
      const next = i < 6 ? `,{"op":"call","verb":"d${i + 1}","roles":{"self":"self"}}` : '';
      e.programs.add(P(`d${i}`, `[{"op":"say","id":"self","text":"d${i}"}${next}]`));
    }
    const w = warnings(e);
    const said = says(e);
    e.runProgram(e.programs.candidates('d0')[0], { self: 'm' });
    settle(e);
    expect(said).toEqual(['d0', 'd1', 'd2', 'd3', 'd4']);
    expect(w.codes()).toEqual(['BUDGET_DEPTH']);
  });

  it('refuses a call that would cycle back into a running verb (BIND_FAILED)', () => {
    const e = world(thing('m', 'man'));
    e.programs.add(P('ping', `[{"op":"say","id":"self","text":"ping"},{"op":"call","verb":"pong","roles":{"self":"self"}}]`));
    e.programs.add(P('pong', `[{"op":"say","id":"self","text":"pong"},{"op":"call","verb":"ping","roles":{"self":"self"}},{"op":"say","id":"self","text":"back"}]`));
    const w = warnings(e);
    const said = says(e);
    e.runProgram(e.programs.candidates('ping')[0], { self: 'm' });
    settle(e);
    expect(said).toEqual(['ping', 'pong', 'back']);
    expect(w.all).toEqual([{ code: 'BIND_FAILED', msg: expect.stringMatching(/cycle/) }]);
  });

  it('passes a role hint and binds the called program to the roles it names', () => {
    // the slice is in the second slot: the hint says which slot the called program's primary pick takes
    const e = world(thing('m', 'man'), thing('t', 'toaster', [1, 0, 0]), thing('a', 'slice of bread', [1, 0, 0], { parent: 't', anchor: '@slot2' }));
    e.programs.add(P('poke_at', `[{"op":"pick","as":"s","from":"target@slot","by":"primary"},{"op":"anim","id":"s","name":"hop"},{"op":"say","id":"target","text":"boop"}]`, '{"self":{},"target":{"anchors":["slot"]}}'));
    const prog = P('caller', `[{"op":"call","verb":"poke_at","roles":{"self":"self","target":"thing.slot2"}}]`, '{"self":{},"thing":{}}');
    const w = warnings(e);
    const said = says(e);
    const hops: string[] = [];
    e.on((ev) => {
      // (the toaster's bounce as it says "boop" is its beat, tasks.ts)
      if (ev.type === 'anim' && ev.name === 'hop') hops.push(ev.id);
    });
    e.runProgram(prog, { self: 'm', thing: 't' });
    settle(e);
    expect(said).toEqual(['boop']);
    expect(hops).toEqual(['a']);
    expect(w.all).toEqual([]);
  });

  it('finds no program for an unknown verb, loudly, and carries on', () => {
    const e = world(thing('m', 'man'));
    const w = warnings(e);
    const said = says(e);
    e.runProgram(P('try', `[{"op":"call","verb":"juggle","roles":{"self":"self"}},{"op":"say","id":"self","text":"oh well"}]`), { self: 'm' });
    settle(e);
    expect(w.codes()).toEqual(['BIND_FAILED']);
    expect(said).toEqual(['oh well']);
  });
});

describe('each', () => {
  const EACH = P('grips', `[{"op":"each","in":"self@grip","as":"g","do":[{"op":"say","id":"self","text":"g"}]}]`);

  it('runs its steps once per member: a dresser\'s four grips', () => {
    const e = world(thing('d', 'dresser'));
    const w = warnings(e);
    const said = says(e);
    e.runProgram(EACH, { self: 'd' });
    settle(e);
    expect(said).toHaveLength(4);
    expect(w.all).toEqual([]);
  });

  it('runs at most eight members (BUDGET_STEPS): a microwave has eleven grips', () => {
    const e = world(thing('m', 'microwave'));
    const w = warnings(e);
    const said = says(e);
    e.runProgram(EACH, { self: 'm' });
    settle(e);
    expect(said).toHaveLength(8);
    expect(w.codes()).toEqual(['BUDGET_STEPS']);
  });

  it('binds each member under its name, in canonical order, so a later step can use it', () => {
    const e = world(thing('t', 'toaster'), thing('a', 'slice of bread', [0, 0, 0], { parent: 't', anchor: '@slot' }), thing('b', 'slice of bread', [0, 0, 0], { parent: 't', anchor: '@slot2' }));
    const hops: string[] = [];
    e.on((ev) => {
      if (ev.type === 'anim' && ev.name === 'hop') hops.push(ev.id);
    });
    e.runProgram(P('hop_all', `[{"op":"each","in":"self@slot","as":"s","do":[{"op":"anim","id":"s","name":"hop"}]}]`), { self: 't' });
    settle(e);
    expect(hops.sort()).toEqual(['a', 'b']);
  });
});

describe('if', () => {
  it('draws chance from the command\'s own stream: the same world and command draw the same', () => {
    const prog = P('coin', `[{"op":"if","cond":{"chance":0.5},"then":[{"op":"say","id":"self","text":"heads"}],"else":[{"op":"say","id":"self","text":"tails"}]},
      {"op":"if","cond":{"chance":0.5},"then":[{"op":"say","id":"self","text":"heads"}],"else":[{"op":"say","id":"self","text":"tails"}]}]`);
    const draws = [0, 1].map(() => {
      const e = world(thing('m', 'man'));
      const said = says(e);
      e.runProgram(prog, { self: 'm' }, { id: 'cmd_1' });
      settle(e);
      return said.join(' ');
    });
    expect(draws[0]).toBe(draws[1]);
    expect(draws[0].split(' ')).toHaveLength(2);
  });
});

describe('par: float up (§10 example 6, §9)', () => {
  it('rises 0.4 h in 1.2 s, flapping from the same tick on the fairy and the angel, bobbing at most 0.1 h', () => {
    for (const [w, clip] of [['fairy', 'flap'], ['angel', 'flap'], ['man', 'arms_up']] as const) {
      for (const k of [0.25, 1, 3]) {
        const e = world(thing('a', w, [0, 0, 0], { scale: k }));
        const h = extentsOf(e, { k: 'ent', id: 'a' })!.h;
        let tick = 0;
        const anims: Array<[number, string]> = [];
        e.on((ev) => {
          if (ev.type === 'anim' && ev.id === 'a') anims.push([tick, ev.name]);
        });
        e.runProgram(FLOAT_UP, { self: 'a' });
        const y0 = e.world.get('a')!.pos[1];
        let rise = -1, top = -1, bob = 0;
        for (tick = 1; tick < 300 && e.busy; tick++) {
          e.step();
          const y = e.world.get('a')!.pos[1];
          if (rise < 0 && y > y0 + 1e-6) rise = tick;
          if (top < 0 && y >= y0 + 0.4 * h - 1e-6) top = tick;
          bob = Math.max(bob, Math.abs(e.world.trans('a').ofs?.[1] ?? 0));
        }
        const at = `${w} at ${k}x`;
        expect(rise, at).toBe(1);
        // the rise is 1.2 s long (36 steps), give or take a step
        expect(Math.abs((top - rise + 1) * STEP_S - 1.2), at).toBeLessThanOrEqual(STEP_S + 1e-9);
        expect(anims[0], at).toEqual([rise, clip]);
        expect(bob, at).toBeLessThanOrEqual(0.1 * h);
        expect(e.world.get('a')!.pos[1], at).toBeCloseTo(y0, 6);
      }
    }
  });
});
