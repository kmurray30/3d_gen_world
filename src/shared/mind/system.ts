/**
 * The MindSystem (design §5; "As built (fuzz, budgets and costs, minds)"): every MIND_EVERY-th logic step it asks
 * at most MAX_MINDS_PER_TICK minds, round-robin in id order, what they want to do, and runs at most one intent per
 * mind as a script of its own (`mind_<id>_<n>`): v2 steps, mostly `call`s, so the planner does what each verb
 * needs first (engine/plan.ts).
 *
 * Priority: a player's command first, then agenda goals, then minds, then idle life. A mind whose thing a command
 * or a goal is using is not asked, and its own running intent is stopped; within 12 s of a command it only flees.
 * An intent of its own that runs is finished before the next, unless the new one is urgent (fleeing). When nothing
 * is urgent (LocalMind's `idle`), the thing gets idle life as before (engine/idle.ts): a turn, a short wander, a
 * fidget.
 *
 * Needs drift each visit by the time since the last (hunger, tiredness, boredom and wanting company grow; fear and
 * curiosity fade, and curiosity jumps when something new or moving is near), scaled by traits seeded from the
 * thing's id and word. Needs are world state: saved with the world (`World.minds`) and in the digest. Decisions draw
 * from seeded streams only, so a replay of the command log decides the same at the same ticks. Not inputs: minds
 * are not logged (a remote mind's answers will be).
 */
import type { Engine } from '../engine/index';
import type { Entity, Vec3 } from '../types';
import { hash32, makeRng } from '../engine/math';
import { PLAYER_BODY } from '../engine/body';
import { mountedOn, standing } from '../engine/hands';
import { isDown } from '../engine/death';
import { LocalMind } from './local';
import { NEED_KEYS, PERCEPT_M, type Intent, type Mind, type MindSelf, type MindState, type Needs, type Traits } from './types';

/** Minds think every this many logic steps (about 0.27 s at 30 Hz). */
export const MIND_EVERY = 8;
/** At most this many minds are asked on one mind step. */
export const MAX_MINDS_PER_TICK = 20;
/** At most this many intents start on one mind step (each binds its steps: the costly part). */
export const MAX_STARTS_PER_TICK = 4;
/** A thing faster than this (m/s) is "flying at" whoever is near. */
const FAST_MS = 3;
/** Seconds after a command during which a mind only flees (idle.ts keeps the same hands-off). */
const COMMAND_COOLDOWN_S = 12;
const LIVING = new Set(['human', 'humanoid', 'animal']);
/** Seconds per logic step (engine/index.ts STEP_S). */
const STEP_S = 1 / 30;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** A thing's traits, from its id and word. */
export function traitsOf(e: Entity): Traits {
  const r = makeRng(hash32(e.id, e.word, 'traits'));
  return { bravery: r(), curiosity: r(), energy: r(), sociability: r(), playful: r() };
}

