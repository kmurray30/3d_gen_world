/**
 * The command fuzz (design §9, 1g): throws varied commands at engines on the Phase 1 demo world and a few small
 * worlds, from one fixed seed, and checks that nothing crashes. A crash is any of:
 *
 * - an exception thrown by the engine, the validator or a player action;
 * - a NaN or infinite position, yaw or scale;
 * - a top-level thing stuck below the ground, or flung out of the world, for more than a few seconds;
 * - a command script still running past the command time budget (MAX_COMMAND_S, plus slack): "busy forever";
 * - a save/load round trip that changes the digest, or a replay of the command log that ends elsewhere.
 *
 * The mix: random valid v2 steps (every op) and library `call`s with random roles (wrong types, missing ids, the
 * player, detached pieces), goal steps with triggers, player actions (the buttons planActions offers, the evil
 * one, hit and throw), typed sentences and junk step streams through the server's CommandValidator, cancels and
 * undos part way through a command, save/load round trips, and a replay of the log on a sample of sessions.
 *
 * Used by tests/unit/fuzz.test.ts (a fast subset) and scripts/fuzz.ts (the full 1,000).
 */
import path from 'node:path';
import '../../src/shared/figure/catalog/index';
import { Engine, MAX_COMMAND_S, STEP_S } from '../../src/shared/engine/index';
import { labThing } from '../../src/shared/engine/lab';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { makeRng, hash32 } from '../../src/shared/engine/math';
import { planActions, runAction, type ActionSlot } from '../../src/shared/engine/player-actions';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { queryOffers } from '../../src/shared/engine/offers';
import { demoWorld } from '../../src/shared/demo-world';
import { LIBRARY } from '../../src/shared/program/library';
import { Step2Schema, type Step2 } from '../../src/shared/program/schema';
import { ANIM, EFFECTS, REMOVE_HOW, SKY_TIMES, REL } from '../../src/shared/schema';
import { mockScript } from '../../src/server/llm/mock-scripts';
import { CommandValidator } from '../../src/server/llm/validate';
import { Vocab } from '../../src/server/vocab';
import { compactWorld } from '../../src/client/net/api';
import type { Entity, World } from '../../src/shared/types';

export interface FuzzCrash {
  session: number;
  world: string;
  kind: 'throw' | 'nan' | 'below' | 'flung' | 'busy' | 'save' | 'replay';
  msg: string;
  /** The last few things the session did. */
  recent: string[];
}

export interface FuzzResult {
  commands: number;
  sessions: number;
  crashes: FuzzCrash[];
  /** How many of each kind of command ran. */
  kinds: Record<string, number>;
  /** Coded warnings, by code (counted, not failures). */
  warns: Record<string, number>;
  replays: number;
  saves: number;
  simSeconds: number;
  ms: number;
}

type Rng = () => number;
const pick = <T>(rng: Rng, list: readonly T[]): T => list[Math.floor(rng() * list.length) % list.length];
const chance = (rng: Rng, p: number) => rng() < p;

let vocab: Vocab | null = null;
const vocabOf = () => (vocab ??= Vocab.load(path.resolve('assets/manifest.json')));

/* ----- worlds ----- */

const DEMO: World = demoWorld('phase1-fuzz', () => null, () => null, 0);

/** A kitchen: people, a sword, food, containers, a table and chair. */
function kitchen(): World {
  const t = (id: string, word: string, x: number, z: number, o: Partial<Entity> = {}) => labThing(id, word, [x, 0, z], o);
  return {
    slug: 'fuzz-kitchen',
    rev: 1,
    player: { pos: [0, 1.6, 6], yaw: 0, pitch: 0 },
    createdAt: 0,
    seed: 5,
    entities: [
      t('woman_1', 'woman', -1, 0),
      t('man_2', 'man', 1.5, 0.5),
      t('sword_3', 'sword', 0, 1.5),
      t('toaster_4', 'toaster', 2.5, -1),
      t('bread_5', 'slice of bread', 3, -0.5),
      t('cheese_6', 'cheese', -2, 1),
      t('microwave_7', 'microwave', -3, -1),
      t('refrigerator_8', 'refrigerator', 4, -2),
      t('chair_9', 'chair', -1, 3),
      t('ball_10', 'ball', 0.5, 3),
      t('dog_11', 'dog', 2, 3),
      t('piggy_bank_12', 'piggy bank', -2.5, 2.5),
    ],
  };
}

