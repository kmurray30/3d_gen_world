/**
 * Streamed commands (design §3.10, §6.4, §9): typed commands' v2 steps, validated by the server against the world
 * line and bound by the client's `Engine.append` as one-step programs, run headless end to end. The mock provider's
 * scripts (MOCK_LLM=1) do the 1b definition of done on the Phase 1 demo world.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, STEP_S } from '../../src/shared/engine/index';
import { CommandValidator, type Validated } from '../../src/server/llm/validate';
import { StructureResolver } from '../../src/server/structures';
import { HeuristicClassifier } from '../../src/server/llm/classify';
import { Vocab } from '../../src/server/vocab';
import { mockScript } from '../../src/server/llm/mock-scripts';
import { StepStreamParser } from '../../src/server/llm/stream-parser';
import { createApp } from '../../src/server/app';
import { _callVerbs, buildSystemPrompt } from '../../src/server/llm/prompt';
import { LIBRARY } from '../../src/shared/program/library';
import { Db } from '../../src/server/db';
import { Ladder } from '../../src/server/gen/ladder';
import { MockProvider } from '../../src/server/llm/provider';
import { compactWorld } from '../../src/client/net/api';
import { demoWorld } from '../../src/shared/demo-world';
import { stepRefs } from '../../src/shared/program/bind';
import { eachStep, stepSites, walkStep } from '../../src/shared/program/streamed';
import { Step2Schema, type Step2 } from '../../src/shared/program/schema';
import { anchorWorld } from '../../src/shared/figure/pose';
import { topPoint } from '../../src/shared/engine/transform';
import { figureFor, getFigure } from '../../src/shared/figure/items';
import { anchorByName, partsOfKind } from '../../src/shared/figure/anchors';
import type { StreamEvent } from '../../src/shared/schema';
import type { Entity, Vec3, World } from '../../src/shared/types';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const structures = new StructureResolver(vocab, new HeuristicClassifier());

function thing(id: string, word: string, pos: Vec3 = [0, 0, 0], o: Partial<Entity> = {}): Entity {
  const f = getFigure(word)!;
  const kind = f.rig === 'biped' ? 'human' : f.rig === 'prop' ? 'object' : 'animal';
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind, solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0, ...o };
}

function engineOf(entities: Entity[], player: Vec3 = [0, 0, 6]): Engine {
  const w: World = { slug: 't', rev: 1, player: { pos: player, yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: 3 };
  const e = new Engine(w);
  e.fixedStep = true;
  e.idle.enabled = false;
  return e;
}

function settle(e: Engine, limit = 30, each?: () => void): void {
  for (let t = 0; e.busy && t < limit; t += STEP_S) {
    e.step();
    each?.();
  }
}

/** A typed command end to end: the world line the client sends, the server's validator, the client's append. */
async function command(e: Engine, steps: unknown[], text = 'a command'): Promise<{ errors: string[]; warns: string[]; steps: Step2[] }> {
  const v = new CommandValidator(vocab, compactWorld(e, undefined, 40), structures, text);
  const script = e.open(undefined, text, { actor: 'player', verb: 'command' });
  const out = { errors: [] as string[], warns: [] as string[], steps: [] as Step2[] };
  for (const raw of steps) {
    const r: Validated = await v.handle(raw);
    out.errors.push(...r.errors);
    out.warns.push(...r.warns);
    if (!r.step) continue;
    out.steps.push(r.step);
    e.append(script, r.step, r.res);
  }
  e.seal(script);
  return out;
}

/** What the server makes of steps against a world, without running them. */
async function validate(e: Engine, steps: unknown[]): Promise<{ errors: string[]; warns: string[]; steps: Step2[] }> {
  const v = new CommandValidator(vocab, compactWorld(e, undefined, 40), structures);
  const out = { errors: [] as string[], warns: [] as string[], steps: [] as Step2[] };
  for (const raw of steps) {
    const r = await v.handle(raw);
    out.errors.push(...r.errors);
    out.warns.push(...r.warns);
    if (r.step) out.steps.push(r.step);
  }
  return out;
}

const KITCHEN = () => [
  thing('toaster_1', 'toaster', [0, 0, 0]),
  thing('bread_1', 'slice of bread', [0, 0.2, 0], { parent: 'toaster_1', anchor: '@slot' }),
  thing('biplane_1', 'biplane', [12, 0, -6]),
  thing('dump_truck_1', 'dump truck', [-12, 0, -6]),
  thing('stool_1', 'stool', [3, 0, 2]),
  thing('chair_1', 'chair', [-3, 0, 2]),
  thing('tree_1', 'tree', [6, 0, -10]),
  thing('dog_1', 'dog', [-2, 0, 4]),
  thing('cat_1', 'cat', [2, 0, 4]),
  thing('declaration_of_independence_1', 'declaration of independence', [1, 0, 3]),
];