export class MindSystem {
  /** The placeholder every living thing gets unless `setMind` gave it another (a soul API's). */
  readonly local: Mind = new LocalMind();
  private readonly custom = new Map<string, Mind>();
  private cursor = 0;
  private seq = 0;
  /** Where things stood at the last mind step (what is moving fast). */
  private lastPos = new Map<string, Vec3>();
  private lastPosTick = -1;
  /** When each mind was last asked (logic tick), for its needs' drift. */
  private readonly visited = new Map<string, number>();
  /** Each mind's running intent: its script and how urgent it was. */
  private readonly running = new Map<string, { sid: string; urgency: number; goal: Intent['goal'] }>();
  /** Intents started on this mind step. */
  private starts = 0;
  /** Milliseconds the last mind step took, all in (the perf budget, §7.7: ≤ 0.4 ms). */
  lastMs = 0;
  /** Of which starting what the minds chose (binding a call and planning it, as a command's step would). */
  startMs = 0;
  private readonly clock = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);

  constructor(private readonly engine: Engine) {}

  /** Give a thing a mind of its own (a remote soul's), or back to the local one with null. */
  setMind(id: string, mind: Mind | null): void {
    if (mind) this.custom.set(id, mind);
    else this.custom.delete(id);
  }

  mindOf(id: string): Mind {
    return this.custom.get(id) ?? this.local;
  }

  /** The intent a thing's mind is running now, if any. */
  doing(id: string): Intent['goal'] | undefined {
    const r = this.running.get(id);
    return r && this.engine.scheduler.scripts.has(r.sid) ? r.goal : undefined;
  }

  /** Whether the thing has a mind now: alive, awake, not hidden, on its feet or sitting (not held, not inside). */
  eligible(e: Entity): boolean {
    const engine = this.engine;
    if (!LIVING.has(e.kind) || e.local || e.hidden || e.id === PLAYER_BODY) return false;
    if (isDown(e) || e.state.asleep === true || e.state.frozen === true) return false;
    if (engine.idle.filter && !engine.idle.filter(e)) return false;
    // one the player rides goes where they steer it
    if (engine.world.get(PLAYER_BODY)?.parent === e.id) return false;
    if (!e.parent) return engine.world.onGround(e) || engine.world.heightAboveGround(e) < 0.6;
    return this.seated(e);
  }

  private seated(e: Entity): boolean {
    if (!e.parent) return false;
    if (mountedOn(this.engine, e.id)) return true;
    const p = this.engine.world.get(e.parent);
    return !!p && !LIVING.has(p.kind) && !standing(this.engine, e.id);
  }

  /** A mind's saved state, made on first use: needs drawn from its own stream, home where it stands. */
  stateOf(e: Entity): MindState {
    const minds = this.engine.world.minds;
    let st = minds.get(e.id);
    if (!st) {
      const r = makeRng(hash32(this.engine.seed, e.id, 'needs'));
      st = { hunger: round(r() * 0.5), tired: round(r() * 0.5), bored: round(r() * 0.4), social: round(r() * 0.6), curious: 0, scared: 0, home: [...e.pos] };
      minds.set(e.id, st);
    }
    return st;
  }

  /** Each logic step, after the agenda: on a mind step, ask the next minds round-robin; local things get idle life. */
  tick(): void {
    const engine = this.engine;
    if (!engine.idle.enabled) return;
    if (engine.tick % MIND_EVERY !== 0) {
      engine.idle.tickLocal();
      return;
    }
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    engine.idle.beginTick();
    this.starts = 0;
    this.startMs = 0;
    this.takenNow.clear();
    const all = [...engine.world.entities.values()].filter((e) => this.eligible(e)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // forget the gone
    for (const id of [...engine.world.minds.keys()]) if (!engine.world.has(id)) this.forget(id);
    // a command or a goal comes first: a mind's own intent stops at once, whoever's turn it is (and if it is in the air)
    for (const [id, r] of [...this.running]) {
      if (!engine.scheduler.scripts.has(r.sid)) this.running.delete(id);
      else if (this.taken(id)) this.stop(id);
    }
    const fast = this.movers();
    // what minds can see: top-level things, in id order, filed once per mind step (cheaper than a grid query each)
    const tops = [...engine.world.entities.values()].filter((x) => !x.parent && !x.hidden).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const n = Math.min(MAX_MINDS_PER_TICK, all.length);
    if (this.cursor >= all.length) this.cursor = 0;
    for (let i = 0; i < n; i++) this.visit(all[(this.cursor + i) % all.length], fast, tops);
    this.cursor = all.length ? (this.cursor + n) % all.length : 0;
    engine.idle.tickLocal();
    this.lastMs = t0 ? performance.now() - t0 : 0;
  }

  forget(id: string): void {
    this.engine.world.minds.delete(id);
    this.visited.delete(id);
    this.running.delete(id);
    this.custom.delete(id);
  }

  /** Things moving faster than FAST_MS since the last mind step: top-level things that are not alive. */
  private movers(): Set<string> {
    const w = this.engine.world;
    const out = new Set<string>();
    const dt = this.lastPosTick >= 0 ? (this.engine.tick - this.lastPosTick) * STEP_S : 0;
    const now = new Map<string, Vec3>();
    for (const e of w.entities.values()) {
      if (e.parent || e.hidden || e.local || LIVING.has(e.kind) || e.structure) continue;
      now.set(e.id, [e.pos[0], e.pos[1], e.pos[2]]);
      const p = this.lastPos.get(e.id);
      if (p && dt > 0 && Math.hypot(e.pos[0] - p[0], e.pos[1] - p[1], e.pos[2] - p[2]) / dt > FAST_MS) out.add(e.id);
    }
    this.lastPos = now;
    this.lastPosTick = this.engine.tick;
    return out;
  }

  /** Needs move on by the time since the last visit. */
  private drift(st: MindState, tr: Traits, seated: boolean, novel: boolean, dt: number): void {
    st.hunger = round(clamp01(st.hunger + dt * 0.006 * (0.6 + 0.8 * tr.energy)));
    st.tired = round(clamp01(st.tired + dt * (seated ? -0.03 : 0.004 * (1.4 - tr.energy))));
    st.bored = round(clamp01(st.bored + dt * 0.012 * (0.5 + tr.playful)));
    st.social = round(clamp01(st.social + dt * 0.01 * (0.3 + tr.sociability)));
    // curiosity grows while something new is near (to the thing's curiosity), and fades when nothing is
    st.curious = round(novel ? Math.min(Math.max(st.curious, tr.curiosity), st.curious + dt * 0.25) : clamp01(st.curious - dt * 0.08));
    st.scared = round(clamp01(st.scared - dt * 0.1));
  }

  /** This mind step's answers of `taken`, by id. */
  private readonly takenNow = new Map<string, boolean>();

  /** Whether a command (not a mind, idle life or a reaction) has the thing busy, or a goal of its own runs. */
  private taken(id: string): boolean {
    let v = this.takenNow.get(id);
    if (v === undefined) this.takenNow.set(id, (v = this.isTaken(id)));
    return v;
  }

  private isTaken(id: string): boolean {
    const engine = this.engine;
    if (engine.agenda.running(id)) return true;
    const set = engine.involved.get(id);
    if (set)
      for (const sid of set) {
        const s = engine.scheduler.scripts.get(sid);
        if (s && !s.finished) return true;
      }
    for (const ch of ['xz', 'y', 'facing'] as const) {
      const by = engine.scheduler.claimantRoot(id, ch);
      if (by && !by.startsWith('idle_') && !by.startsWith('mind_') && !by.startsWith('rule_')) return true;
    }
    return false;
  }

  private visit(e: Entity, fast: Set<string>, tops: readonly Entity[]): void {
    const engine = this.engine;
    const st = this.stateOf(e);
    const tr = traitsOf(e);
    const seated = this.seated(e);
    const r2 = PERCEPT_M * PERCEPT_M;
    const p = engine.world.worldPos(e);
    const near = tops.filter((x) => x.id !== e.id && (x.pos[0] - p[0]) ** 2 + (x.pos[2] - p[2]) ** 2 <= r2);
    const now = engine.time;
    // someone near doing what a command or a goal has them do is worth a look (not another's idle intent: no chains)
    const busyNear = new Set(near.filter((x) => LIVING.has(x.kind) && this.taken(x.id)).map((x) => x.id));
    const novel = busyNear.size > 0 || near.some((x) => fast.has(x.id) || (x.createdAt > 0 && now - x.createdAt >= 0 && now - x.createdAt < 20));
    const last = this.visited.get(e.id);
    this.visited.set(e.id, engine.tick);
    this.drift(st, tr, seated, novel, last === undefined ? 0 : (engine.tick - last) * STEP_S);
    const mine = this.running.get(e.id);
    const busy = mine && engine.scheduler.scripts.has(mine.sid) ? mine : undefined;
    if (mine && !busy) this.running.delete(e.id);
    // a command or a goal comes first: its own intent stops
    if (this.taken(e.id)) {
      if (busy) this.stop(e.id);
      return;
    }
    // the visuals gallery keeps every figure as placed: idle life (a fidget) only
    if (engine.world.preset === 'gallery') {
      if (!busy) this.timed(() => engine.idle.life(e, st.home));
      return;
    }
    const self: MindSelf = { e, pos: p, needs: st, traits: tr, home: st.home ?? e.pos, tethered: e.state.stay === true && !e.state.wander, rng: engine.rngFor('mind', e.id), near, fast, seated, busy: busyNear, marks: st };
    const intent = this.mindOf(e.id).reflex(engine, self);
    if (!intent) return;
    const cooling = now - (engine.idle.lastScripted.get(e.id) ?? -1e9) < COMMAND_COOLDOWN_S;
    if (intent.goal === 'idle' || (!intent.steps.length && !intent.to)) {
      // nothing urgent: idle life, unless an intent of its own still runs
      if (!busy && !cooling) this.timed(() => engine.idle.life(e, self.home));
      return;
    }
    if (cooling && intent.urgency < 0.8) return;
    // a few starts per mind step; the rest decide again on their next turn (fleeing always goes)
    if (this.starts >= MAX_STARTS_PER_TICK && intent.urgency < 0.8) return;
    if (busy) {
      if (intent.urgency <= 0.8 || busy.urgency > 0.8) return;
      this.stop(e.id);
    }
    this.timed(() => this.start(e, st, intent));
  }

  private timed(fn: () => void): void {
    const t = this.clock();
    fn();
    this.startMs += this.clock() - t;
  }

  private stop(id: string): void {
    const r = this.running.get(id);
    if (r) this.engine.scheduler.cancel(r.sid);
    this.running.delete(id);
  }

  private start(e: Entity, st: MindState, intent: Intent): void {
    const engine = this.engine;
    const sid = `mind_${e.id}_${++this.seq}`;
    if (intent.to) {
      // a walk to a place (home): as idle life walks, on the ground there
      const to = intent.to;
      engine.run([{ op: 'move', id: e.id, to: { rel: 'near', of: 'player', height: 'ground' }, speed: 'slow', style: 'walk', dest: [to[0], engine.world.ground(to[0], to[2]), to[2]] }], sid, { actor: e.id, verb: 'mind' });
    } else {
      const s = engine.openMind(sid, e.id);
      for (const step of intent.steps) engine.append(s, structuredClone(step));
      engine.seal(s);
    }
    for (const k of NEED_KEYS) if (intent.serves?.[k] !== undefined) (st as Needs)[k] = round(clamp01(intent.serves[k]!));
    if (intent.mark) st[intent.mark] = Math.round(engine.world.clock * 10) / 10;
    this.running.set(e.id, { sid, urgency: intent.urgency, goal: intent.goal });
    this.starts++;
    engine.emit({ type: 'mind', id: e.id, goal: intent.goal, ...(intent.target ? { target: intent.target } : {}) });
  }
}