/** A yard: a horse to ride, a bucket, a magnet, a bunk bed, a cat, a girl. */
function yard(): World {
  const t = (id: string, word: string, x: number, z: number, o: Partial<Entity> = {}) => labThing(id, word, [x, 0, z], o);
  return {
    slug: 'fuzz-yard',
    rev: 1,
    player: { pos: [0, 1.6, 8], yaw: 0, pitch: 0 },
    createdAt: 0,
    seed: 9,
    entities: [
      t('horse_1', 'horse', -3, 0),
      t('girl_2', 'girl', 1, 1),
      t('bucket_3', 'bucket', 2, -1),
      t('magnet_4', 'magnet', -1, 2),
      t('bunk_bed_5', 'bunk bed', 4, 2),
      t('cat_6', 'cat', -2, 4),
      t('boy_7', 'boy', 3, 4),
      t('anvil_8', 'anvil', 0, -2),
      t('laptop_9', 'laptop', -4, 3),
      t('stool_10', 'stool', 1, 5),
    ],
  };
}

const WORLDS: Array<{ name: string; make: () => World; idle: boolean }> = [
  { name: 'kitchen', make: kitchen, idle: true },
  { name: 'yard', make: yard, idle: true },
  { name: 'demo', make: () => DEMO, idle: true },
];

/* ----- generators ----- */

const VERBS = [...new Set(LIBRARY.map((p) => p.verb))].sort();
const SAYINGS = ['Hello!', 'Watch this.', 'Oops.', 'Ta-da!', 'Hmm.'];
const PARTS = ['arm', 'arm_l', 'arm_r', 'leg', 'head', 'lid', 'door', 'tail', 'blade', 'handle', 'wheel', 'bogus_part', 'slot'];
const WORDS = ['ball', 'apple', 'cat', 'pumpkin', 'bucket', 'sword', 'chair', 'barrel', 'slice of bread', 'dragon', 'zorbleflax'];
const SENTENCES = [
  'a dog walks up to me', 'the knight bows', 'make it bigger', 'make it tiny', 'it gets dark', 'make it day', 'spawn a pumpkin', 'spawn a barrel',
  'the house is on fire', 'put the bread in the toaster', 'toast it', 'open the fridge', 'close the door', 'the woman sits on the chair', 'the dog wags',
  'water the flower', 'put out the fire', 'everything disappears', 'the man does a backflip', 'a wizard tower appears', 'sunset', 'the cat goes in the house',
];
const CONDS = (ids: string[], rng: Rng): unknown => {
  const a = pick(rng, ids), b = pick(rng, ids);
  return pick(rng, [
    { near: [a, b], within: { v: 2, u: 'm' } },
    { held: a, by: b },
    { state: a, key: 'open', eq: true },
    { standing: a },
    { idle: a },
    { not: { mounted: a } },
    { chance: 0.5 },
    { all: [{ handfree: a }, { loose: b }] },
  ]);
};

/** Ids to name: the world's, sometimes the player, a missing one, or an id that is a piece. */
function someId(engine: Engine, rng: Rng, prefer?: (e: Entity) => boolean): string {
  const r = rng();
  if (r < 0.05) return 'player';
  if (r < 0.09) return 'ghost_999';
  const list = engine.world.list().filter((e) => !e.local && e.id !== PLAYER_BODY);
  const pref = prefer ? list.filter(prefer) : list;
  const from = pref.length && rng() < 0.75 ? pref : list;
  if (!from.length) return 'ghost_999';
  // near the player first, so commands act where things are
  return pick(rng, from).id;
}

const living = (e: Entity) => e.kind === 'human' || e.kind === 'humanoid' || e.kind === 'animal';

