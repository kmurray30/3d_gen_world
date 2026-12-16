/**
 * The kernel (design §2.3, §2.4, §10 examples 1 and 10): the toaster's heat toasts and then burns, cheese melts,
 * fire spreads from a burning thing to what is beside it and not to stone, water puts a fire out within 0.5 s, the
 * game rules switch spread and the whole kernel off, and fire has no cap: 200 things alight at once spread and burn
 * out on the kernel's budgets without dropping work.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { INSERT, OPEN, TOAST } from '../../src/shared/program/library';
import { STEP_S, type Engine } from '../../src/shared/engine/index';
import { KERNEL_S } from '../../src/shared/sim/kernel';
import { shrinkOf } from '../../src/shared/sim/reactions';
import { entityProps } from '../../src/shared/props/figureProps';
import { AMBIENT_C, OIL_FUEL_S, SHRINK_SPENT, WAX_FUEL_S, restTemp } from '../../src/shared/sim/materials';
import { digest } from '../../src/shared/engine/digest';
import { demoWorld } from '../../src/shared/demo-world';
import { Engine as EngineClass } from '../../src/shared/engine/index';
import type { Entity } from '../../src/shared/types';
import { run, settle, thing, warnings, world } from './program-helpers';

/** Step until `pred` holds (at most `limit` s); the seconds it took, or null. */
function until(e: Engine, pred: () => boolean, limit = 30): number | null {
  for (let t = 0; t < limit; t += STEP_S) {
    if (pred()) return t;
    e.step();
  }
  return pred() ? limit : null;
}

function toasterWith(...slices: string[]): Engine {
  const e = world(thing('toaster_1', 'toaster'), ...slices.map((w, i) => thing(`item_${i + 1}`, w, [0.4 + 0.1 * i, 0, 0.2])));
  for (let i = 0; i < slices.length; i++) {
    e.runProgram(INSERT, { self: 'toaster_1', item: `item_${i + 1}` });
    settle(e);
  }
  return e;
}

