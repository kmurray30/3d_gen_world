/**
 * The planner (design "As built (chains, preconditions and agendas)"): a verb declares the conditions that must hold
 * before its steps run (`Program.pre`, in the condition language), and when a `call` starts the engine makes each
 * one hold that does not, by backward chaining through a fixed table of achievers:
 *
 *   held X by A      -> A picks X up (pick_up's own preconditions free a hand and open what X is shut in)
 *   handfree A [X]   -> a small thing in A's working hand goes to the other hand; else what is in the way is put
 *                       down nearby (both hands, for a thing carried in both arms)
 *   loose X          -> A opens what X is shut in (milk in the refrigerator)
 *   open C           -> A opens C
 *   standing A       -> A gets off what it rides, or stands up from its seat
 *   not mounted A    -> A gets off
 *   near [A, T]      -> A walks over (round the other side on the second try)
 *   not held X by A  -> A puts X down
 *   filled X         -> A fills X at the nearest water (sim/liquids.ts): a well, a fountain, a pond, a sink
 *
 * The achievers are `call`s and plain steps with the things' ids in them, worked out from the world as it is when
 * the call starts, and each one plans its own verb's preconditions when it starts in turn (so a whirl's pick-up
 * frees a hand first). Nesting is bounded by the call depth (MAX_CALL_DEPTH, 4). Everything is in a fixed order of
 * ids and conditions, with no random draws, so replays and digests stay the same.
 *
 * When a condition cannot be made to hold (too heavy, not there, hands full, the way shut), the actor says why in a
 * bubble, the verb is not done (PLAN_FAILED, an outcome) and the failure is remembered for the command: a later
 * precondition that needs the same thing fails without a second bubble, and the command's steps that act on what
 * the failed verb would have acted on (the arm that was not cut off) are skipped. The rest of the chain goes on.
 * An `planFail` event goes out for the client's optional model repair (client/app/repair.ts).
 */
import type { Entity } from '../types';
import type { Engine } from './index';
import type { Script } from './scheduler';
import type { Cond, Step2 } from '../program/schema';
import { canLift, entitiesOf, evalCond } from '../program/rel';
import { handsOf, mountedOn, shutIn, standing, twoHanded } from './hands';
import { PLAYER_BODY, REACH_M } from './body';
import { nearestWater } from '../sim/liquids';

/** How far an NPC goes for water to fill an empty vessel (metres). */
const WATER_SEARCH_M = 60;

/** A failure the command remembers: what could not be done, by whom, and why (what they said). */
export interface PlanFailure {
  actor: string;
  verb: string;
  /** The call's roles, as entity ids. */
  roles: Record<string, string>;
  reason: string;
  /** The condition that failed, its things as ids. */
  cond: string;
}

/** A command's planning memory: failures so far, by the condition or call they were for. */
interface PlanMemo {
  failed: Map<string, string>;
  /** Things a failed verb would have acted on (its roles but its actor): steps on them are skipped. */
  lost: Set<string>;
  list: PlanFailure[];
}
const memos = new WeakMap<Script, PlanMemo>();

/** The command's planning memory (made on first use). */
export function memoOf(script: Script): PlanMemo {
  const root = script.root;
  let m = memos.get(root);
  if (!m) memos.set(root, (m = { failed: new Map(), lost: new Set(), list: [] }));
  return m;
}

/** The failures a command has had (tests and traces). */
export function planFailures(script: Script): readonly PlanFailure[] {
  return memos.get(script.root)?.list ?? [];
}

/** Whether a command step acting on `id` depends on a verb of the same command that failed. */
export function dependsOnFailure(script: Script, id: string): boolean {
  return !!memos.get(script.root)?.lost.has(id);
}

/** What an achiever does: steps to run (then the condition is checked again), or a failure to say. */
export type Achieved = { steps: Step2[] } | { fail: string; silent?: boolean };

const idOf = (engine: Engine, script: Script, ref: string): string | undefined => {
  const got = entitiesOf(engine, script, ref, true);
  return 'error' in got ? undefined : got.ids[0];
};