function randomStep(engine: Engine, rng: Rng, depth = 0): unknown {
  const id = () => someId(engine, rng);
  const actor = () => someId(engine, rng, living);
  const ops = ['spawn', 'move', 'set', 'anim', 'attach', 'drop', 'detach', 'reattach', 'operate', 'pose', 'remove', 'say', 'effect', 'wait', 'reach', 'roll', 'emit', 'call', 'call', 'call', 'sky'];
  if (depth < 2) ops.push('par', 'if', 'each', 'use', 'pick', 'goal');
  const op = pick(rng, ops);
  const n = rng();
  switch (op) {
    case 'spawn':
      return { op, ref: `f${Math.floor(rng() * 1000)}`, word: pick(rng, WORDS), at: { rel: pick(rng, REL), of: id() } };
    case 'move':
      return chance(rng, 0.7)
        ? { op, id: actor(), to: { rel: pick(rng, REL), of: id() }, ...(chance(rng, 0.3) ? { style: pick(rng, ['walk', 'hop', 'slide', 'fly', 'arc']) } : {}) }
        : { op, id: id(), by: [{ v: (n - 0.5) * 20, u: 'm' }, { v: (rng() - 0.3) * 10, u: 'm' }, 0] };
    case 'set':
      return { op, id: id(), ...(chance(rng, 0.5) ? { scale: 0.2 + rng() * 4.8 } : { tilt: (n - 0.5) * 360 }), ...(chance(rng, 0.3) ? { state: { open: chance(rng, 0.5), on: true } } : {}) };
    case 'anim':
      return { op, id: id(), name: pick(rng, ANIM), times: 1 + Math.floor(rng() * 3) };
    case 'attach': {
      const a = id();
      return { op, id: a, to: id(), ...(chance(rng, 0.5) ? { where: `${a}@hand:r` } : {}) };
    }
    case 'drop':
      return { op, id: id() };
    case 'detach':
      return { op, id: id(), part: pick(rng, PARTS), ...(chance(rng, 0.5) ? { ref: `piece${Math.floor(rng() * 100)}` } : {}) };
    case 'reattach':
      return { op, id: id() };
    case 'operate':
      return { op, id: id(), part: pick(rng, PARTS), to: chance(rng, 0.5) ? rng() : pick(rng, ['open', 'closed', 'on']) };
    case 'pose':
      return { op, id: id(), part: pick(rng, PARTS), rot: [(n - 0.5) * 720, 0, (rng() - 0.5) * 90], dur: rng() * 2 };
    case 'remove':
      return { op, id: chance(rng, 0.05) ? 'all' : id(), how: pick(rng, REMOVE_HOW) };
    case 'say':
      return { op, id: actor(), text: pick(rng, SAYINGS) };
    case 'effect':
      return { op, name: pick(rng, EFFECTS), id: id(), dur: rng() * 5 };
    case 'wait':
      return chance(rng, 0.3) ? { op, dur: rng() * 6, until: CONDS([actor(), id()], rng) } : { op, dur: rng() * 3 };
    case 'reach':
      return { op, id: actor(), limb: pick(rng, ['handL', 'handR', 'hands', 'footL', 'head', 'mouth']), to: id(), ...(chance(rng, 0.3) ? { back: true } : {}), dur: 0.2 + rng() };
    case 'roll':
      return { op, id: id(), by: { v: (n - 0.5) * 10, u: 'm' } };
    case 'emit':
      return { op, id: id(), event: pick(rng, ['heat', 'water', 'cold', 'impact', 'noise']), temp: rng() * 900, dur: rng() * 5 };
    case 'call':
      return randomCall(engine, rng);
    case 'sky':
      return { op, time: pick(rng, SKY_TIMES) };
    case 'par':
      return { op, do: [randomStep(engine, rng, depth + 1), randomStep(engine, rng, depth + 1)] };
    case 'if':
      return { op, cond: CONDS([actor(), id()], rng), then: [randomStep(engine, rng, depth + 1)], ...(chance(rng, 0.5) ? { else: [randomStep(engine, rng, depth + 1)] } : {}) };
    case 'each':
      return { op, in: id(), as: 'x', do: [{ op: 'anim', id: 'x', name: 'hop' }] };
    case 'pick':
      return { op, as: 'p', from: id(), by: pick(rng, ['nearest', 'farthest', 'free', 'primary']) };
    case 'use': {
      const t = id();
      return { op, id: actor(), at: `${t}@seat`, do: [{ op: 'wait', dur: rng() * 2 }] };
    }
    case 'goal':
      return randomGoal(engine, rng);
  }
  return { op: 'wait', dur: 0.5 };
}