describe('the reference walker (§6.4)', () => {
  it('visits every reference the binder reads, through par, if, each, use and conditions', () => {
    const step = Step2Schema.parse({
      op: 'par',
      do: [
        { op: 'if', cond: { all: [{ free: 'a@slot' }, { fits: 'b', into: 'a@slot' }, { near: ['a', 'c'], within: { v: 2, u: 'm', of: 'c' } }] }, then: [{ op: 'attach', id: 'b', to: 'a', where: 'a@slot' }], else: [{ op: 'say', id: 'a', text: 'no' }] },
        { op: 'each', in: 'a@slot', as: 'x', do: [{ op: 'pose', id: 'x', part: 'x%hat', move: { to: 'c.handR', off: [0, { v: 0.1, u: 'h', of: 'x' }, 0] } }] },
        { op: 'use', id: 'c', at: 'a@seat', as: 's', for: 'b', do: [{ op: 'move', id: 'c', to: { anchor: 's', alt: ['a.top'] }, face: 'b' }], else: [{ op: 'reach', id: 'c', limb: 'handR', to: 'a@grip', bring: 'b', off: [0, { y: 'a.top' }, 0] }] },
        { op: 'pick', as: 'p', from: 'a@slot', by: 'nearest', to: 'c' },
        { op: 'operate', id: 'a', part: ['a@slider', 'a.lever'], to: 1 },
        { op: 'wait', dur: 1, until: { not: { held: 'b', by: 'c' } } },
        { op: 'effect', name: 'smoke', id: 'a', at: { rel: 'above', of: 'a', dist: { v: 1, u: 'h', of: 'a' } } },
        { op: 'emit', id: 'a', event: 'heat', at: 'a@slot' },
        { op: 'roll', id: 'b', by: { v: 2, u: 'm' }, to: { rel: 'front', of: 'c' } },
      ],
    });
    const fromBinder: string[] = [];
    eachStep(step, (s) => fromBinder.push(...stepRefs(s).map((u) => u.ref)));
    const fromWalker = stepSites(step).map((x) => x.ref);
    expect(fromWalker.sort()).toEqual(fromBinder.sort());
    // names are scoped: `x` in the each, `s` in the use, `p` after the pick; the if's branch is guarded by its tests
    const sites = stepSites(step);
    expect(sites.find((x) => x.ref === 'x%hat')!.site.names.has('x')).toBe(true);
    expect(sites.find((x) => x.ref === 's')!.site.names.has('s')).toBe(true);
    expect(sites.find((x) => x.ref === 'a@slider')!.site.names.has('p')).toBe(true);
    expect(sites.find((x) => x.site.op === 'attach' && x.ref === 'a@slot')!.site.guards).toContainEqual({ role: 'a', type: 'slot' });
  });

  it('maps a step without touching the one it was given', () => {
    const step: Step2 = { op: 'if', cond: { has: 'dog', kind: 'tail' }, then: [{ op: 'pose', id: 'dog', part: 'dog%tail', rot: [0, 30, 0] }] };
    const before = JSON.stringify(step);
    const out = walkStep(step, { ref: (r) => r.replace(/^dog/, 'dog_7') });
    expect(out).toEqual({ op: 'if', cond: { has: 'dog_7', kind: 'tail' }, then: [{ op: 'pose', id: 'dog_7', part: 'dog_7%tail', rot: [0, 30, 0] }] });
    expect(JSON.stringify(step)).toBe(before);
  });
});

