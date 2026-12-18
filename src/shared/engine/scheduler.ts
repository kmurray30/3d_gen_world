import type { ResolvedAction, ResolvedStep } from '../schema';
import type { Step2 } from '../program/schema';
import type { Cause } from './codes';

export type Channel = 'xz' | 'y' | 'facing' | 'scale' | 'tilt' | 'sprite' | 'alpha' | 'gesture' | `pose:${string}`;

/** A step a script runs: a v1 step (click lists until 1c converts them, the player's driving), or a v2 step of a
 *  bound program or a typed command (§3, §3.10), whose names are looked up in the script's `vars`. */
export type AnyStep = ResolvedStep | Step2;
export type AnyAction = ResolvedAction | Step2;

/** A unit of work advanced by the scheduler every frame. `update` returns true when complete. */
export interface Task {
  entity?: string;
  channel?: Channel;
  /** More channels it holds besides `entity:channel` (a reach holds a pose channel per joint it moves). */
  claims?: Array<{ entity: string; channel: Channel }>;
  /** Seconds to wait before `start` is called. */
  delay: number;
  started: boolean;
  preempted: boolean;
  /** Called once when the delay elapses, before the task claims its channels: it finds what it acts on (an
   *  anchor's host part, a bound name's entity) and sets `entity`, `channel` and `claims` from that, so channels
   *  are claimed on what a reference resolved to, not on how it was written (§8.3). False finishes it at once. */
  resolve?(): boolean;
  /** Called once when the delay elapses (after the claim). Return false to finish immediately (e.g. the entity is
   *  gone). */
  start(): boolean;
  update(dt: number): boolean;
  cancel?(): void;
}

/** What a name in a v2 script stands for (§3.7): a role's entities (one, or a `many` role's members), with the
 *  hint a `call` passed (`fridge_1.slider`), or an anchor or parts bound by `pick`, `use … as` or `each … as`. */
export type Bound = { k: 'ent'; ids: string[]; hint?: string } | { k: 'anchor'; ent: string; name: string } | { k: 'part'; ent: string; parts: string[] };

/** The sub-script task running a child script: it hears when another command takes one of the child's entities
 *  (a `use` whose actor that is lets go of its place in the same tick, §1.8). */
export interface ScriptOwner {
  lost(entity: string): void;
}

export class Script {
  steps: AnyStep[] = [];
  cursor = 0;
  running: Task[] = [];
  sealed = false;
  finished = false;
  /** Entities a *different* command took over; later actions on them are skipped. */
  readonly lost = new Set<string>();
  /** What started it: every event its tasks emit carries this (§2.4). */
  cause: Cause;
  /** Run once when it ends, finished or cancelled (a part turned past a whole turn wraps back, §8.1). */
  readonly ends: Array<() => void> = [];
  /** The step language it runs: 1 (v1 lists) or 2 (a bound program's steps, §3). */
  lang: 1 | 2 = 1;
  /** A typed command's (or a hand-written script's) stream of v2 steps (§3.10): what it spawns, builds or takes
   *  off gets the id the server allocated for it, its step's ref. */
  streamed = false;
  /** The world point the player looked at as they started this command (aim.ts, universal rule 19), when a button
   *  gave one: what the command pours, spawns in front of them or drops into an open container lands there. */
  aim?: [number, number, number];
  /** The script whose sub-script task runs this one (`if`, `each`, `use`, `call`, §3.8); null for a command. */
  parent: Script | null = null;
  /** Names bound here: roles, spawned and detached refs, and pick/use/each names. Looked up through the parent
   *  chain, up to the nearest call's scope. */
  readonly vars = new Map<string, Bound>();
  /** A call's script: a callee sees its own roles and names only. */
  scope = false;
  /** The task running this child script. */
  owner?: ScriptOwner;
  /** Where the refs of things a program spawns or takes off persist across its thing's clicks (§3.7). */
  refs?: Map<string, string>;
  /** The program class its steps were bound under: 'thing' programs may name parts (§3.2). */
  cls?: 'shared' | 'thing';
  /** The verb of the program it runs (a call's callee), for cycles and messages. */
  verb?: string;
  /** Engine time when it started (the command time budget, §3.9). */
  t0 = 0;
  /** Reaches running now in this command (counted on the root, §3.9). */
  reaches = 0;
  /** Draws a `chance` test made in this command, so each gets its own number from the command's seeded stream. */
  draws = 0;
  /** Bound steps this command has run (counted on the root, §3.9). */
  stepsRun = 0;
  /** Things this command made: spawned, built or taken off (counted on the root, engine/budget.ts). */
  made = 0;
  /** The budget this command ran over, if any: the engine stops it at the end of the step (engine/budget.ts). */
  over?: 'steps' | 'time' | 'spawns';
  /** Who the command is mostly about: the first living thing it set doing something (says why when it stops). */
  lead?: string;
  constructor(readonly id: string) {
    this.cause = { cmd: id };
  }

  get idle(): boolean {
    return this.running.length === 0 && this.cursor >= this.steps.length;
  }

