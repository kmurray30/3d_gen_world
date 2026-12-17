/**
 * Agendas (design "As built (chains, preconditions and agendas)"): lasting goals with triggers. A typed command's
 * `goal` step gives an actor a goal: steps to do (usually `call`s, which plan their own preconditions) and when to
 * do them: `when` a condition comes true, `at` a time of the world's clock, `every` day or every so many seconds,
 * `after` an actor is done with what it is doing (the same actor: "then", a queue), `follows` another goal by name,
 * `until` a condition comes true (it repeats till then). Each firing runs the steps as a script of its own
 * (`goal_<id>_<run>`), bound like a typed command's steps.
 *
 * Priorities: a player's command comes first (a goal waits while a command has its actor busy, and one a command
 * takes its actor from goes back to waiting and starts again once the actor is free), then goals (one at a time per
 * actor, in id order), then idle life (which leaves an actor with a running goal alone).
 *
 * The agenda and the clock are world state: saved with the world (`World.agenda`, `World.clock`) and in the digest.
 * Nothing here draws a random number or reads real time: it steps with the engine, in goal id order, so a replay of
 * the command log runs the same goals at the same ticks.
 */
import type { Engine } from './index';
import type { Script } from './scheduler';
import type { Goal2, Step2 } from '../program/schema';
import { CLOCK_TIME, DAY_TIMES } from '../program/schema';
import type { GoalState, TimeOfDay } from '../types';
import { evalCond } from '../program/rel';

/** Clock minutes that pass for each second of game time: a day is 24 minutes long. */
export const CLOCK_RATE = 1;
/** Minutes in a day. */
export const DAY = 24 * 60;
/** Where the clock starts in a world with none: noon on the first day. */
export const CLOCK_START = 12 * 60;
/** The most goals a world keeps (done ones are dropped first). */
export const MAX_GOALS = 48;
/** The clock time each sky stands for: setting the sky moves the clock on to it. */
export const SKY_CLOCK: Record<TimeOfDay, number> = { dawn: 6 * 60, day: 12 * 60, sunset: 18 * 60, night: 22 * 60 };

/** A time a goal names, as minutes after midnight. */
export function clockMinutes(at: string): number {
  if (at in DAY_TIMES) return DAY_TIMES[at as keyof typeof DAY_TIMES];
  if (!CLOCK_TIME.test(at)) return 0;
  const [h, m] = at.split(':').map(Number);
  return h * 60 + m;
}

/** The first time of day `tod` (minutes) at or after `now` (absolute minutes). */
function nextAt(now: number, tod: number): number {
  const day = Math.floor(now / DAY) * DAY;
  return day + tod >= now ? day + tod : day + DAY + tod;
}