/** A thing's name for a bubble: its label, else its word (a piece by what it is: "arm"). */
function nameOf(e: Entity | undefined): string {
  if (!e) return 'it';
  const w = e.word.includes('#') ? e.word.slice(e.word.indexOf('#') + 1) : e.label || e.word;
  return w.replace(/[A-Z]$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

/** A condition with its role names replaced by the ids they stand for: the memo's key. */
export function condKey(engine: Engine, script: Script, c: Cond): string {
  return JSON.stringify(c, (k, v) => (typeof v === 'string' && k !== 'key' && k !== 'eq' ? (idOf(engine, script, v) ?? v) : v));
}

/** A call's memo key. */
export const callKey = (verb: string, roles: Record<string, string>) => `call:${verb}:${Object.keys(roles).sort().map((k) => `${k}=${roles[k]}`).join(',')}`;

/**
 * Whether a precondition holds now. The player's body acts from afar (body.ts): within REACH_M of what it works on
 * it is near enough, and where it sits or stands it does things from there.
 */
export function preHolds(engine: Engine, script: Script, c: Cond): boolean {
  const body = (ref: string) => idOf(engine, script, ref) === PLAYER_BODY && engine.bodyRooted(PLAYER_BODY);
  if ('near' in c && body(c.near[0])) {
    const a = engine.world.get(PLAYER_BODY), b = engine.world.get(idOf(engine, script, c.near[1]) ?? '');
    if (a && b) {
      const p = engine.world.worldPos(a), q = engine.world.worldPos(b);
      if (Math.hypot(p[0] - q[0], p[2] - q[2]) <= REACH_M) return true;
    }
  }
  if ('standing' in c && body(c.standing)) return true;
  return evalCond(engine, script, c);
}

/** Put `item` down (a call) unless the command already failed to. */
const putDown = (actor: string, item: string): Step2 => ({ op: 'call', verb: 'put_down', roles: { self: actor, item } });

/** The steps that free `actor`'s working hand for `item` (both hands for one carried in both arms), or null when
 *  nothing they hold can be moved. */
export function freeHandSteps(engine: Engine, actor: string, item?: string): Step2[] | null {
  const a = engine.world.get(actor);
  if (!a) return null;
  const h = handsOf(engine, actor);
  if (!h.rName) return null;
  const it = item ? engine.world.get(item) : undefined;
  const two = !!it && twoHanded(engine, a, it);
  const out: Step2[] = [];
  if (h.both && h.both !== item) out.push(putDown(actor, h.both));
  if (h.r && h.r !== item) {
    const r = engine.world.get(h.r);
    const small = !!r && !twoHanded(engine, a, r);
    if (!two && small && !h.l && h.lName) {
      // a small thing goes to the other hand: the left hand comes over to take it
      out.push(
        { op: 'reach', id: actor, limb: 'handL', to: `${actor}@hand:r`, dur: 0.25 },
        { op: 'attach', id: h.r, to: actor, where: `${actor}@hand:l` },
        { op: 'reach', id: actor, limb: 'handL', back: true, dur: 0.25 },
      );
    } else out.push(putDown(actor, h.r));
  }
  if (two && h.l && h.l !== item) out.push(putDown(actor, h.l));
  return out.length ? out : null;
}

/**
 * The achiever for a precondition that does not hold: steps that should make it hold, or why it cannot. `actor` is
 * the call's `self`, `attempt` how many times this condition was tried already (the second try goes another way).
 */
export function achieve(engine: Engine, script: Script, actor: string, c: Cond, attempt: number): Achieved {
  const w = engine.world;
  const memo = memoOf(script);
  const thing = (ref: string) => idOf(engine, script, ref);
  const failedCall = (verb: string, roles: Record<string, string>): Achieved | null => {
    const why = memo.failed.get(callKey(verb, roles));
    return why !== undefined ? { fail: why, silent: true } : null;
  };
  const call = (verb: string, roles: Record<string, string>): Achieved => failedCall(verb, roles) ?? { steps: [{ op: 'call', verb, roles }] };
  if ('not' in c) {
    const n = c.not;
    if ('mounted' in n) {
      const who = thing(n.mounted);
      const m = who ? mountedOn(engine, who) : undefined;
      return who && m ? (attempt ? { fail: "I can't get down!" } : call('dismount', { self: who, target: m.id })) : { fail: "I can't get down!" };
    }
    if ('held' in n) {
      const item = thing(n.held), by = thing(n.by);
      return item && by && !attempt ? call('put_down', { self: by, item }) : { fail: "I can't let go!" };
    }
    return { fail: "I can't do that." };
  }
  if ('held' in c) {
    const item = thing(c.held), by = thing(c.by);
    const e = item ? w.get(item) : undefined, b = by ? w.get(by) : undefined;
    if (!e || !b) return { fail: `Where's the ${c.held}?` };
    const holdable = engine.props(e)?.flags?.includes('holdable') && e.state.stuck !== true;
    // too heavy: they try (pick_up strains at it and says so), and that is that
    if (!canLift(engine, b, e)) return attempt || !holdable ? { fail: "It's too heavy!", silent: !!attempt } : call('pick_up', { self: b.id, item: e.id });
    if (!holdable) return { fail: `I can't pick up the ${nameOf(e)}!` };
    if (attempt >= 2) return { fail: `I can't get the ${nameOf(e)}!` };
    return call('pick_up', { self: b.id, item: e.id });
  }
  if ('handfree' in c) {
    const by = thing(c.handfree), item = c.for !== undefined ? thing(c.for) : undefined;
    const steps = by && attempt < 2 ? freeHandSteps(engine, by, item) : null;
    return steps ? { steps } : { fail: 'My hands are full!' };
  }
  if ('loose' in c) {
    const item = thing(c.loose);
    const box = item ? shutIn(engine, item) : undefined;
    if (!box) return { fail: `Where's the ${c.loose}?` };
    return attempt ? { fail: `The ${nameOf(box)} won't open!` } : call('open', { self: actor, target: box.id });
  }
  if ('open' in c) {
    const box = thing(c.open);
    return box && !attempt ? call('open', { self: actor, target: box }) : { fail: `The ${nameOf(box ? w.get(box) : undefined)} won't open!` };
  }
  if ('standing' in c) {
    const who = thing(c.standing);
    const e = who ? w.get(who) : undefined;
    if (!e || e.state.knocked_out === true || e.state.dead === true || attempt) return { fail: "I can't get up!" };
    const m = mountedOn(engine, e.id);
    return m ? call('dismount', { self: e.id, target: m.id }) : call('stand_up', { self: e.id });
  }
  if ('near' in c) {
    const who = thing(c.near[0]), to = thing(c.near[1]);
    if (!who || !to) return { fail: `Where's the ${c.near[1]}?` };
    if (attempt >= 2) return { fail: "I can't get there!" };
    // round the other side on the second try
    return { steps: [{ op: 'move', id: who, to: { rel: attempt ? 'behind' : 'near', of: to, dist: 'close' }, style: 'walk' }] };
  }
  if ('filled' in c) {
    // an empty vessel is filled first, at the nearest water: an NPC walks there; the player's body only where it
    // stands (within reach), else they say it is empty
    const item = thing(c.filled);
    const e = item ? w.get(item) : undefined;
    if (!e) return { fail: `Where's the ${c.filled}?` };
    if (attempt) return { fail: `The ${nameOf(e)} is empty!` };
    const src = nearestWater(engine, w.get(actor) ?? e, actor === PLAYER_BODY ? REACH_M : WATER_SEARCH_M);
    return src ? call('fill', { self: actor, item: e.id, source: src.id }) : { fail: `The ${nameOf(e)} is empty!` };
  }
  if ('all' in c) {
    const first = c.all.find((x) => !preHolds(engine, script, x));
    return first ? achieve(engine, script, actor, first, attempt) : { steps: [] };
  }
  return { fail: "I can't do that." };
}

/** Remember a failure on the command, mark what it would have acted on, and tell the world. */
/**
 * Why no program of a verb binds its roles, as the actor would say it: the thing it is to hold (`item`, else
 * `tool`) is too heavy for them or cannot be held. Null when that is not it (the caller only warns).
 */
export function whyNoProgram(engine: Engine, actor: string | undefined, roles: Record<string, string[]>): string | null {
  const w = engine.world;
  const by = actor ? w.get(actor) : undefined;
  if (!by || (by.kind !== 'human' && by.kind !== 'humanoid')) return null;
  for (const role of ['item', 'tool']) {
    const e = roles[role]?.[0] !== undefined ? w.get(roles[role][0]) : undefined;
    if (!e || e.parent === by.id) continue;
    if (!canLift(engine, by, e)) return "It's too heavy!";
    if (!engine.props(e)?.flags?.includes('holdable') || e.state.stuck === true) return `I can't pick up the ${nameOf(e)}!`;
  }
  return null;
}

export function noteFailure(engine: Engine, script: Script, f: PlanFailure, key: string): void {
  const memo = memoOf(script);
  memo.list.push(f);
  memo.failed.set(key, f.reason);
  memo.failed.set(callKey(f.verb, f.roles), f.reason);
  for (const [role, id] of Object.entries(f.roles).sort()) if (role !== 'self' && id !== f.actor) memo.lost.add(id);
  engine.warn('PLAN_FAILED', `${f.actor} could not ${f.verb}: ${f.reason} (${f.cond})`);
  engine.emit({ type: 'planFail', cmd: script.root.id, actor: f.actor, verb: f.verb, roles: { ...f.roles }, reason: f.reason });
}

/** Whether a precondition already failed in this command (its bubble was said): fail again without one. */
export function failedBefore(script: Script, key: string): string | undefined {
  return memos.get(script.root)?.failed.get(key);
}

/** Whether `id` is busy with the planner's own steps' things (for tests). */
export const _test = { nameOf, callKey };
