/**
 * Determinism (§7.6, §9): the fixed logic step, seeded random streams, the command log and the world digest. A
 * player's session on the Phase 1 demo world (typed commands streamed from the mock LLM's scripts, clicks,
 * walking about, bumping into people, the time of day) is recorded, replayed and compared.
 */
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, STEP_S } from '../../src/shared/engine/index';
import { CommandLog, replay, replayOnto } from '../../src/shared/engine/log';
import { ENGINE_BUILD, digest, digestEntities } from '../../src/shared/engine/digest';
import { demoWorld } from '../../src/shared/demo-world';
import { mockScript } from '../../src/server/llm/mock-scripts';
import { CommandValidator } from '../../src/server/llm/validate';
import { Vocab } from '../../src/server/vocab';
import { compactWorld } from '../../src/client/net/api';
import { Traffic, setTrafficLook } from '../../src/client/traffic';
import { makeEntity } from '../../src/shared/engine/make-entity';
import { getFigure, withFigures } from '../../src/shared/figure/items';
import { withProgram } from '../../src/shared/figure/act';
import { DOOR_V2, LIGHT_SWITCH_V2, TOASTER_V2 } from './programs.fixtures';
import { thing } from './program-helpers';
import type { PathSpec } from '../../src/shared/terrain/field';
import type { Step2 } from '../../src/shared/program/schema';
import type { StepResolutions } from '../../src/shared/program/streamed';
import type { Entity, Vec3, World } from '../../src/shared/types';

const vocab = Vocab.load(path.resolve('assets/manifest.json'));
const WORLD: World = demoWorld('phase1-determinism', () => null, () => null, 0);

/** Streets through the demo's avenue and round where the player walks, for a client's own traffic. */
const STREETS: PathSpec[] = [
  { pts: [[-45, 30], [45, 30]], width: 7.8 },
  { pts: [[-45, 10], [45, 10]], width: 5.3 },
  { pts: [[-13, -45], [-13, 45]], width: 5.3 },
  { pts: [[13, -45], [13, 45]], width: 5.3 },
];

/** Something the player does when the logic tick reaches `tick`. Every tick is a multiple of 3, so frames of 1/20,
 *  1/30 and 1/144 s all reach it exactly. */
interface Act {
  tick: number;
  run: (engine: Engine, at: (tick: number, run: Act['run']) => void) => void | Promise<void>;
}

/** A typed command: the server answers with the mock LLM's script, validated against what the client sent, and
 *  its steps arrive one every 0.1 s. */
function command(tick: number, text: string, target?: string): Act {
  return {
    tick,
    run: async (engine, at) => {
      const context = compactWorld(engine, target, 40);
      const validator = new CommandValidator(vocab, context, undefined, text);
      const steps: Array<{ step: Step2; res?: StepResolutions }> = [];
      for (const raw of mockScript(text, context)) {
        const v = await validator.handle(raw);
        if (v.step) steps.push({ step: v.step, res: v.res });
      }
      const script = engine.open(undefined, text);
      steps.forEach((st, i) => at(tick + 3 * (i + 1), (e) => e.append(script, st.step, st.res)));
      at(tick + 3 * (steps.length + 1), (e) => e.seal(script));
    },
  };
}

const poke = (tick: number, id: string): Act => ({ tick, run: (e) => void e.poke(id) });

/** The player walks down the avenue a step every 0.1 s, looking about, and bumps into whatever is there. */
function walk(from: number, to: number, start: Vec3, end: Vec3): Act[] {
  const out: Act[] = [];
  for (let t = from; t <= to; t += 3) {
    const k = (t - from) / Math.max(1, to - from);
    out.push({
      tick: t,
      run: (e) => {
        const p = e.world.player;
        p.pos = [start[0] + (end[0] - start[0]) * k, 0, start[2] + (end[2] - start[2]) * k];
        p.yaw = Math.sin(t / 20) * 0.6;
        p.pitch = -0.1;
        e.collidePlayer();
      },
    });
  }
  return out;
}