  /** The command this script belongs to: budgets count on it and claims compare it (§3.8). */
  get root(): Script {
    let s: Script = this;
    while (s.parent) s = s.parent;
    return s;
  }

  /** What a name is bound to, here or in a script this one runs inside (stopping at a call's scope). */
  lookup(name: string): Bound | undefined {
    for (let s: Script | null = this; s; s = s.scope ? null : s.parent) {
      const b = s.vars.get(name);
      if (b) return b;
    }
    return undefined;
  }

  /** The nearest program class bound on the way up (a callee's own). */
  get programClass(): 'shared' | 'thing' {
    for (let s: Script | null = this; s; s = s.parent) if (s.cls) return s.cls;
    return 'thing';
  }

  /** Whether another command took the entity from this script or one it runs inside. */
  isLost(entity: string): boolean {
    for (let s: Script | null = this; s; s = s.parent) if (s.lost.has(entity)) return true;
    return false;
  }

  /** How deep in calls it runs (a command's own steps are depth 0). */
  get callDepth(): number {
    let n = 0;
    for (let s: Script | null = this; s; s = s.parent) if (s.scope) n++;
    return n;
  }
}

/** Makes a step's tasks. It gets v1 actions in v1 scripts and v2 steps in v2 ones (`script.lang`); declared as a
 *  method so a factory written for v1 actions alone (the scheduler tests') still type-checks. */
export type TaskFactory = { make(action: AnyAction, script: Script): Task[] }['make'];

/**
 * Runs scripts concurrently. Each script executes its steps in order; a step's tasks all run together and the next
 * step starts when they are all done or preempted. Tweens claim an (entity, channel) slot; a newer claim preempts
 * the older task so motion never fights. A sub-script task (`if`, `each`, `use`, `call`) owns a child script that it
 * advances in its own update; child scripts are not in `scripts`, so `busy` counts commands only.
 */
export class Scheduler {
  readonly scripts = new Map<string, Script>();
  private readonly channels = new Map<string, { task: Task; script: Script }>();
  private seq = 0;
  private childSeq = 0;
  /** The script being advanced right now (its tasks are starting or updating), else null. */
  current: Script | null = null;

  constructor(private readonly factory: TaskFactory) {}

  start(id = `s${++this.seq}`): Script {
    const s = new Script(id);
    this.scripts.set(id, s);
    return s;
  }

  /** A child script for a sub-script task: v2 steps, run inside `parent` (its names, its command), sealed. */
  child(parent: Script, steps: Step2[], owner?: ScriptOwner): Script {
    const s = new Script(`${parent.root.id}~${++this.childSeq}`);
    s.parent = parent;
    s.lang = 2;
    s.cause = parent.cause;
    s.steps = [...steps];
    s.sealed = true;
    s.t0 = parent.t0;
    if (owner) s.owner = owner;
    return s;
  }

  append(script: Script, step: AnyStep): void {
    if (script.finished) return;
    script.steps.push(step);
  }

  seal(script: Script): void {
    script.sealed = true;
  }

  /** Run a complete script at once. */
  run(steps: ResolvedStep[], id?: string): Script {
    const s = this.start(id);
    for (const st of steps) this.append(s, st);
    this.seal(s);
    return s;
  }

  /** Whether a command's script is still playing. Idle life, minds and bump reactions never count: they never stop. */
  get busy(): boolean {
    for (const s of this.scripts.values()) {
      if (s.id.startsWith('idle_') || s.id.startsWith('rule_') || s.id.startsWith('mind_')) continue;
      if (!s.finished && (s.running.length || s.cursor < s.steps.length)) return true;
    }
    return false;
  }

  /** Whether some task currently owns this channel of an entity. */
  isClaimed(entity: string, channel: Channel): boolean {
    return this.channels.has(`${entity}:${channel}`);
  }

  /** The id of the script whose task owns this channel of an entity, if any. */
  claimant(entity: string, channel: Channel): string | undefined {
    return this.channels.get(`${entity}:${channel}`)?.script.id;
  }

  /** The command (root script) whose task owns this channel of an entity, if any. */
  claimantRoot(entity: string, channel: Channel): string | undefined {
    return this.channels.get(`${entity}:${channel}`)?.script.root.id;
  }

  /** Called by a task when it starts. Preempts whatever held its channels. */
  claim(task: Task, script: Script): void {
    if (task.entity && task.channel) this.claimOne(task, script, task.entity, task.channel);
    for (const c of task.claims ?? []) this.claimOne(task, script, c.entity, c.channel);
  }

  private claimOne(task: Task, script: Script, entity: string, channel: Channel): void {
    const key = `${entity}:${channel}`;
    const prev = this.channels.get(key);
    if (prev && prev.task !== task) {
      prev.task.preempted = true;
      prev.task.cancel?.();
      // a script never takes an entity from its own command (a child from its parent, two branches of one par)
      if (prev.script.root !== script.root) this.lose(prev.script, entity);
    }
    this.channels.set(key, { task, script });
  }