describe('the toaster (§10 example 1)', () => {
  it('toasts a slice at about 2.8 s and burns it on the second click, not the first', () => {
    const e = toasterWith('slice of bread', 'slice of bread');
    const a = e.world.get('item_1')!;
    expect(a.parent).toBe('toaster_1');
    e.runProgram(TOAST, { self: 'toaster_1' });
    const toastAt = until(e, () => a.word === 'toast', 10)!;
    expect(toastAt).toBeGreaterThan(2.5);
    expect(toastAt).toBeLessThan(3.6);
    settle(e);
    expect(a.word).toBe('toast');
    expect(e.world.get('item_2')!.word).toBe('toast');
    expect(a.sim?.brown).toBeGreaterThan(0.7);
    expect(a.sim?.brown).toBeLessThan(0.9);
    expect(a.state.toasted).toBe(true);
    run(e, 5);
    e.runProgram(TOAST, { self: 'toaster_1' });
    const burntAt = until(e, () => a.word === 'burnt toast', 10)!;
    expect(burntAt).toBeGreaterThan(0.8);
    expect(burntAt).toBeLessThan(2.5);
    settle(e);
    expect(a.state.burnt).toBe(true);
    // still in its slot: it was bread when this heat began
    expect(a.parent).toBe('toaster_1');
  });

  it('heats one slice in either slot, and nothing with none', () => {
    for (const slot of ['slot', 'slot2']) {
      const e = world(thing('toaster_1', 'toaster'), thing('b', 'slice of bread', [0.4, 0, 0]));
      e.run([{ op: 'attach', id: 'b', to: 'toaster_1', where: `@${slot}` } as never]);
      settle(e);
      expect(e.world.get('b')!.anchor).toBe(`@${slot}`);
      e.runProgram(TOAST, { self: 'toaster_1' });
      settle(e);
      expect(e.world.get('b')!.word).toBe('toast');
    }
    const e = world(thing('toaster_1', 'toaster'));
    const w = warnings(e);
    e.runProgram(TOAST, { self: 'toaster_1' });
    settle(e);
    expect(w.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
    expect(e.world.get('toaster_1')!.sim).toBeUndefined();
  });

  it('a thing nothing in the table reacts to hops back out (inert), once', () => {
    const e = toasterWith('slice of bread');
    const a = e.world.get('item_1')!;
    e.runProgram(TOAST, { self: 'toaster_1' });
    settle(e);
    e.runProgram(TOAST, { self: 'toaster_1' });
    settle(e);
    expect(a.word).toBe('burnt toast');
    expect(a.parent).toBe('toaster_1');
    // a third heating: burnt toast cannot toast, melt or catch at 250 °C, so out it hops
    e.runProgram(TOAST, { self: 'toaster_1' });
    settle(e);
    expect(a.parent).toBeUndefined();
  });

  it('cheese melts in place: a slice in the slot is melted, and stays cheese', () => {
    const e = toasterWith('cheese');
    const slice = e.world.children('toaster_1')[0];
    expect(slice.word).toBe('cheese#slice');
    e.runProgram(TOAST, { self: 'toaster_1' });
    settle(e);
    expect(slice.state.melted).toBe(true);
    expect(slice.sim?.melt).toBe(1);
    expect(slice.word).toBe('cheese#slice');
  });

  it('melted cheese sticks in the slot and gums the toaster up; the next heating sets it alight and the toaster shorts', () => {
    const e = toasterWith('cheese');
    const slice = e.world.children('toaster_1')[0];
    e.runProgram(TOAST, { self: 'toaster_1' });
    // it smoulders while the heat is on, and stops once the toaster pops
    expect(until(e, () => slice.state.smouldering === true, 10)).not.toBeNull();
    settle(e);
    expect(slice.state.stuck).toBe(true);
    expect(slice.state.smouldering).toBe(false);
    expect(e.world.get('toaster_1')!.state.gunked).toBe(true);
    // nobody lifts it out: pick_up does not bind to a stuck thing
    expect(e.programs.choose(e, 'pick_up', { self: 'toaster_1', item: slice.id })).toBeNull();
    run(e, 3);
    e.runProgram(TOAST, { self: 'toaster_1' });
    expect(until(e, () => slice.state.on_fire === true, 8)).not.toBeNull();
    expect(slice.parent).toBe('toaster_1');
    expect(until(e, () => e.world.get('toaster_1')?.state.broken === true, 10)).not.toBeNull();
  });
});

describe('flames that burn on (candles and lanterns)', () => {
  it('a lit candle burns its wax down to a stub and goes out for good; a lantern runs dry', () => {
    const e = world(thing('candle_1', 'candle', [0, 0, 0]), thing('lantern_1', 'lantern', [3, 0, 0]));
    e.run([
      { op: 'set', id: 'candle_1', state: { on_fire: true } },
      { op: 'set', id: 'lantern_1', state: { on_fire: true } },
    ]);
    const candle = e.world.get('candle_1')!;
    const lantern = e.world.get('lantern_1')!;
    run(e, 60);
    expect(candle.sim?.used).toBeGreaterThan(0.12);
    expect(candle.sim?.used).toBeLessThan(0.25);
    expect(shrinkOf(candle, entityProps(candle))).toBeGreaterThan(0.1);
    expect(shrinkOf(lantern, entityProps(lantern))).toBe(0);
    expect(until(e, () => candle.state.on_fire !== true, WAX_FUEL_S)).not.toBeNull();
    expect(candle.state.spent).toBe(true);
    expect(shrinkOf(candle, entityProps(candle))).toBeCloseTo(SHRINK_SPENT, 2);
    expect(e.world.has('candle_1')).toBe(true);
    expect(until(e, () => lantern.state.on_fire !== true, OIL_FUEL_S)).not.toBeNull();
    expect(lantern.state.spent).toBe(true);
  });

  it('a lit candle knocked over spills its wax, and its loose flame sets the bench under it alight', () => {
    const e = world(thing('bench_1', 'bench', [0, 0, 0]), thing('candle_1', 'candle', [0.2, 0, 0]));
    e.run([{ op: 'set', id: 'candle_1', state: { on_fire: true } }]);
    run(e, 2);
    expect(e.world.get('bench_1')!.state.on_fire).not.toBe(true);
    e.run([{ op: 'anim', id: 'candle_1', name: 'fall_over' }]);
    expect(until(e, () => e.world.get('candle_1')?.state.spilled === true, 3)).not.toBeNull();
    expect(until(e, () => e.world.get('bench_1')?.state.on_fire === true, 30)).not.toBeNull();
  });
});

describe('people and heat', () => {
  it('a man beside a burning house gets out of the heat: he moves away, is never knocked out, and is not burned', () => {
    const e = new EngineClass(demoWorld('kernel-flee', () => null, () => null, 0));
    e.fixedStep = true;
    e.idle.enabled = false;
    const house = e.world.list().find((x) => x.word === 'house')!;
    const hp = e.world.worldPos(house);
    const r = ((house.structure!.bounds.w + house.structure!.bounds.d) / 4) * house.scale;
    e.world.add(thing('man_x', 'man', [hp[0] + r + 1.5, 0, hp[2]]));
    const said: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say' && ev.id === 'man_x') said.push(ev.text);
    });
    e.run([{ op: 'set', id: house.id, state: { on_fire: true } }]);
    const man = e.world.get('man_x')!;
    const d0 = Math.hypot(e.world.worldPos(man)[0] - hp[0], e.world.worldPos(man)[2] - hp[2]);
    run(e, 60);
    const p = e.world.worldPos(man);
    expect(Math.hypot(p[0] - hp[0], p[2] - hp[2])).toBeGreaterThan(d0 + 2);
    expect(said).toContain('Too hot!');
    expect(man.state.knocked_out).not.toBe(true);
    expect(man.state.burned).not.toBe(true);
  });

  it('someone asleep inside a burning house passes out from the smoke', () => {
    const e = new EngineClass(demoWorld('kernel-smoke', () => null, () => null, 0));
    e.fixedStep = true;
    e.idle.enabled = false;
    const house = e.world.list().find((x) => x.word === 'house')!;
    const hp = e.world.worldPos(house);
    e.world.add(thing('man_x', 'man', [hp[0], 0, hp[2]], { state: { asleep: true } }));
    e.run([{ op: 'set', id: house.id, state: { on_fire: true } }]);
    const man = e.world.get('man_x')!;
    const t = until(e, () => man.state.knocked_out === true, 40);
    expect(t).not.toBeNull();
    expect(t!).toBeGreaterThan(15);
  });
});