function randomCall(engine: Engine, rng: Rng): unknown {
  const verb = chance(rng, 0.05) ? 'no_such_verb' : pick(rng, VERBS);
  const prog = LIBRARY.find((p) => p.verb === verb);
  const roles: Record<string, string> = {};
  for (const r of Object.keys(prog?.roles ?? { self: {}, target: {} })) roles[r] = r === 'self' ? someId(engine, rng, living) : someId(engine, rng, (e) => !living(e));
  // now and then a role left out, or one too many
  if (chance(rng, 0.1)) delete roles[pick(rng, Object.keys(roles).filter((k) => k !== 'self'))];
  if (chance(rng, 0.05)) roles.extra = someId(engine, rng);
  return { op: 'call', verb, roles };
}

let goalSeq = 0;
function randomGoal(engine: Engine, rng: Rng): unknown {
  const who = someId(engine, rng, living);
  const trig = pick(rng, ['at', 'every', 'when', 'until', 'after', 'times', 'stop']);
  if (trig === 'stop') return { op: 'goal', id: who, stop: true };
  const g: Record<string, unknown> = { op: 'goal', id: who, do: [randomCall(engine, rng)], name: `g${++goalSeq % 50}` };
  if (trig === 'at') g.at = pick(rng, ['noon', 'dawn', '12:05', '13:00', 'sunset']);
  if (trig === 'every') g.every = chance(rng, 0.3) ? 'day' : 2 + Math.floor(rng() * 10);
  if (trig === 'when') g.when = CONDS([who, someId(engine, rng)], rng);
  if (trig === 'until') g.until = CONDS([who, someId(engine, rng)], rng);
  if (trig === 'after') g.after = someId(engine, rng, living);
  if (trig === 'times') {
    g.every = 2 + Math.floor(rng() * 5);
    g.times = 1 + Math.floor(rng() * 3);
  }
  return g;
}

/** Junk the model might stream: wrong ops, missing fields, out-of-range numbers, spelled-out ids, NaN. */
function junkStep(engine: Engine, rng: Rng): unknown {
  const good = randomStep(engine, rng) as Record<string, unknown>;
  const r = rng();
  if (r < 0.2) return { ...good, op: 'teleport' };
  if (r < 0.4) return { ...good, id: `the ${someId(engine, rng)}` };
  if (r < 0.55) return { ...good, scale: 1e9 };
  if (r < 0.65) return { op: 'move', id: someId(engine, rng), by: [{ v: Number.NaN, u: 'm' }, 0, 0] };
  if (r < 0.75) return 'not a step';
  if (r < 0.85) return { op: 'say', text: '' };
  return good;
}

/* ----- the checks ----- */

const SLACK_S = 6;
const STUCK_S = 4;

class Watch {
  private below = new Map<string, number>();
  private far = new Map<string, number>();
  /** When each running script was first seen (engine time). */
  readonly born = new Map<string, number>();
  constructor(private readonly engine: Engine) {}