/** "HH:MM" for a clock (absolute minutes). */
export function clockText(m: number): string {
  const t = ((Math.floor(m) % DAY) + DAY) % DAY;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/** A goal for the model's world view: who, its name, what triggers it and what it does, in one short line. */
export function goalLine(g: GoalState): string {
  const parts: string[] = [];
  if (g.at !== undefined) parts.push(`at ${clockText(g.at)}`);
  if (g.every !== undefined) parts.push(g.every === 'day' ? 'every day' : `every ${g.every}s`);
  if (g.after) parts.push(`after ${g.after}`);
  if (g.follows) parts.push(`after goal ${g.follows}`);
  if (g.when) parts.push(`when ${JSON.stringify(g.when)}`);
  if (g.until) parts.push(`until ${JSON.stringify(g.until)}`);
  if (g.times) parts.push(`${g.times} times`);
  const verbs = g.do.map((st) => (st.op === 'call' ? st.verb : st.op)).join(', ');
  return `${g.who}${g.name ? ` "${g.name}"` : ''}: ${verbs}${parts.length ? ` (${parts.join(', ')})` : ''}${g.state === 'run' ? ' [doing it now]' : ''}`.slice(0, 160);
}

const num = (id: string) => Number(id.slice(1)) || 0;

export class Agenda {
  constructor(private readonly engine: Engine) {}

  private get goals(): GoalState[] {
    return this.engine.world.agenda;
  }

  /** A command's `goal` step: give the actor a goal (or, with `stop`, drop its goals). */
  add(step: Goal2, who: string, cmd: string, names?: Record<string, string[]>): GoalState | null {
    const w = this.engine.world;
    if (step.stop) {
      this.stop(who, step.name);
      return null;
    }
    // the dead have no goals (death.ts)
    if (!step.do?.length || !w.has(who) || w.get(who)?.state.dead === true) return null;
    const g: GoalState = {
      id: `g${++w.goalSeq}`,
      who,
      cmd,
      do: structuredClone(step.do),
      ...(names && Object.keys(names).length ? { names } : {}),
      state: 'wait',
      runs: 0,
      ...(step.name ? { name: step.name } : {}),
      ...(step.when ? { when: structuredClone(step.when), armed: true } : {}),
      ...(step.until ? { until: structuredClone(step.until) } : {}),
      ...(step.after ? { after: step.after } : {}),
      ...(step.follows ? { follows: step.follows, base: this.runsOf(step.follows) } : {}),
      ...(step.times ? { times: step.times } : {}),
      ...(step.every !== undefined ? { every: step.every } : {}),
    };
    if (step.at !== undefined) g.at = clockMinutes(step.at);
    // when it is due first: at its time of day (today's if that is still to come); an interval, now
    if (g.at !== undefined) g.due = nextAt(w.clock, g.at);
    else if (typeof g.every === 'number') g.due = w.clock;
    else if (g.every === 'day') g.due = w.clock;
    this.goals.push(g);
    this.prune();
    return g;
  }

  /** Drop an actor's goals (the named one only), stopping what they run. */
  stop(who: string, name?: string): void {
    for (const g of this.goals) {
      if (g.who !== who || g.state === 'done' || (name && g.name !== name)) continue;
      this.cancelRun(g);
      g.state = 'done';
    }
  }

  /** Whether a goal of the actor's is running now (idle life leaves it be). */
  running(who: string): boolean {
    return this.goals.some((g) => g.who === who && g.state === 'run');
  }

  /** The runs of the latest goal of that name (-1 when there is none). */
  private runsOf(name: string): number {
    for (let i = this.goals.length - 1; i >= 0; i--) if (this.goals[i].name === name) return this.goals[i].runs;
    return -1;
  }

  private named(name: string): GoalState | undefined {
    for (let i = this.goals.length - 1; i >= 0; i--) if (this.goals[i].name === name) return this.goals[i];
    return undefined;
  }

  /** Keep at most MAX_GOALS, dropping done ones first, oldest first. */
  private prune(): void {
    const list = this.goals;
    while (list.length > MAX_GOALS) {
      const i = list.findIndex((g) => g.state === 'done');
      list.splice(i >= 0 ? i : 0, 1);
    }
  }

  /** Whether a goal repeats: on an interval or daily, until a condition, or for a number of times. */
  private repeats(g: GoalState): boolean {
    return g.every !== undefined || (g.until !== undefined && g.at === undefined && g.when === undefined) || (g.times ?? 1) > 1;
  }

  /** The script a goal reads its conditions in: none (its things are named by id, as in a typed command). */
  private readonly noScript: Script | null = null;

  /** Whether a command other than `except` has the actor busy (a goal's own runs do not count). */
  private commanded(who: string, except: string): boolean {
    const set = this.engine.involved.get(who);
    if (!set) return false;
    for (const sid of set) {
      if (sid === except || sid.startsWith('goal_')) continue;
      const s = this.engine.scheduler.scripts.get(sid);
      if (s && !s.finished) return true;
    }
    return false;
  }

  /** Whether the goal's triggers all hold now (gates that opened once stay open). */
  private due(g: GoalState): boolean {
    const e = this.engine;
    if (g.resume) return true;
    if (g.follows !== undefined && !g.gate) {
      const f = this.named(g.follows);
      if (f && f.state !== 'done' && f.runs <= (g.base ?? -1)) return false;
      g.gate = true;
    }
    if (g.after !== undefined && !g.afterDone) {
      if (e.world.has(g.after) && !e.actorIdle(g.after, g.cmd)) return false;
      g.afterDone = true;
    }
    if (g.due !== undefined && e.world.clock < g.due) return false;
    if (g.when) {
      const holds = evalCond(e, this.noScript, g.when);
      if (!holds) {
        g.armed = true;
        return false;
      }
      if (!g.armed) return false;
    }
    return true;
  }

  /** Start a goal's steps as a script of its own (not an input: the goal fires the same way in a replay). */
  private fire(g: GoalState): void {
    const e = this.engine;
    const sid = `goal_${g.id}_${g.runs + 1}`;
    g.state = 'run';
    g.script = sid;
    delete g.resume;
    if (g.when) g.armed = false;
    const s = e.openGoal(sid, g.who, g.cmd, g.names);
    for (const st of g.do) e.append(s, structuredClone(st) as Step2);
    e.seal(s);
  }

  private cancelRun(g: GoalState): void {
    if (g.state === 'run' && g.script) this.engine.scheduler.cancel(g.script);
    delete g.script;
  }

  /** Each logic step: the clock moves on, and goals stop, end, wait or start, in id order. */
  tick(dt: number): void {
    const e = this.engine;
    const w = e.world;
    w.clock += dt * CLOCK_RATE;
    if (!this.goals.length) return;
    const list = [...this.goals].sort((a, b) => num(a.id) - num(b.id));
    for (const g of list) {
      if (g.state === 'done') continue;
      if (!w.has(g.who) || w.get(g.who)?.state.dead === true) {
        this.cancelRun(g);
        g.state = 'done';
        continue;
      }
      if (g.until && evalCond(e, this.noScript, g.until)) {
        this.cancelRun(g);
        g.state = 'done';
        continue;
      }
      if (g.state === 'run') {
        const s = g.script ? e.scheduler.scripts.get(g.script) : undefined;
        if (s && !s.finished && s.isLost(g.who)) {
          // a command took the actor: stop, and start again once it is free
          this.cancelRun(g);
          g.state = 'wait';
          g.resume = true;
          continue;
        }
        if (s && !s.finished) continue;
        // a run ended
        delete g.script;
        g.runs++;
        g.state = 'wait';
        if (!this.repeats(g) || (g.times !== undefined && g.runs >= g.times)) {
          g.state = 'done';
          continue;
        }
        if (typeof g.every === 'number') g.due = Math.max(w.clock, (g.due ?? w.clock) + g.every * CLOCK_RATE);
        else if (g.every === 'day') g.due = g.at !== undefined ? nextAt(w.clock + 1, g.at) : (g.due ?? w.clock) + DAY;
        continue;
      }
      if (!this.due(g)) continue;
      // a command first; one goal at a time per actor
      if (this.commanded(g.who, g.cmd)) continue;
      if (this.goals.some((o) => o !== g && o.who === g.who && o.state === 'run')) continue;
      this.fire(g);
    }
  }

  /** The sky was set: the clock moves on to the next time that sky stands for (dawn, noon, sunset, night). */
  skyChanged(time: TimeOfDay): void {
    const w = this.engine.world;
    w.clock = nextAt(w.clock, SKY_CLOCK[time]);
  }
}