/** A burning wooden thing with neighbours at the given gaps from its edge (metres). */
function fireScene(neighbours: Array<[string, string, number]>): Engine {
  const things: Entity[] = [thing('bench_1', 'bench', [0, 0, 0])];
  for (const [id, word, x] of neighbours) things.push(thing(id, word, [x, 0, 0]));
  const e = world(...things);
  e.run([{ op: 'set', id: 'bench_1', state: { on_fire: true } }]);
  return e;
}

describe('fire and water (§10 example 10)', () => {
  it('paper beside a fire catches in seconds, wood later, stone never; burnt paper is ash', () => {
    const e = fireScene([
      ['paper_1', 'paper', 0.8],
      ['chair_1', 'chair', -1.2],
      ['rock_1', 'rock', 0, ],
    ]);
    e.world.get('rock_1')!.pos = [0, 0, 1.4];
    const paper = e.world.get('paper_1')!;
    const t = until(e, () => paper.state.on_fire === true, 20)!;
    expect(t).toBeGreaterThan(0.5);
    expect(t).toBeLessThan(8);
    expect(until(e, () => e.world.get('chair_1')?.state.on_fire === true, 30)).not.toBeNull();
    until(e, () => e.world.get('paper_1')?.word === 'ash', 20);
    expect(e.world.get('paper_1')?.word).toBe('ash');
    run(e, 10);
    expect(e.world.get('rock_1')!.state.on_fire).toBeUndefined();
  });

  it('a water spray puts a fire out within 0.5 s, with steam, and wet things do not catch', () => {
    const e = fireScene([['paper_1', 'paper', 1.2]]);
    run(e, 1);
    const seen: string[] = [];
    e.on((ev) => {
      if (ev.type === 'effect') seen.push(ev.name);
    });
    e.run([{ op: 'effect', name: 'water_spray', id: 'bench_1', dur: 2 }]);
    const t = until(e, () => e.world.get('bench_1')!.state.on_fire !== true, 2)!;
    expect(t).toBeLessThanOrEqual(0.5 + KERNEL_S + 1e-6);
    expect(seen).toContain('steam');
    // the spray soaked the paper beside it too: it does not catch while wet, even from a fresh fire
    expect(e.world.get('paper_1')!.sim?.wet).toBeGreaterThan(0.3);
    e.run([{ op: 'set', id: 'bench_1', state: { on_fire: true } }]);
    run(e, 3);
    expect(e.world.get('paper_1')!.state.on_fire).toBeUndefined();
  });

  it('the fire-spread rule off: a fire stays where it is; the kernel off: nothing at all', () => {
    const off = fireScene([['paper_1', 'paper', 0.6]]);
    off.world.rules.fireSpread = false;
    run(off, 10);
    expect(off.world.get('paper_1')!.state.on_fire).toBeUndefined();
    const toaster = toasterWith('slice of bread');
    toaster.world.rules.kernel = false;
    toaster.runProgram(TOAST, { self: 'toaster_1' });
    settle(toaster);
    expect(toaster.world.get('item_1')!.word).toBe('slice of bread');
  });

  it('the demo house burns, the tree beside it catches, and a bucket of water puts the house out', () => {
    const e = new EngineClass(demoWorld('kernel', () => null, () => null, 0));
    e.fixedStep = true;
    e.idle.enabled = false;
    const house = e.world.list().find((x) => x.word === 'house')!;
    const tree = e.world.list().find((x) => x.word === 'tree')!;
    expect(e.props(house)?.mat).toBe('wood');
    e.run([{ op: 'set', id: house.id, state: { on_fire: true } }]);
    expect(until(e, () => tree.state.on_fire === true, 30)).not.toBeNull();
    expect(house.sim?.char).toBeGreaterThan(0);
    e.run([{ op: 'effect', name: 'water_spray', id: house.id, dur: 1.5 }]);
    expect(until(e, () => house.state.on_fire !== true, 1)).not.toBeNull();
  });

  it('structures burn and open: a man opens the burning house door, and a burnt-out house stands, charred', () => {
    // the demo world as the server builds it, with door and window stickers: the door swings on a hinge
    const decals = (word: string) => (word === 'door' ? { file: 'door.webp', w: 261, h: 399 } : word === 'window' ? { file: 'window.webp', w: 312, h: 373 } : null);
    const e = new EngineClass(demoWorld('kernel-open', () => null, decals, 0));
    e.fixedStep = true;
    e.idle.enabled = false;
    const house = e.world.list().find((x) => x.word === 'house')!;
    const man = thing('man_9', 'man', [house.pos[0], 0, house.pos[2] + 5]);
    e.world.add(man);
    e.run([{ op: 'set', id: house.id, state: { on_fire: true } }]);
    run(e, 2);
    e.runProgram(OPEN, { self: 'man_9', target: house.id });
    settle(e, 20);
    expect(house.state.door_open).toBe(true);
    expect(house.state.on_fire).toBe(true);
    // left to burn, it burns through and stays standing, black, and never catches again
    until(e, () => house.state.burnt_out === true, 400);
    expect(house.state.burnt_out).toBe(true);
    expect(house.state.on_fire).toBe(false);
    expect(e.world.has(house.id)).toBe(true);
    expect(house.sim?.char).toBe(1);
  });

  it('the fire digest: the demo house fire gives the same world, twice', () => {
    const play = () => {
      const e = new EngineClass(demoWorld('kernel-digest', () => null, () => null, 0));
      e.fixedStep = true;
      e.idle.enabled = false;
      const house = e.world.list().find((x) => x.word === 'house')!;
      e.run([{ op: 'set', id: house.id, state: { on_fire: true } }]);
      run(e, 40);
      return digest(e.world);
    };
    expect(play()).toBe(play());
  });
});