  /** A problem now, if any. */
  check(): { kind: FuzzCrash['kind']; msg: string } | null {
    const e = this.engine;
    const w = e.world;
    const now = e.time;
    const lim = w.radius + 40;
    for (const x of w.list()) {
      if (!x.pos.every(Number.isFinite) || !Number.isFinite(x.scale) || (x.yaw !== undefined && !Number.isFinite(x.yaw)) || !Number.isFinite(x.tilt ?? 0))
        return { kind: 'nan', msg: `${x.id} pos ${JSON.stringify(x.pos)} yaw ${x.yaw} scale ${x.scale}` };
      if (x.parent || x.hidden) {
        this.below.delete(x.id);
        this.far.delete(x.id);
        continue;
      }
      const g = w.ground(x.pos[0], x.pos[2]);
      if (x.pos[1] < g - 0.5) {
        const t0 = this.below.get(x.id) ?? now;
        this.below.set(x.id, t0);
        if (now - t0 > STUCK_S) return { kind: 'below', msg: `${x.id} (${x.word}) at y ${x.pos[1].toFixed(2)}, ground ${g.toFixed(2)}, for ${STUCK_S} s` };
      } else this.below.delete(x.id);
      if (Math.hypot(x.pos[0], x.pos[2]) > lim || x.pos[1] > 200) {
        const t0 = this.far.get(x.id) ?? now;
        this.far.set(x.id, t0);
        if (now - t0 > STUCK_S) return { kind: 'flung', msg: `${x.id} (${x.word}) at ${x.pos.map((v) => v.toFixed(1)).join(',')}, world radius ${w.radius}` };
      } else this.far.delete(x.id);
    }
    // no script runs forever: a command (and a goal's run) ends within its time budget, the engine's own scripts too
    for (const s of e.scheduler.scripts.values()) {
      if (s.finished) continue;
      const t0 = this.born.get(s.id) ?? now;
      this.born.set(s.id, t0);
      if (now - t0 > MAX_COMMAND_S + SLACK_S && !(s.cursor >= s.steps.length && !s.sealed && s.running.length === 0))
        return { kind: 'busy', msg: `${s.id} still running after ${(now - t0).toFixed(1)} s (step ${s.cursor}/${s.steps.length}, ${s.running.length} tasks)` };
    }
    for (const id of [...this.born.keys()]) if (!e.scheduler.scripts.has(id)) this.born.delete(id);
    return null;
  }
}

/* ----- a session ----- */

interface Session {
  engine: Engine;
  world: World;
  name: string;
  rng: Rng;
  recent: string[];
  watch: Watch;
  /** Undo snapshots (as the client keeps them). */
  undo: World[];
  /** Whether this session is replayed from its log at the end (no undos then: they are not inputs). */
  replayed: boolean;
}

async function typed(s: Session, text: string, junk: boolean): Promise<void> {
  const { engine, rng } = s;
  const context = compactWorld(engine, chance(rng, 0.5) ? someId(engine, rng) : undefined, 40);
  const validator = new CommandValidator(vocabOf(), context, undefined, text);
  const raws: unknown[] = junk ? Array.from({ length: 1 + Math.floor(rng() * 5) }, () => junkStep(engine, rng)) : mockScript(text, context);
  const script = engine.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const raw of raws) {
    const v = await validator.handle(raw);
    if (v.step) engine.append(script, v.step, v.res);
    // steps arrive over time
    stepFor(s, rng() * 0.2);
  }
  engine.seal(script);
}

function stepFor(s: Session, seconds: number): void {
  const n = Math.max(1, Math.round(seconds / STEP_S));
  for (let i = 0; i < n; i++) {
    s.engine.step();
    // the checks every third step keep the fuzz quick; a stuck thing stays stuck for seconds
    if (s.engine.tick % 3 === 0) {
      const bad = s.watch.check();
      if (bad) throw Object.assign(new Error(bad.msg), { fuzzKind: bad.kind });
    }
  }
}

function command(s: Session, steps: unknown[], text: string): void {
  const script = s.engine.open(undefined, text, { actor: 'player', verb: 'command' });
  for (const st of steps) {
    const ok = Step2Schema.safeParse(st);
    if (ok.success) s.engine.append(script, ok.data);
  }
  s.engine.seal(script);
}

/** A player action: walk up to a random thing, and press one of the buttons offered for it. */
function action(s: Session): string {
  const { engine, rng } = s;
  const target = someId(engine, rng);
  const t = engine.world.get(target);
  if (t && !t.parent) {
    const q = engine.world.worldPos(t);
    const a = rng() * Math.PI * 2;
    engine.movePlayer([q[0] + Math.cos(a) * 1.5, engine.world.ground(q[0], q[2]) + 1.6, q[2] + Math.sin(a) * 1.5], Math.atan2(Math.cos(a), Math.sin(a)), -0.2);
  }
  const plan = planActions(engine, target);
  const slots = (Object.keys(plan) as ActionSlot[]).filter((k) => plan[k]?.run && !plan[k]?.disabled);
  // the evil button most of all, when there is one
  const slot = slots.includes('evil') && chance(rng, 0.35) ? 'evil' : slots.length ? pick(rng, slots) : null;
  if (!slot) {
    // nothing offered: let go of what is held (thrown at it), or take it
    if (engine.world.player.held) engine.release(pick(rng, ['drop', 'throw', 'place'] as const), target);
    else engine.hold(target);
    return `bare ${target}`;
  }
  const run = plan[slot]!.run!;
  runAction(engine, run, () => pushUndo(s));
  return `${slot}:${plan[slot]!.label} on ${target}`;
}