  /** Another command took `entity` from a script: it, and every script it runs inside, skip it from now on, and the
   *  sub-script task running each hears of it on the way up. */
  private lose(script: Script, entity: string): void {
    for (let s: Script | null = script; s; s = s.parent) {
      s.lost.add(entity);
      s.owner?.lost(entity);
    }
  }

  /** Take every channel of `entity` from the tasks holding it (but those of `keep`'s command): they stop, and their
   *  scripts skip it from now on, as when another command takes it (a body that has just died, death.ts). */
  drop(entity: string, keep?: Script): void {
    const pre = `${entity}:`;
    for (const [key, held] of [...this.channels]) {
      if (!key.startsWith(pre) || (keep && held.script.root === keep.root)) continue;
      this.channels.delete(key);
      if (!held.task.preempted) {
        held.task.preempted = true;
        held.task.cancel?.();
      }
      this.lose(held.script, entity);
    }
  }

  /** Let go of a task's channels (it finished, or was cancelled). */
  release(task: Task): void {
    const drop = (entity: string, channel: Channel) => {
      const key = `${entity}:${channel}`;
      if (this.channels.get(key)?.task === task) this.channels.delete(key);
    };
    if (task.entity && task.channel) drop(task.entity, task.channel);
    for (const c of task.claims ?? []) drop(c.entity, c.channel);
  }

  /** Advance all scripts. Returns the ids of scripts that finished this tick. */
  update(dt: number): string[] {
    const finished: string[] = [];
    for (const script of this.scripts.values()) {
      if (script.finished) continue;
      this.current = script;
      try {
        this.advance(script, dt);
      } finally {
        this.current = null;
      }
      if (script.running.length === 0 && script.cursor >= script.steps.length && script.sealed) {
        script.finished = true;
        finished.push(script.id);
        this.end(script);
      }
    }
    for (const id of finished) this.scripts.delete(id);
    return finished;
  }

  /** A child script's share of a tick, run from its sub-script task's update. True when it has ended. */
  advanceChild(child: Script, dt: number): boolean {
    if (child.finished) return true;
    const prev = this.current;
    this.current = child;
    try {
      this.advance(child, dt);
    } finally {
      this.current = prev;
    }
    if (child.idle) {
      child.finished = true;
      if (child.parent) for (const e of child.lost) child.parent.lost.add(e);
      this.end(child);
      return true;
    }
    return false;
  }

  /** Stop a child script: its running tasks are cancelled (a sub-script task cancels its own child in turn). */
  cancelChild(child: Script): void {
    if (child.finished) return;
    const running = child.running;
    child.running = [];
    child.cursor = child.steps.length;
    child.finished = true;
    for (const t of running) {
      if (t.preempted) continue;
      t.preempted = true;
      t.cancel?.();
      this.release(t);
    }
    if (child.parent) for (const e of child.lost) child.parent.lost.add(e);
    this.end(child);
  }

  /** One script's share of a tick: start its next step when the last is done, then run its tasks. */
  advance(script: Script, dt: number): void {
    if (script.running.length === 0 && script.cursor < script.steps.length) this.beginStep(script);
    if (script.running.length) {
      const keep: Task[] = [];
      for (const task of script.running) {
        if (task.preempted) {
          this.release(task);
          continue;
        }
        if (!task.started) {
          task.delay -= dt;
          if (task.delay > 0) {
            keep.push(task);
            continue;
          }
          task.started = true;
          if (task.resolve && !task.resolve()) continue;
          if (task.entity && script.isLost(task.entity)) continue;
          this.claim(task, script);
          if (!task.start()) {
            this.release(task);
            continue;
          }
        }
        if (task.update(dt)) this.release(task);
        else if (!task.preempted) keep.push(task);
        else this.release(task);
      }
      script.running = keep;
    }
  }

  /** A script's end hooks, each once, with the script as the current one (their events carry its cause). */
  private end(script: Script): void {
    const prev = this.current;
    this.current = script;
    try {
      for (const fn of script.ends.splice(0)) fn();
    } finally {
      this.current = prev;
    }
  }

  private beginStep(script: Script): void {
    const step = script.steps[script.cursor++];
    const actions: AnyAction[] = step.op === 'par' ? (step.do as AnyAction[]) : [step];
    for (const action of actions) {
      // a v2 step names roles, not entities: its tasks skip what another command took once they resolve it
      const entity = script.lang === 1 ? (action as { id?: string }).id : undefined;
      if (entity && script.lost.has(entity)) continue;
      for (const task of this.factory(action, script)) script.running.push(task);
    }
  }

  cancel(scriptId: string): void {
    const s = this.scripts.get(scriptId);
    if (!s) return;
    for (const t of s.running) {
      if (t.preempted) continue;
      t.preempted = true;
      t.cancel?.();
      this.release(t);
    }
    s.running = [];
    s.finished = true;
    this.scripts.delete(scriptId);
    this.end(s);
  }

  cancelAll(): void {
    for (const id of [...this.scripts.keys()]) this.cancel(id);
    this.channels.clear();
  }
}