describe('no cap on fire (decision 6)', () => {
  it('200 things alight at once burn through on the budgets, deferring work and dropping none', () => {
    const things: Entity[] = [];
    for (let i = 0; i < 200; i++) things.push(thing(`p_${String(i).padStart(3, '0')}`, 'paper', [(i % 20) * 0.5, 0, Math.floor(i / 20) * 0.5]));
    const e = world(...things);
    for (const t of things) e.run([{ op: 'set', id: t.id, state: { on_fire: true } }]);
    run(e, 0.5);
    expect(e.world.list().filter((x) => x.state.on_fire === true).length).toBe(200);
    // that many fires puts the kernel on its 5 Hz step (a rule of the world's state, so every client agrees)
    expect(e.kernel.dt).toBeCloseTo(2 * KERNEL_S);
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      run(e, KERNEL_S);
      worst = Math.max(worst, e.kernel.lastMs);
    }
    // every one burnt through to ash: none was skipped for being one too many
    expect(e.world.list().filter((x) => x.word === 'paper').length).toBe(0);
    expect(e.world.list().filter((x) => x.word === 'ash').length).toBe(200);
    expect(worst).toBeLessThan(50);
    run(e, 0.5);
    expect(e.kernel.dt).toBeCloseTo(KERNEL_S);
  });
});