describe('streamed commands (§3.10, §6.4, §9)', () => {
  it('an attach to toaster_1@slot with one slice already in takes the free slot', async () => {
    const e = engineOf(KITCHEN());
    const r = await command(e, [
      { op: 'spawn', ref: 'slice', word: 'slice of bread', at: { rel: 'near', of: 'toaster_1', dist: 'close' } },
      { op: 'attach', id: 'slice', to: 'toaster_1', where: 'toaster_1@slot' },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.steps[1]).toEqual({ op: 'attach', id: 'slice_1', to: 'toaster_1', where: 'toaster_1@slot' });
    settle(e);
    expect(e.world.get('slice_1')).toMatchObject({ parent: 'toaster_1', anchor: '@slot2' });
    expect(e.world.get('bread_1')).toMatchObject({ parent: 'toaster_1', anchor: '@slot' });
  });

  it('operate biplane_1.spinner starts the propeller and operate dump_truck_1.bed tips the bed', async () => {
    const e = engineOf(KITCHEN());
    const r = await command(e, [
      { op: 'operate', id: 'biplane_1', part: 'biplane_1.spinner', to: 1 },
      { op: 'operate', id: 'dump_truck_1', part: 'dump_truck_1.bed', to: 1, dur: 0.6 },
    ]);
    expect(r.errors).toEqual([]);
    settle(e);
    const plane = e.world.get('biplane_1')!;
    expect(plane.state.op_propeller).toBe(true);
    expect(plane.pose?.propeller?.w).toBeDefined();
    const truck = e.world.get('dump_truck_1')!;
    expect(truck.state.op_bed).toBe(true);
    expect(Math.max(...(truck.pose?.bed?.r ?? [0]).map(Math.abs))).toBeGreaterThan(10);
  });

  it('operate stool_1.seat spins the seat part, and a move to tree_1.top goes to the derived top', async () => {
    const e = engineOf(KITCHEN());
    const r = await command(e, [
      { op: 'operate', id: 'stool_1', part: 'stool_1.seat', to: 1 },
      { op: 'move', id: 'cat_1', to: { anchor: 'tree_1.top' }, style: 'fly' },
    ]);
    expect(r.errors).toEqual([]);
    settle(e);
    const stool = e.world.get('stool_1')!;
    expect(stool.state.op_seat).toBe(true);
    expect(stool.pose?.seat?.w).toBeDefined();
    // the tree has a part called `top` (its upper leaves); a point field means the canonical anchor first
    const tree = e.world.get('tree_1')!;
    const fig = figureFor('tree')!;
    expect(fig.parts.some((p) => p.name === 'top')).toBe(true);
    const at = e.world.worldPos(tree);
    const rel = topPoint(tree)!;
    const top = [at[0] + rel[0], at[1] + rel[1], at[2] + rel[2]];
    const leaves = anchorWorld(tree, fig, { ...anchorByName(fig, 'top')!, on: 'top', u: [0, 0, 0] }).at;
    expect(Math.abs(leaves[1] + at[1] - top[1])).toBeGreaterThan(0.3);
    const cat = e.world.worldPos(e.world.get('cat_1')!);
    expect(Math.hypot(cat[0] - top[0], cat[2] - top[2])).toBeLessThan(0.3);
    expect(Math.abs(cat[1] - top[1])).toBeLessThan(0.3);
  });

  it('pose dog_1%tail wags the tail', async () => {
    const e = engineOf(KITCHEN());
    const tail = partsOfKind(figureFor('dog')!, 'tail')[0][0];
    const r = await command(e, [{ op: 'pose', id: 'dog_1', part: 'dog_1%tail', rot: [0, 35, 0], times: 4, dur: 0.25 }]);
    expect(r.errors).toEqual([]);
    let most = 0;
    let swings = 0;
    let last = 0;
    settle(e, 10, () => {
      const y = e.world.get('dog_1')!.pose?.[tail]?.r?.[1] ?? 0;
      most = Math.max(most, Math.abs(y));
      if (y > 20 && last <= 20) swings++;
      last = y;
    });
    expect(most).toBeGreaterThan(30);
    expect(swings).toBe(4);
  });

  it('repairs a misspelt anchor only when exactly one the field can take fits, never into a part name', async () => {
    const e = engineOf(KITCHEN());
    const r = await validate(e, [
      // one mover: the propeller's spinner
      { op: 'operate', id: 'biplane_1', part: 'biplane_1.propellor', to: 1 },
      // one mover, on the lever: its anchor, not the part
      { op: 'operate', id: 'toaster_1', part: 'toaster_1.levr', to: 1 },
      // one place other than the top and base every thing has: the chair's seat
      { op: 'attach', id: 'cat_1', to: 'chair_1', where: 'chair_1.seet' },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.steps).toEqual([
      { op: 'operate', id: 'biplane_1', part: 'biplane_1.spinner', to: 1 },
      { op: 'operate', id: 'toaster_1', part: 'toaster_1.sliderL', to: 1 },
      { op: 'attach', id: 'cat_1', to: 'chair_1', where: 'chair_1.seat' },
    ]);
    expect(r.warns).toHaveLength(3);
    expect(r.warns[0]).toContain('using biplane_1.spinner');
    const bad = await validate(e, [
      // two movers on the truck: no guess
      { op: 'operate', id: 'dump_truck_1', part: 'dump_truck_1.bedd', to: 1 },
      // two slots
      { op: 'attach', id: 'cat_1', to: 'toaster_1', where: 'toaster_1.slott' },
      // a part is never guessed
      { op: 'pose', id: 'dog_1', part: 'dog_1.tial', rot: [0, 30, 0] },
      // a part is no place
      { op: 'attach', id: 'cat_1', to: 'toaster_1', where: 'toaster_1.lever' },
    ]);
    expect(bad.steps).toEqual([]);
    expect(bad.warns).toEqual([]);
    expect(bad.errors).toHaveLength(4);
    expect(bad.errors[0]).toContain('its anchors: ');
    expect(bad.errors[0]).toContain('hinge(hinge, bed)');
    expect(bad.errors[1]).toContain('slot, ');
    expect(bad.errors[1]).toContain('slot2(slot)');
    expect(bad.errors[1]).toContain('sliderL(slider, lever)');
    expect(bad.errors[2]).toContain('no anchor or part "tial"');
    expect(bad.errors[3]).toContain('"lever" is a part, not a place');
  });

  it('reads references spelt the way the world line prints them, and still checks them', async () => {
    const e = engineOf(KITCHEN());
    const r = await validate(e, [
      // the anchor's name after @ (the world line prints sliderL(slider, ...))
      { op: 'operate', id: 'toaster_1', part: 'toaster_1@sliderL', to: 1 },
      // a bare part name on the thing the op works, and a space for the dot
      { op: 'operate', id: 'toaster_1', part: 'lever', to: 0 },
      { op: 'pose', id: 'dog_1', part: 'dog_1 tail', rot: [0, 30, 0] },
      // a capitalised type, and a type word for a part
      { op: 'attach', id: 'cat_1', to: 'chair_1', where: 'chair_1@Seat' },
      { op: 'operate', id: 'biplane_1', part: 'spinner', to: 1 },
      // a name the step binds itself stays a name
      { op: 'each', in: 'biplane_1@spinner', as: 'w', do: [{ op: 'operate', id: 'biplane_1', part: 'w', to: 0 }] },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.steps.slice(0, 5)).toEqual([
      { op: 'operate', id: 'toaster_1', part: 'toaster_1.sliderL', to: 1 },
      { op: 'operate', id: 'toaster_1', part: 'toaster_1.lever', to: 0 },
      { op: 'pose', id: 'dog_1', part: 'dog_1.tail', rot: [0, 30, 0] },
      { op: 'attach', id: 'cat_1', to: 'chair_1', where: 'chair_1@seat' },
      { op: 'operate', id: 'biplane_1', part: 'biplane_1@spinner', to: 1 },
    ]);
    expect(JSON.stringify(r.steps[5])).toContain('"part":"w"');
    expect(r.warns.filter((w) => w.includes('read as'))).toHaveLength(5);
    // what it reads is checked like any reference: a name the thing lacks still drops the step, and says what came
    const bad = await validate(e, [
      { op: 'operate', id: 'toaster_1', part: 'toaster_1@knob', to: 1 },
      { op: 'operate', id: 'toaster_1', part: 'toaster 1 lever!', to: 1 },
    ]);
    expect(bad.steps).toEqual([]);
    expect(bad.errors[1]).toContain('(got "toaster 1 lever!")');
  });

  it('maps a use … as name and a spawned ref inside an if', async () => {
    const e = engineOf(KITCHEN());
    const r = await command(e, [
      {
        op: 'if',
        cond: { has: 'chair_1', anchor: 'seat' },
        then: [
          { op: 'spawn', ref: 'kid', word: 'boy', at: { rel: 'near', of: 'chair_1', dist: 'close' } },
          { op: 'use', id: 'kid', at: 'chair_1@seat', as: 's', do: [{ op: 'attach', id: 'kid', to: 'chair_1', where: 's' }], else: [{ op: 'say', id: 'kid', text: 'No room.' }] },
        ],
      },
      { op: 'say', id: 'kid', text: 'Comfy!' },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.steps[0]).toEqual({
      op: 'if',
      cond: { has: 'chair_1', anchor: 'seat' },
      then: [
        { op: 'spawn', ref: 'kid_1', word: 'boy', at: { rel: 'near', of: 'chair_1', dist: 'close' } },
        { op: 'use', id: 'kid_1', at: 'chair_1@seat', as: 's', do: [{ op: 'attach', id: 'kid_1', to: 'chair_1', where: 's' }], else: [{ op: 'say', id: 'kid_1', text: 'No room.' }] },
      ],
    });
    expect(r.steps[1]).toEqual({ op: 'say', id: 'kid_1', text: 'Comfy!' });
    settle(e);
    expect(e.world.get('kid_1')).toMatchObject({ word: 'boy', parent: 'chair_1', anchor: '@seat' });
  });

  it('runs a call to a shared verb, and drops one to a verb or role the library lacks until the ladder lands (1e)', async () => {
    const e = engineOf(KITCHEN());
    const r = await validate(e, [
      { op: 'call', verb: 'insert', roles: { self: 'toaster_1', item: 'cat_1' } },
      { op: 'par', do: [{ op: 'call', verb: 'juggle', roles: { self: 'cat_1', item: 'chair_1' } }, { op: 'say', id: 'cat_1', text: 'meow' }] },
      { op: 'if', cond: { chance: 0.5 }, then: [{ op: 'call', verb: 'sit', roles: { self: 'cat_1', seat: 'chair_1' } }] },
      { op: 'call', verb: 'sit', roles: { target: 'chair_1' } },
    ]);
    expect(r.steps).toEqual([{ op: 'call', verb: 'insert', roles: { self: 'toaster_1', item: 'cat_1' } }, { op: 'say', id: 'cat_1', text: 'meow' }]);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toContain('no shared verb "juggle" (there are sit, open, close, pick_up, eat, insert, toast');
    expect(r.errors[1]).toContain('no role "seat" (its roles: self, target)');
    expect(r.errors[2]).toContain('it needs a self role');
  });

  it('a typed call to eat runs the library: the man picks the watermelon up in both arms and bites it', async () => {
    const e = engineOf([thing('man_1', 'man', [0, 0, 0]), thing('watermelon_1', 'watermelon', [0, 0, -2])]);
    const r = await command(e, [{ op: 'call', verb: 'eat', roles: { self: 'man_1', item: 'watermelon_1' } }], 'the man eats the watermelon');
    expect(r.errors).toEqual([]);
    settle(e, 30);
    expect(e.world.get('watermelon_1')).toMatchObject({ parent: 'man_1', anchor: '@chest' });
    expect(e.world.get('watermelon_1')!.state.bitten).toBe(true);
  });

  it('a cut-off arm is a thing the next call can whirl (the live chain: strike, detach, whirl)', async () => {
    const e = engineOf([thing('woman_1', 'woman', [-1.2, 0, 0]), thing('man_1', 'man', [1.4, 0, -0.5]), thing('sword_1', 'sword', [-0.4, 0, 0.6])]);
    const r = await command(e, [
      { op: 'call', verb: 'strike', roles: { self: 'woman_1', target: 'man_1', tool: 'sword_1' } },
      { op: 'detach', id: 'man_1', part: 'man_1%upper_arm:r', ref: 'man_1_armR' },
      { op: 'call', verb: 'whirl', roles: { self: 'woman_1', item: 'man_1_armR' } },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.steps.map((s) => s.op)).toEqual(['call', 'detach', 'call']);
    settle(e, 60);
    const held = e.world.children('woman_1').map((x) => [x.word, x.anchor]);
    expect(held).toContainEqual(['sword', '@handL']);
    expect(held.some(([w, a]) => String(w).startsWith('man#') && a === '@handR')).toBe(true);

    // as the live server checks it, with the ladder: the arm binds the library's whirl, nothing is written
    const e2 = engineOf([thing('woman_1', 'woman', [-1.2, 0, 0]), thing('man_1', 'man', [1.4, 0, -0.5]), thing('sword_1', 'sword', [-0.4, 0, 0.6])]);
    const ladder = new Ladder({ db: new Db(':memory:'), provider: new MockProvider(0) });
    const v = new CommandValidator(vocab, compactWorld(e2, undefined, 40), structures, 'she cuts off his arm and swings it', undefined, { ladder });
    const errors: string[] = [];
    for (const raw of [
      { op: 'call', verb: 'strike', roles: { self: 'woman_1', target: 'man_1', tool: 'sword_1' } },
      { op: 'detach', id: 'man_1', part: 'man_1%upper_arm:r', ref: 'man_1_armR' },
      { op: 'call', verb: 'whirl', roles: { self: 'woman_1', item: 'man_1_armR' } },
    ]) errors.push(...(await v.handle(raw)).errors);
    expect(errors).toEqual([]);
  });

  it('binds a 35-character detached-piece id as a role', async () => {
    const e = engineOf(KITCHEN());
    const r = await command(e, [
      { op: 'detach', id: 'declaration_of_independence_1', part: 'declaration_of_independence_1.quill' },
      { op: 'move', id: 'declaration_of_independence_1_quill', to: { rel: 'front', of: 'player', dist: 'near' }, style: 'hop' },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.steps[0]).toMatchObject({ op: 'detach', ref: 'declaration_of_independence_1_quill' });
    settle(e);
    const id = 'declaration_of_independence_1_quill';
    expect(id.length).toBe(35);
    expect(e.world.get(id)).toMatchObject({ label: 'quill' });
    expect(e.world.get('declaration_of_independence_1')!.state.off_quill).toBe(true);
    // a later command names it by its id: a role of its one-step program
    const again = await command(e, [{ op: 'set', id, scale: 2 }]);
    expect(again.errors).toEqual([]);
    settle(e);
    expect(e.world.get(id)!.scale).toBe(2);
  });

  it('keeps the player as the player: narration for a say, and an actor with a person\'s anchors (their body moves)', async () => {
    const e = engineOf(KITCHEN());
    const r = await validate(e, [
      { op: 'say', id: 'player', text: 'Hello.' },
      { op: 'move', id: 'cat_1', to: { rel: 'near', of: 'player' } },
      { op: 'move', id: 'player', to: { rel: 'near', of: 'cat_1' } },
      { op: 'attach', id: 'cat_1', to: 'player', where: 'player@hand:r' },
      { op: 'reach', id: 'player', limb: 'handR', to: 'cat_1' },
      { op: 'move', id: 'cat_1', to: { anchor: 'player.handR' } },
      { op: 'move', id: 'cat_1', to: { anchor: 'player.wing' } },
      { op: 'move', id: 'ghost_1', to: { rel: 'near', of: 'player' } },
    ]);
    expect(r.steps).toEqual([
      { op: 'say', text: 'Hello.' },
      { op: 'move', id: 'cat_1', to: { rel: 'near', of: 'player' } },
      { op: 'move', id: 'player', to: { rel: 'near', of: 'cat_1' } },
      { op: 'attach', id: 'cat_1', to: 'player', where: 'player@hand:r' },
      { op: 'reach', id: 'player', limb: 'handR', to: 'cat_1' },
      { op: 'move', id: 'cat_1', to: { anchor: 'player.handR' } },
    ]);
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toContain('man (player)');
    expect(r.errors[1]).toContain('unknown id "ghost_1"');
  });

  it('accepts the player as a call\'s actor, bound on a person standing in for them', async () => {
    const e = engineOf(KITCHEN());
    const cat = e.world.list().find((x) => x.word === 'cat')!.id;
    const r = await validate(e, [{ op: 'call', verb: 'hug', roles: { self: 'player', other: cat } }]);
    expect(r.errors).toEqual([]);
    expect(r.steps).toEqual([{ op: 'call', verb: 'hug', roles: { self: 'player', other: cat } }]);
  });

  it('drops a step that does not parse as a v2 step (strict objects, no v1 places)', async () => {
    const e = engineOf(KITCHEN());
    const r = await validate(e, [
      { op: 'move', id: 'cat_1', to: { rel: 'near', of: 'dog_1' }, sneakily: true },
      { op: 'set', id: 'toaster_1', state: { open_door: true }, wobble: 2 },
      { op: 'move', id: 'cat_1', to: 'dog_1' },
    ]);
    expect(r.steps).toEqual([]);
    expect(r.errors).toHaveLength(3);
    for (const m of r.errors) expect(m).toMatch(/^invalid step \((move|set)\)/);
  });

  it('works a building door by its joint name and checks the name on the building', async () => {
    const built = structures.forBuild('house', 'house', { w: 6, d: 5, stories: 1 }, undefined)!;
    const house: Entity = { ...thing('house_1', 'tree', [0, 0, -20]), word: 'house', label: 'house', structure: built.structure, kind: 'object' };
    const e = engineOf([...KITCHEN(), house]);
    const r = await command(e, [{ op: 'operate', id: 'house_1', part: 'house_1.door', to: 'open' }]);
    expect(r.errors).toEqual([]);
    settle(e);
    expect(e.world.get('house_1')!.state.door_open).toBe(true);
    const bad = await validate(e, [{ op: 'operate', id: 'house_1', part: 'house_1.chimney_pot', to: 'open' }]);
    expect(bad.steps.length + bad.errors.length).toBe(1);
  });
});

describe('the system prompt in v2 (§6.2)', () => {
  const prompt = buildSystemPrompt(vocab);
  it('explains anchors, kinds and measures, and drops the v1 rules', () => {
    for (const s of ['anchors: slot(slot, free)', 'does:', 'toaster_1@slot', 'dump_truck_1.bed', 'dog_1%tail', '{v:0.4,u:"h"}', 'u:"m"', 'name a part only as the world line prints it, else by kind', 'templeL', 'proboscis']) {
      expect(prompt).toContain(s);
    }
    for (const s of ['moves:', 'holds:', 'open_<part>']) expect(prompt).not.toContain(s);
  });
  it('teaches call with a line for every verb of the shared library and its roles', () => {
    expect(prompt).toContain('op:"call"');
    for (const p of LIBRARY) {
      expect(_callVerbs[p.verb], p.verb).toBeDefined();
      for (const role of Object.keys(p.roles)) expect(_callVerbs[p.verb]).toContain(`${role}:`);
    }
  });

  it('gives examples that are valid v2 steps, a kind pose with a relative move among them', () => {
    const ex = prompt.slice(prompt.indexOf('EXAMPLES'), prompt.indexOf('VOCABULARY'));
    const scripts = ex.split('\n').filter((l) => l.startsWith('{"steps"')).map((l) => JSON.parse(l) as { steps: unknown[] });
    expect(scripts.length).toBeGreaterThanOrEqual(19);
    for (const sc of scripts) for (const st of sc.steps) expect(Step2Schema.safeParse(st).success, JSON.stringify(st)).toBe(true);
    expect(ex).toContain('"part":"dog_1%tail"');
    expect(ex).toMatch(/"part":"man_1%hat","move":\[0,\{"v":0.6,"u":"h"\},0\]/);
  });
});

describe('a step cut off at the output limit (§6.2)', () => {
  it('is seen by the parser', () => {
    const p = new StepStreamParser();
    expect(p.push('{"steps":[{"op":"say","text":"hi"},{"op":"say","te')).toEqual(['{"op":"say","text":"hi"}']);
    expect(p.partial).toBe(true);
    const q = new StepStreamParser();
    q.push('{"steps":[{"op":"say","text":"hi"}]}');
    expect(q.partial).toBe(false);
  });

  it('gets an error event, and the steps before it stand', async () => {
    const provider = {
      name: 'cut',
      async *stream() {
        yield '{"steps":[{"op":"say","text":"one"},';
        yield '{"op":"say","text":"tw';
      },
    };
    const app = createApp({ vocab, provider, db: new Db(':memory:'), version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    const context = { player: { pos: [0, 0, 0] as Vec3, yaw: 0 }, entities: [] };
    const res = await app.request('/api/worlds/w1/command', { method: 'POST', body: JSON.stringify({ command: 'say two things', context }), headers: { 'content-type': 'application/json' } });
    const evs = (await res.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StreamEvent);
    expect(evs.filter((x) => x.t === 'step')).toHaveLength(1);
    expect(evs.find((x) => x.t === 'error')).toMatchObject({ msg: expect.stringContaining('cut off') });
    expect(evs[evs.length - 1]).toMatchObject({ t: 'done', steps: 1 });
  });
});

describe('the mock provider in v2 (MOCK_LLM=1): the definition of done on the demo world', () => {
  /** A typed command as the browser sends it: the 40 things nearest the player, the mock's script, the stream. */
  async function typed(e: Engine, text: string, near?: string): Promise<{ errors: string[]; warns: string[]; steps: Step2[] }> {
    if (near) {
      const t = e.world.worldPos(e.world.get(near)!);
      e.world.player.pos = [t[0] + 2, 0, t[2] + 2];
    }
    const context = compactWorld(e, undefined, 40);
    return command(e, mockScript(text, context), text);
  }

  it('loads the toaster, works its lever, opens a door, seats someone and wags a dog’s tail, all through anchors', async () => {
    const e = new Engine(demoWorld('phase1', () => null, () => null, 0));
    e.fixedStep = true;
    e.idle.enabled = false;
    // a slice of bread into a free slot
    let r = await typed(e, 'put a slice of bread in the toaster', 'toaster_4');
    expect(r.errors).toEqual([]);
    settle(e);
    expect(e.world.get('slice_of_bread_5')).toMatchObject({ parent: 'toaster_4', anchor: '@slot' });
    // the lever down, toast, the lever up
    r = await typed(e, 'push the toaster lever down', 'toaster_4');
    expect(r.errors).toEqual([]);
    let leverDown = false;
    settle(e, 30, () => (leverDown ||= e.world.get('toaster_4')!.state.op_lever === true));
    expect(leverDown).toBe(true);
    expect(e.world.get('toaster_4')!.state.op_lever).toBe(false);
    expect(e.world.get('slice_of_bread_5')!.word).toBe('toast');
    // a door by its hinge
    r = await typed(e, 'open the door', 'door_41');
    expect(r.errors).toEqual([]);
    settle(e);
    expect(e.world.get('door_41')!.state.op_door).toBe(true);
    // someone on the chair's seat
    r = await typed(e, 'the woman sits on the chair', 'chair_18');
    expect(r.errors).toEqual([]);
    settle(e);
    const seated = e.world.children('chair_18').filter((c) => c.kind === 'human');
    expect(seated).toHaveLength(1);
    expect(seated[0].anchor).toBe('@seat');
    // the dog's tail, by kind
    r = await typed(e, 'the dog wags its tail', 'dog_23');
    expect(r.errors).toEqual([]);
    const tail = partsOfKind(figureFor('dog')!, 'tail')[0][0];
    let wag = 0;
    settle(e, 10, () => (wag = Math.max(wag, Math.abs(e.world.get('dog_23')!.pose?.[tail]?.r?.[1] ?? 0))));
    expect(wag).toBeGreaterThan(30);
  });

  it('runs everything the mock covered before', async () => {
    const e = new Engine(demoWorld('phase1', () => null, () => null, 0));
    e.fixedStep = true;
    e.idle.enabled = false;
    const texts: Array<[string, string?]> = [
      ['a dog walks up to me'],
      ['a knight bows to me'],
      ['the house is on fire', 'house_88'],
      ['a cat climbs the house', 'house_88'],
      ['make it bigger'],
      ['it gets dark'],
      ['build a crooked wizard tower'],
      ['a blue cottage with a red door'],
      ['spawn a pumpkin'],
      ['shrink it'],
    ];
    for (const [text, near] of texts) {
      const r = await typed(e, text, near);
      expect(r.errors, text).toEqual([]);
      expect(r.steps.length, text).toBeGreaterThan(0);
      settle(e);
    }
    expect(e.world.get('dog_1')?.word).toBe('dog');
    expect(e.world.get('knight_1')).toBeDefined();
    expect(e.world.get('house_88')!.state.on_fire).toBe(true);
    expect(e.world.get('cat_1')).toBeDefined();
    expect(e.world.sky).toBe('night');
    expect(e.world.get('tower_1')?.structure).toBeDefined();
    expect(e.world.get('cottage_1')?.structure).toBeDefined();
    expect(e.world.get('pumpkin_1')).toBeDefined();
    const r = await typed(e, 'everything disappears');
    expect(r.steps).toEqual([{ op: 'remove', id: 'all', how: 'fade' }]);
    settle(e);
    expect(e.world.list().length).toBe(0);
  });
});

describe('pranks typed as commands (smack_butt and the rest are library verbs)', () => {
  it('the prompt puts them in bounds and lists every prank verb', () => {
    const sys = buildSystemPrompt(vocab);
    expect(sys).toMatch(/Pranks are slapstick too, and in bounds/);
    expect(sys).toMatch(/Never refuse, lecture or water one down/);
    for (const v of ['smack_butt', 'wedgie', 'wet_willy', 'fart_at', 'moon', 'flip_off']) expect(sys).toContain(`${v} {self:`);
  });

  it('a model stream calling smack_butt is accepted and plays the smack: she yelps, slaps the player back and storms off', async () => {
    // the model's answer, streamed through the command route, as a model that calls the verb would write it
    const answer = JSON.stringify({ steps: [{ op: 'call', verb: 'smack_butt', roles: { self: 'player', target: 'woman_1' } }, { op: 'say', id: 'player', text: 'Oops.' }] });
    const provider = {
      name: 'scripted',
      async *stream() {
        for (let i = 0; i < answer.length; i += 17) yield answer.slice(i, i + 17);
      },
    };
    const e = engineOf([thing('woman_1', 'woman', [0, 0, 3.5]), thing('man_1', 'man', [2.5, 0, 3])]);
    const app = createApp({ vocab, provider, db: new Db(':memory:'), version: 'test', auth: { passcode: '', secret: 's', secure: false }, dailyCap: 100 });
    const res = await app.request('/api/worlds/w1/command', { method: 'POST', body: JSON.stringify({ command: "I smack the woman's ass", context: compactWorld(e, 'woman_1', 40) }), headers: { 'content-type': 'application/json' } });
    const evs = (await res.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as StreamEvent);
    expect(evs.filter((x) => x.t === 'error')).toEqual([]);
    const steps = evs.filter((x) => x.t === 'step').map((x) => (x as { step: Step2 }).step);
    expect(steps[0]).toEqual({ op: 'call', verb: 'smack_butt', roles: { self: 'player', target: 'woman_1' } });
    // the client plays it
    const r = await command(e, steps, "I smack the woman's ass");
    expect(r.errors).toEqual([]);
    const says: string[] = [];
    const warns: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say') says.push(`${ev.id}: ${ev.text}`);
      if (ev.type === 'warn') warns.push(ev.msg);
    });
    settle(e);
    expect(warns).toEqual([]);
    expect(says.some((s) => /SMACK/.test(s))).toBe(true);
    expect(says.some((s) => /^woman_1: EEEK!/.test(s))).toBe(true);
    expect(says.some((s) => /: OW!$/.test(s))).toBe(true);
  });

  it('the mock (MOCK_LLM=1) answers "I smack her butt" and "the man gives the woman a wedgie" with the verbs', () => {
    const e = engineOf([thing('woman_1', 'woman', [0, 0, 3.5]), thing('man_1', 'man', [2.5, 0, 3])]);
    expect(mockScript('I smack her butt', compactWorld(e, 'woman_1', 40))).toEqual([{ op: 'call', verb: 'smack_butt', roles: { self: 'player', target: 'woman_1' } }]);
    expect(mockScript('the man gives the woman a wedgie', compactWorld(e, undefined, 40))).toEqual([{ op: 'call', verb: 'wedgie', roles: { self: 'man_1', target: 'woman_1' } }]);
  });
});