function pushUndo(s: Session): void {
  s.undo.push(s.engine.snapshot());
  if (s.undo.length > 5) s.undo.shift();
}

function saveLoad(s: Session): void {
  const saved = s.engine.world.toWorld();
  const w = JSON.parse(JSON.stringify(saved)) as World;
  // (a goal running now is saved as waiting to start again: the save's digest, not the live one's)
  const before = digest(saved);
  const again = new Engine(w);
  const after = digest(again.world);
  // the loaded world digests the same, and steps
  if (before !== after) throw Object.assign(new Error(`save/load changed the digest: ${before} -> ${after}`), { fuzzKind: 'save' });
  again.fixedStep = true;
  again.idle.enabled = false;
  for (let i = 0; i < 15; i++) again.step();
}

/** One fuzz command of a weighted kind. Returns its kind and a description. */
async function one(s: Session): Promise<[string, string]> {
  const { engine, rng } = s;
  const r = rng();
  if (r < 0.1) {
    // what a person nearby could do (the offers a mind would choose from), taken
    const actor = someId(engine, rng, living);
    const offers = engine.world.has(actor) ? queryOffers(engine, actor, { radius: 8, limit: 24 }) : [];
    if (offers.length) {
      pushUndo(s);
      const of = pick(rng, offers);
      const roles: Record<string, string> = { ...of.roles };
      if (!roles.self) roles.self = actor;
      const st = { op: 'call', verb: of.verb, roles };
      command(s, [st], 'fuzz offer');
      return ['offer', JSON.stringify(st)];
    }
  }
  if (r < 0.2) {
    pushUndo(s);
    const st = randomCall(engine, rng);
    command(s, [st], 'fuzz call');
    return ['call', JSON.stringify(st)];
  }
  if (r < 0.38) {
    pushUndo(s);
    const steps = Array.from({ length: 1 + Math.floor(rng() * 4) }, () => randomStep(engine, rng));
    command(s, steps, 'fuzz steps');
    return ['steps', JSON.stringify(steps).slice(0, 400)];
  }
  if (r < 0.45) {
    pushUndo(s);
    const g = randomGoal(engine, rng);
    command(s, [g], 'fuzz goal');
    return ['goal', JSON.stringify(g)];
  }
  if (r < 0.65) return ['action', action(s)];
  if (r < 0.77) {
    pushUndo(s);
    const text = pick(rng, SENTENCES);
    await typed(s, text, false);
    return ['typed', text];
  }
  if (r < 0.85) {
    pushUndo(s);
    await typed(s, 'fuzz junk', true);
    return ['junk', 'junk stream'];
  }
  if (r < 0.92) {
    // a cancel part way through whatever runs (a command, a goal's run); else an undo (not on replayed sessions)
    const running = [...engine.scheduler.scripts.values()].filter((x) => !x.finished && !x.id.startsWith('idle_'));
    if (!s.replayed && s.undo.length && chance(rng, 0.4)) {
      engine.cancelAll();
      engine.world.load(s.undo.pop()!);
      return ['undo', 'undo'];
    }
    if (running.length && !s.replayed) {
      const x = pick(rng, running);
      engine.scheduler.cancel(x.id);
      return ['cancel', x.id];
    }
    if (engine.hijacked) {
      engine.free('struggle');
      return ['cancel', 'struggle free'];
    }
    return ['cancel', 'nothing to cancel'];
  }
  if (r < 0.96) {
    saveLoad(s);
    return ['save', 'save/load'];
  }
  engine.setSky(pick(rng, SKY_TIMES));
  return ['sky', 'sky'];
}

export interface FuzzOptions {
  /** Commands in all (default 1000). */
  commands?: number;
  seed?: number;
  /** Commands per session (default 10). */
  perSession?: number;
  /** Replay every n-th session from its log and compare digests (default 4). */
  replayEvery?: number;
  log?: (line: string) => void;
  /** Run this session only (by its index), logging each command and where the things it names end up. */
  only?: number;
}

