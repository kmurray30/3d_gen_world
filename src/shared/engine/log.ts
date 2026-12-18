/**
 * The command log (§7.6): every input that changes shared state, stamped with the logic tick it applies at. An
 * entry stamped `t` was taken in after `t` logic steps had run, so it applies before step `t + 1`: replaying the
 * entries onto the same world at the same ticks, with the fixed step, gives the same world digest on the same
 * engine build. What goes in is what comes from outside the engine: a typed command (its text, then its streamed
 * steps as they arrived, then the end of its stream), clicks and pokes, the player's bumps, position and
 * view, what they take into their hands, swing and let go of, the body a command gives them and their taking it back, a
 * driven vehicle's pose, and the time of day. Inputs on local things (traffic) are never logged.
 */
import type { ResolvedStep } from '../schema';
import type { Program, Step2 } from '../program/schema';
import type { StepResolutions } from '../program/streamed';
import type { TimeOfDay, Vec3, World } from '../types';
import type { Bump } from './collide';
import type { Cause } from './codes';
import { Engine, type FreeHow, type ReleaseHow } from './index';

export type LogInput =
  /** A command's script opens (a typed command carries its text; a hand-written script none). `lang` 1 is the
   *  player's driving's v1 script; a typed command streams v2. */
  | { type: 'open'; id: string; text?: string; cause?: Cause; lang?: 1; aim?: Vec3 }
  /** One validated step of an open script, as it arrived, with what the server resolved for it. */
  | { type: 'step'; id: string; step: ResolvedStep | Step2; res?: StepResolutions }
  /** The script's stream ended. */
  | { type: 'seal'; id: string }
  /** A click or tap on a thing (on a part of it). */
  | { type: 'poke'; id: string; part?: string }
  /** What the player (on foot or at the wheel) ran into. */
  | { type: 'bump'; bumps: Bump[] }
  /** Where the player stands and looks. */
  | { type: 'player'; pos: Vec3; yaw: number; pitch: number }
  /** A vehicle a player drives, where its driving put it (the driving itself runs on the client until it moves
   *  into the step). */
  | { type: 'vehicle'; id: string; pos: Vec3; yaw: number }
  /** What the player's pad says to the thing they ride (ride.ts): speed and turn, until it changes. */
  | { type: 'steer'; throttle: number; turn: number }
  /** The time of day was changed by hand. */
  | { type: 'sky'; time: TimeOfDay }
  /** A program the server sent for a later `call` to pin (§4.8): learnt into the engine's library. */
  | { type: 'program'; body: Program }
  /** The player took a thing into their hands. */
  | { type: 'hold'; id: string }
  /** The player let go of what they carry: dropped, put on a thing, thrown or eaten. */
  | { type: 'release'; how: ReleaseHow; onto?: string; at?: Vec3 }
  /** The player swung what they hold where they face (engine/swing.ts); `at` is the point they looked at, if any. */
  | { type: 'swing'; at?: Vec3 }
  /** A command made the player do something: they get a body (body.ts), this person at this height. */
  | { type: 'embody'; word: string; heightM: number }
  /** The player took their body back: they fought the command off (`struggle`), or moved to get up from where it
   *  sits (`stand`). */
  | { type: 'free'; how: FreeHow };

export type LogEntry = LogInput & { tick: number };

export interface CommandLogJson {
  end: number;
  entries: LogEntry[];
}

/** Inputs in the order they were taken in, never earlier than the one before. */
export class CommandLog {
  readonly entries: LogEntry[] = [];
  /** How many logic steps the log covers (the recording engine's tick when it last stepped). */
  end = 0;

  push(tick: number, input: LogInput): void {
    const last = this.entries[this.entries.length - 1];
    if (last && tick < last.tick) throw new Error(`command log: tick ${tick} after tick ${last.tick}`);
    this.entries.push({ ...input, tick });
    if (tick > this.end) this.end = tick;
  }

  toJSON(): CommandLogJson {
    return { end: this.end, entries: this.entries };
  }

  static from(json: CommandLogJson): CommandLog {
    const log = new CommandLog();
    for (const e of json.entries) {
      const { tick, ...input } = e;
      log.push(tick, structuredClone(input) as LogInput);
    }
    log.end = Math.max(log.end, json.end);
    return log;
  }
}

/** Take one logged input into an engine, through the same entry point that took it in live. */
export function applyInput(engine: Engine, input: LogInput): void {
  switch (input.type) {
    case 'open':
      engine.open(input.id, input.text, input.cause, input.lang ?? 2, input.aim);
      return;
    case 'step': {
      const s = engine.inputScript(input.id);
      if (s) engine.append(s, input.step, input.res);
      return;
    }
    case 'seal': {
      const s = engine.inputScript(input.id);
      if (s) engine.seal(s);
      return;
    }
    case 'poke':
      engine.poke(input.id, input.part);
      return;
    case 'bump':
      engine.bump(input.bumps);
      return;
    case 'player':
      engine.movePlayer(input.pos, input.yaw, input.pitch);
      return;
    case 'vehicle':
      engine.vehicle(input.id, input.pos, input.yaw);
      return;
    case 'steer':
      engine.steer(input.throttle, input.turn);
      return;
    case 'sky':
      engine.setSky(input.time);
      return;
    case 'program':
      engine.learnProgram(input.body);
      return;
    case 'hold':
      engine.hold(input.id);
      return;
    case 'release':
      engine.release(input.how, input.onto, input.at);
      return;
    case 'swing':
      engine.swing(input.at);
      return;
    case 'embody':
      engine.embody({ word: input.word, heightM: input.heightM });
      return;
    case 'free':
      engine.free(input.how);
      return;
  }
}

/**
 * Replay a log onto an engine that has run no steps yet (made on the world the log was recorded on), up to tick
 * `until`: at each tick its inputs go in, then the step runs. `onStep` runs after each step (a simulated client
 * moves its own traffic there).
 */
export function replayOnto(engine: Engine, log: CommandLog, until = log.end, onStep?: (engine: Engine) => void): Engine {
  if (engine.tick !== 0) throw new Error(`command log: replay needs a fresh engine (this one is at tick ${engine.tick})`);
  engine.fixedStep = true;
  const list = log.entries;
  let i = 0;
  for (;;) {
    while (i < list.length && list[i].tick === engine.tick) {
      const { tick: _tick, ...input } = list[i++];
      applyInput(engine, input as LogInput);
    }
    if (engine.tick >= until) break;
    engine.step();
    onStep?.(engine);
  }
  return engine;
}

/** A fresh engine on the world, with the log replayed onto it (idle life as the recording engine had it). */
export function replay(world: World, log: CommandLog, opts: { until?: number; idle?: boolean; onStep?: (engine: Engine) => void } = {}): Engine {
  const engine = new Engine(world);
  engine.idle.enabled = opts.idle ?? true;
  return replayOnto(engine, log, opts.until ?? log.end, opts.onStep);
}