/** Twenty seconds of a player on the demo world. */
function session(): Act[] {
  return [
    poke(0, 'toaster_4'),
    poke(0, 'dog_23'),
    poke(0, 'man_2'),
    ...walk(3, 270, [0, 0, 37], [0, 0, 20]),
    command(30, 'a dog walks up to me'),
    command(90, 'a knight bows to me'),
    poke(150, 'toaster_4'),
    poke(150, 'sofa_16'),
    poke(150, 'door_41'),
    poke(153, 'refrigerator_1'),
    poke(153, 'duck_26'),
    command(180, 'make it bigger', 'cat_24'),
    command(240, 'it gets dark'),
    { tick: 270, run: (e) => e.setSky('sunset') },
    // into the woman by the sofa: she steps aside
    ...walk(273, 300, [-3, 0, 16], [-4.6, 0, 14.6]),
    command(306, 'spawn a pumpkin'),
    ...walk(330, 450, [-4.6, 0, 14.6], [0, 0, 2]),
    command(360, 'the house is on fire'),
    poke(420, 'boy_69'),
    poke(420, 'horse_79'),
    // out into the street by the spawn end, where a client's traffic drives: things put down here land where they
    // would with no traffic at all
    ...walk(453, 456, [0, 0, 2], [1.5, 0, 30]),
    command(459, 'a dog walks up to me'),
    command(480, 'spawn a pumpkin'),
    command(495, 'spawn a barrel'),
    command(510, 'spawn a crate'),
    command(525, 'spawn a bucket'),
    command(540, 'spawn a beach ball'),
  ];
}

/** Play the session on an engine in frames of `frame` seconds until `ticks` logic steps have run; `everyFrame`
 *  is the rest of the client's frame (its traffic). */
async function play(engine: Engine, frame: number, ticks: number, everyFrame?: (dt: number) => void): Promise<void> {
  const queue: Act[] = session().sort((a, b) => a.tick - b.tick);
  const at = (tick: number, run: Act['run']) => {
    let i = queue.length;
    while (i > 0 && queue[i - 1].tick > tick) i--;
    queue.splice(i, 0, { tick, run });
  };
  while (engine.tick < ticks) {
    while (queue.length && queue[0].tick <= engine.tick) await queue.shift()!.run(engine, at);
    everyFrame?.(frame);
    engine.advance(frame);
  }
}

/** A recording engine on the fixed step, idle life on (its random draws are part of what is tested). */
function recorder(world: World = WORLD): Engine {
  const engine = new Engine(world);
  engine.fixedStep = true;
  engine.startLog(new CommandLog());
  return engine;
}

const TICKS = 600;