export async function runFuzz(o: FuzzOptions = {}): Promise<FuzzResult> {
  const t0 = performance.now();
  const total = o.commands ?? 1000;
  const per = o.perSession ?? 10;
  const seed = o.seed ?? 1;
  const replayEvery = o.replayEvery ?? 4;
  const res: FuzzResult = { commands: 0, sessions: 0, crashes: [], kinds: {}, warns: {}, replays: 0, saves: 0, simSeconds: 0, ms: 0 };
  for (let si = o.only ?? 0; res.commands < total; si++) {
    goalSeq = si * 100;
    const spec = WORLDS[si % WORLDS.length];
    const world = spec.make();
    const engine = new Engine(world);
    engine.fixedStep = true;
    engine.idle.enabled = spec.idle;
    const replayed = si % replayEvery === 0;
    if (replayed) engine.startLog(new CommandLog());
    engine.on((ev) => {
      if (ev.type !== 'warn') return;
      res.warns[ev.code] = (res.warns[ev.code] ?? 0) + 1;
      if (ev.code === 'TIMEOUT') o.log?.(`TIMEOUT session ${si}: ${ev.msg}`);
    });
    const s: Session = { engine, world, name: spec.name, rng: makeRng(hash32(seed, si, 'fuzz')), recent: [], watch: new Watch(engine), undo: [], replayed };
    res.sessions++;
    const n = Math.min(per, total - res.commands);
    const fail = (err: unknown) => {
      const kind = ((err as { fuzzKind?: FuzzCrash['kind'] }).fuzzKind ?? 'throw') as FuzzCrash['kind'];
      const msg = err instanceof Error ? `${err.message}${kind === 'throw' ? `\n${(err.stack ?? '').split('\n').slice(1, 6).join('\n')}` : ''}` : String(err);
      res.crashes.push({ session: si, world: spec.name, kind, msg, recent: s.recent.slice(-4) });
      o.log?.(`CRASH session ${si} (${spec.name}) ${kind}: ${msg.split('\n')[0]}`);
    };
    try {
      for (let i = 0; i < n; i++) {
        const [kind, what] = await one(s);
        res.kinds[kind] = (res.kinds[kind] ?? 0) + 1;
        if (kind === 'save') res.saves++;
        res.commands++;
        s.recent.push(`${kind}: ${what}`);
        if (o.only !== undefined) o.log?.(`t=${engine.time.toFixed(1)} ${kind}: ${what}`);
        // the next command comes in 0.2 to 4 s, often while this one still runs
        stepFor(s, 0.2 + s.rng() * 3.8);
      }
      // let everything finish: every command ends within its budget
      for (let t = 0; engine.busy && t < MAX_COMMAND_S + SLACK_S + 2; t++) stepFor(s, 1);
      if (engine.busy) {
        // goals run till they are met, and life (idle, minds, the turns they make) goes on: only what outlived the
        // budget is stuck
        const old = (id: string) => engine.time - (s.watch.born.get(id) ?? engine.time) > MAX_COMMAND_S + SLACK_S;
        const left = [...engine.scheduler.scripts.values()].filter((x) => !x.finished && !x.id.startsWith('goal_') && old(x.id));
        if (left.length) throw Object.assign(new Error(`still busy at the end: ${left.map((x) => x.id).join(', ')}`), { fuzzKind: 'busy' });
      }
      if (replayed && engine.log) {
        const want = digest(engine.world);
        const b = replay(world, engine.log, { idle: spec.idle });
        res.replays++;
        if (digest(b.world) !== want) throw Object.assign(new Error(`replay ended at ${digest(b.world)}, live at ${want}`), { fuzzKind: 'replay' });
      }
    } catch (err) {
      fail(err);
      // the rest of this session's commands are counted as run: the session stops at a crash
      res.commands += 0;
    }
    res.simSeconds += engine.time;
    if (o.only !== undefined) break;
    if (si % 10 === 9) o.log?.(`${res.commands} commands, ${res.crashes.length} crashes, ${Math.round(performance.now() - t0)} ms`);
  }
  res.ms = Math.round(performance.now() - t0);
  return res;
}