describe('the kernel keeps its word (quality review)', () => {
  it('runs in id order: a world that saw its things spawn and one that loaded them agree', () => {
    // a dog exactly between two equal fires: which one it flees is a tie, broken by the order things are visited
    const things = [thing('t000', 'campfire', [-1.5, 0, 0]), thing('t001', 'dog', [0, 0, 0]), thing('t002', 'campfire', [1.5, 0, 0])];
    const spawned = world();
    for (const t of [...things].reverse()) spawned.world.add(structuredClone(t));
    const loaded = world(...things.map((t) => structuredClone(t)));
    for (const e of [spawned, loaded]) {
      e.run([{ op: 'set', id: 't000', state: { on_fire: true } }]);
      e.run([{ op: 'set', id: 't002', state: { on_fire: true } }]);
      run(e, 12);
    }
    expect(loaded.world.get('t001')!.pos[0]).not.toBe(0);
    expect(digest(spawned.world)).toBe(digest(loaded.world));
  });

  it('a word swap cut short (an undo cancels its script) does not freeze the thing out of the kernel', () => {
    const e = toasterWith('slice of bread');
    const bread = e.world.get('item_1')!;
    e.runProgram(TOAST, { self: 'toaster_1' });
    const swapping = (e.kernel as unknown as { swapping: Map<string, unknown> }).swapping;
    expect(until(e, () => swapping.size > 0, 10)).not.toBeNull();
    e.cancelAll();
    run(e, 3);
    e.runProgram(TOAST, { self: 'toaster_1' });
    expect(until(e, () => bread.word === 'toast' || bread.word === 'burnt toast', 10)).not.toBeNull();
  });

  it('a thing flagged hot rests at the air temperature when heat could hurt it (a person, glass, a candle)', () => {
    expect(restTemp({ flags: ['hot'], mat: 'metal' })).toBe(80);
    expect(restTemp({ flags: ['hot', 'alive'], mat: 'flesh' })).toBe(AMBIENT_C);
    expect(restTemp({ flags: ['hot', 'breakable'], mat: 'glass' })).toBe(AMBIENT_C);
    expect(restTemp({ flags: ['hot', 'meltable'], mat: 'wax' })).toBe(AMBIENT_C);
  });
});