describe('determinism', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setTrafficLook(false);
  });

  it('replays a command log to the same digest, twice, and never draws from Math.random', async () => {
    // §8.3: no engine path draws from Math.random (pokes, reactions, idle life, placement, acts)
    const random = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random in the simulation');
    });
    const live = recorder();
    await play(live, 1 / 60, TICKS);
    const log = live.log!;
    const want = digest(live.world);
    expect(want).toMatch(new RegExp(`^${ENGINE_BUILD}:[0-9a-f]{8}$`));
    // the session did things: the world moved on, and every kind of input is in the log
    expect(want).not.toBe(digest(WORLD));
    expect(log.end).toBe(TICKS);
    expect(new Set(log.entries.map((e) => e.type))).toEqual(new Set(['open', 'step', 'seal', 'poke', 'player', 'bump', 'sky']));
    expect(live.world.get('dog_1')).toBeTruthy();
    expect(live.world.sky).toBe('sunset');
    const a = replay(WORLD, log);
    const b = replay(WORLD, CommandLog.from(JSON.parse(JSON.stringify(log))));
    expect(digest(a.world)).toBe(want);
    expect(digest(b.world)).toBe(want);
    expect(random).not.toHaveBeenCalled();
    // a replay that records takes in exactly the inputs it was given
    const again = new Engine(WORLD);
    again.startLog(new CommandLog());
    replayOnto(again, log);
    expect(JSON.stringify(again.log)).toBe(JSON.stringify(log));
    // and the same session played again from scratch logs the same inputs and ends the same
    const second = recorder();
    await play(second, 1 / 60, TICKS);
    expect(JSON.stringify(second.log)).toBe(JSON.stringify(log));
    expect(digest(second.world)).toBe(want);
    // the digest sees a difference: without the click on the door, the world ends otherwise
    const fewer = new CommandLog();
    for (const { tick, ...input } of log.entries) if (!(input.type === 'poke' && input.id === 'door_41')) fewer.push(tick, input);
    fewer.end = log.end;
    const c = replay(WORLD, fewer);
    expect(digest(c.world)).not.toBe(want);
    const differ = [...digestEntities(c.world)].filter(([id, d]) => digestEntities(live.world).get(id) !== d).map(([id]) => id);
    expect(differ).toContain('door_41');
  }, 120000);

  it('replays to the same digest on a world that lists its things in reverse order', async () => {
    const live = recorder();
    await play(live, 1 / 60, TICKS);
    const reversed: World = { ...WORLD, entities: [...WORLD.entities].reverse() };
    expect(digest(reversed)).toBe(digest(WORLD));
    const r = replay(reversed, live.log!);
    expect(digest(r.world)).toBe(digest(live.world));
  }, 120000);

  it('gives two clients with different looks, cameras and traffic the same digest from one log', async () => {
    // client A plays in the pictures look with its traffic round the player, and records
    setTrafficLook(true);
    const a = recorder();
    const trafficA = new Traffic(a, STREETS, { count: 40, seed: 3 });
    trafficA.spawnAll(a.world.player.pos);
    let jam = false;
    await play(a, 1 / 60, TICKS, (dt) => {
      trafficA.update(dt, a.world.player.pos);
      if (jam || a.tick < 465) return;
      // and two of A's own cars stand in the street right where the player is putting things down
      jam = true;
      for (const [i, z] of [[0, 27.6], [1, 32.4]] as const) {
        const car = makeEntity({ id: `jam_${i}`, word: 'car', kind: 'object', heightM: 1.5, pos: [1.5, 0, z] }, () => null, a.time);
        car.local = true;
        car.yaw = 90;
        car.solid = true;
        expect(a.world.add(car)).toBe(true);
      }
    });
    const want = digest(a.world);
    expect(jam).toBe(true);
    expect(a.world.list().filter((e) => e.local).length).toBeGreaterThan(10);
    // client B replays it in cel, its own traffic seeded otherwise and kept round a camera far down the avenue
    setTrafficLook(false);
    const b = new Engine(WORLD);
    const trafficB = new Traffic(b, STREETS, { count: 30, seed: 11 });
    const camB: Vec3 = [0, 2, -10];
    trafficB.spawnAll(camB);
    replayOnto(b, a.log!, a.log!.end, () => trafficB.update(STEP_S, camB));
    expect(b.world.list().filter((e) => e.local).length).toBeGreaterThan(10);
    // client C replays it in paper, with no traffic at all
    const c = replay(WORLD, a.log!);
    expect(digest(b.world)).toBe(want);
    expect(digest(c.world)).toBe(want);
    // (each shared thing alike, not just the sum)
    expect([...digestEntities(b.world)]).toEqual([...digestEntities(a.world)]);
  }, 180000);

  it('ends the same at 20, 30 and 144 frames a second on the fixed step', async () => {
    const ends: string[] = [];
    for (const fps of [20, 30, 144]) {
      const engine = new Engine(WORLD);
      engine.fixedStep = true;
      await play(engine, 1 / fps, 300);
      expect(engine.tick).toBe(300);
      expect(engine.time).toBeCloseTo(10, 9);
      ends.push(digest(engine.world));
    }
    expect(ends[1]).toBe(ends[0]);
    expect(ends[2]).toBe(ends[0]);
  }, 120000);

  it('runs a whole step of 1/30 s from however much real time has passed, and says how far into the next it is', () => {
    const engine = new Engine({ ...WORLD, entities: [] });
    engine.fixedStep = true;
    expect(engine.advance(0.02)).toBe(0);
    expect(engine.alpha).toBeCloseTo(0.6, 9);
    expect(engine.advance(0.02)).toBe(1);
    expect(engine.alpha).toBeCloseTo(0.2, 9);
    expect(engine.advance(0.1)).toBe(3);
    expect(engine.tick).toBe(4);
    expect(engine.time).toBeCloseTo(4 * STEP_S, 12);
    // off, a frame is one step of its own length (the client's clock until the end of 1c)
    const frame = new Engine({ ...WORLD, entities: [] });
    frame.update(0.05);
    expect(frame.tick).toBe(1);
    expect(frame.time).toBe(0.05);
  });

  it('draws a moving thing between its last two steps (the client runs the fixed step from 1c on)', () => {
    const e = thing('box', 'chair');
    const engine = new Engine({ ...WORLD, entities: [e] });
    engine.fixedStep = true;
    const it = engine.world.get('box')!;
    // a logic step moves it 0.3 m: 0.6 of the way into the next step it is drawn 0.6 of the way there
    engine.advance(STEP_S);
    const tick = engine.step.bind(engine);
    engine.step = () => {
      tick();
      it.pos = [it.pos[0] + 0.3, 0, 0];
      it.yaw = (it.yaw ?? 0) + 30;
    };
    engine.advance(STEP_S * 1.6);
    expect(engine.world.drawAlpha).toBeCloseTo(0.6, 9);
    expect(engine.world.renderPos(it)[0]).toBeCloseTo(0.3 - 0.3 * 0.4, 9);
    expect(engine.world.renderYaw(it)).toBeCloseTo(it.yaw! - 30 * 0.4, 9);
    // a jump of more than 3 m is drawn where it lands, never smeared across the world
    engine.step = () => {
      tick();
      it.pos = [it.pos[0] + 10, 0, 0];
    };
    engine.advance(STEP_S);
    expect(engine.world.renderPos(it)[0]).toBeCloseTo(it.pos[0], 9);
    // a thing the client moves between steps (a car in traffic) is drawn where it is, never behind it
    engine.step = () => {
      tick();
      it.pos = [it.pos[0] + 0.3, 0, 0];
    };
    engine.advance(STEP_S * 1.5);
    it.pos = [it.pos[0] + 0.05, 0, 0];
    expect(engine.world.renderPos(it)[0]).toBeCloseTo(it.pos[0], 9);
  });

  it('seeds every random stream from the world: its seed, else its slug', () => {
    const e1 = new Engine({ ...WORLD, entities: [] });
    const e2 = new Engine({ ...WORLD, entities: [] });
    expect(e1.rngFor('x', 'a')()).toBe(e2.rngFor('x', 'a')());
    expect(e1.rngFor('x', 'a')()).not.toBe(e1.rngFor('x', 'b')());
    expect(e1.rngFor('x', 'a')()).not.toBe(e1.rngFor('y', 'a')());
    const other = new Engine({ ...WORLD, slug: 'another', entities: [] });
    expect(other.rngFor('x', 'a')()).not.toBe(e1.rngFor('x', 'a')());
    const seeded = new Engine({ ...WORLD, slug: 'another', seed: 99, entities: [] });
    const same = new Engine({ ...WORLD, seed: 99, entities: [] });
    expect(seeded.rngFor('x', 'a')()).toBe(same.rngFor('x', 'a')());
  });

  it('replays clicks that run v2 programs to the same digest', () => {
    const v2 = (word: string, act: Parameters<typeof withProgram>[1]) => ({ ...withProgram(getFigure(word)!, act), key: word });
    withFigures([v2('toaster', TOASTER_V2), v2('door', DOOR_V2), v2('light switch', LIGHT_SWITCH_V2)], () => {
      const at = (id: string, word: string, pos: Vec3, o: Partial<Entity> = {}): Entity => {
        const f = getFigure(word)!;
        return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind: f.rig === 'biped' ? 'human' : 'object', solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0, ...o };
      };
      const world: World = {
        slug: 'v2-clicks',
        rev: 1,
        player: { pos: [0, 1.6, 6], yaw: 0, pitch: 0 },
        entities: [
          at('toaster_1', 'toaster', [0, 0.9, 0]),
          at('bread_2', 'slice of bread', [0, 0.9, 0], { parent: 'toaster_1', anchor: '@slot' }),
          at('bread_3', 'slice of bread', [0, 0.9, 0], { parent: 'toaster_1', anchor: '@slot2' }),
          at('door_4', 'door', [3, 0, 0]),
          at('switch_5', 'light switch', [-3, 1.2, 0]),
          at('man_6', 'man', [1, 0, 3]),
        ],
        createdAt: 0,
        seed: 11,
      };
      const clicks: Record<number, string[]> = { 3: ['toaster_1', 'door_4', 'switch_5'], 60: ['switch_5'], 240: ['toaster_1'], 480: ['toaster_1', 'door_4'] };
      const live = new Engine(world);
      live.fixedStep = true;
      live.startLog(new CommandLog());
      while (live.tick < 720) {
        for (const id of clicks[live.tick] ?? []) live.poke(id);
        live.advance(1 / 30);
      }
      // the clicks ran the v2 cycle: toasted, burnt, fresh bread; the door is shut again; the switch is back off
      expect(live.world.children('toaster_1').map((c) => c.word)).toEqual(['slice of bread', 'slice of bread']);
      expect(live.world.get('toaster_1')!.state.act_n).toBe(0);
      const want = digest(live.world);
      expect(digest(replay(world, live.log!).world)).toBe(want);
      expect(digest(replay(world, CommandLog.from(JSON.parse(JSON.stringify(live.log)))).world)).toBe(want);
      // and the digest sees a click less
      const fewer = new CommandLog();
      for (const { tick, ...input } of live.log!.entries) if (!(input.type === 'poke' && input.id === 'toaster_1' && tick === 480)) fewer.push(tick, input);
      fewer.end = live.log!.end;
      expect(digest(replay(world, fewer).world)).not.toBe(want);
    });
  });

  it('keeps Math.random out of the simulation source', () => {
    const files = [
      ...readdirSync('src/shared/engine')
        .filter((f) => f.endsWith('.ts') && f !== 'presets.ts') // (presets picks a new village's seed: world making, not simulation)
        .map((f) => `src/shared/engine/${f}`),
      ...readdirSync('src/shared/program').map((f) => `src/shared/program/${f}`),
      'src/shared/figure/anim.ts',
      'src/shared/figure/pose.ts',
    ];
    for (const f of files) expect(readFileSync(f, 'utf8').includes('Math.random'), f).toBe(false);
  });
});
