/**
 * Where a v2 `reach` step lowers to a task (design §3.5, §3.8, §7.4). Every reach the act language runs starts
 * here, through `startReach`.
 *
 * A hand, both hands or the mouth reaching a thing, an anchor, a part or the player runs the analytic IK
 * (engine/ik.ts's ReachTask): it walks up if it must, leans, crouches or bows, holds the pose and takes a loose
 * thing's grip in hand. What the IK does not do yet (a foot or the head, `follow`, `meet`, `bring`, `times` above
 * one, a reach given only an offset) plays the canned clip that fits it instead (a clap for both hands, a
 * facepalm for the face, a salute for the brow, a look for the head, a graze or nod for the mouth, a stomp for a
 * foot, a point for a hand) for the reach's time, and a hand on a loose thing's grip takes it at the end.
 */
import { handsOf } from './hands';
import type { Entity, Vec3 } from '../types';
import type { Engine } from './index';
import type { Script, Task } from './scheduler';
import type { ReachLimb } from '../program/schema';
import type { Target } from '../program/rel';
import { GESTURE_SECONDS, type Gesture } from '../gestures';
import { anchorsOf } from '../figure/anchors';
import { figureOfEntity } from './transform';
import { bodyHeight } from './sizing';
import { pointOf } from '../program/rel';
import { startReach as startIk, type ReachHand, type ReachTask } from './ik';

/** The most reaches one command runs at once (§3.9). */
export const MAX_REACHES = 8;

/**
 * A reach, resolved when its step starts (§3.7): what to reach, as live references (an anchor or parts of an
 * entity, an entity, or the player) that a `follow` reach re-reads every frame with `pointOf` (program/rel.ts).
 */
export interface ReachArgs {
  /** The entity reaching (an occupant reference runs one reach per occupant). */
  actor: string;
  limb: ReachLimb;
  /** Where to reach, in order: `to`, then each `alt` that resolved. The first in reach wins; if none is, the last
   *  is reached as far as the body goes and the reach warns UNREACHABLE (§7.4). Empty with `back`, or with a
   *  reach given only an `off` (from the limb's rest point). */
  targets: Target[];
  /** An offset from the target point, metres, in the actor's frame (+x left, +y up, +z front), measured when the
   *  step started. */
  off?: Vec3;
  /** What goes on the target instead of the palm: a held thing, or an anchor on it (a cup's rim at the mouth). */
  bring?: Target;
  /** The body helps out of reach: a lean, then a crouch and stoop, or a bow. */
  lean: boolean;
  /** Keep solving while the target moves (a door handle during `operate`). */
  follow: boolean;
  /** Both actors' arms go to the midpoint (a handshake): the target is the other's hand. */
  meet: boolean;
  /** Return the limb to its clip pose. */
  back: boolean;
  /** Seconds held at the target. */
  hold: number;
  /** There and back this many times (a clap). */
  times: number;
  /** Seconds to get there (each time); unset, the IK picks (0.4, 0.7 when the body lowers) and a clip 0.5. */
  dur?: number;
  /** Seconds before it starts (the step's `delay`). */
  delay: number;
}

const HAND_OF: Partial<Record<ReachLimb, string>> = { handR: 'handR', hands: 'handR', handL: 'handL' };

/** The canned clip that stands in for a reach, by limb and target. */
function clipFor(engine: Engine, args: ReachArgs, actor: Entity): Gesture {
  const t = args.targets[0];
  const a = t?.k === 'anchor' && t.id === actor.id ? t.a : undefined;
  if (args.limb === 'hands') return 'clap';
  if (args.limb === 'footL' || args.limb === 'footR') return 'stomp';
  if (args.limb === 'head') return 'look';
  if (args.limb === 'mouth') return figureOfEntity(actor)?.rig === 'quad' ? 'graze' : 'nod';
  if (a?.name === 'face' || a?.name === 'chin') return 'facepalm';
  if (a?.type === 'face') return 'salute';
  if (t?.k === 'anchor' && t.a.type === 'hand' && t.id !== actor.id) return 'wave';
  return 'point';
}

/** Whether a reach's grip is a loose thing's to take in hand (not a door's or a lever's, not a building's, not
 *  something bigger than the one reaching). */
function takes(engine: Engine, args: ReachArgs, actor: Entity): Entity | null {
  const t = args.targets[0];
  if (!HAND_OF[args.limb] || args.follow || args.meet || args.back || t?.k !== 'anchor' || t.a.type !== 'grip' || t.id === actor.id) return null;
  const item = engine.world.get(t.id);
  if (!item || item.structure) return null;
  const fig = figureOfEntity(item);
  if (!fig) return null;
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  for (let p = byName.get(t.a.on); p; p = p.parent ? byName.get(p.parent) : undefined) if (p.mover) return null;
  if (bodyHeight(item) > bodyHeight(actor)) return null;
  const hand = HAND_OF[args.limb]!;
  const held = handsOf(engine, actor.id);
  if ([held.both, hand === 'handL' ? held.l : held.r].some((x) => x !== undefined && x !== item.id)) return null;
  const afig = figureOfEntity(actor);
  if (!afig || !anchorsOf(afig).list.some((a) => a.name === hand)) return null;
  return item;
}

const IK_HAND: Partial<Record<ReachLimb, ReachHand>> = { handR: 'R', handL: 'L', hands: 'both', mouth: 'mouth' };

/** A target as the IK takes it: an entity id, an anchor reference (`door_1.handle`) or, where the IK cannot read
 *  the thing's figure (a structure, the player), the point it is at now. */
function ikTarget(engine: Engine, t: Target): string | Vec3 | null {
  if (t.k === 'ent') return t.id;
  const e = t.k === 'player' ? undefined : engine.world.get(t.id);
  if (e && figureOfEntity(e)) {
    if (t.k === 'anchor' && t.a.name) return `${t.id}.${t.a.name}`;
    if (t.k === 'part' && t.parts.length === 1) return `${t.id}.${t.parts[0]}`;
  }
  return pointOf(engine, t)?.at ?? null;
}

/** The IK's arguments for a reach it can do, else null (the clip plays). */
function ikArgs(engine: Engine, args: ReachArgs, actor: Entity) {
  const hand = IK_HAND[args.limb];
  if (!hand || args.follow || args.meet || args.bring || args.times > 1) return null;
  if (args.back) return { actor: args.actor, hand, back: true, ...(args.dur !== undefined ? { dur: args.dur } : {}) };
  const goals = args.targets.map((t) => ikTarget(engine, t)).filter((g): g is string | Vec3 => g !== null);
  if (!goals.length) return null;
  return {
    actor: args.actor,
    hand,
    target: goals[0],
    ...(goals.length > 1 ? { alt: goals.slice(1) } : {}),
    ...(args.off ? { off: args.off } : {}),
    ...(args.lean ? { lean: true } : {}),
    ...(takes(engine, args, actor) ? { grip: true } : {}),
    ...(args.dur !== undefined ? { dur: args.dur } : {}),
    hold: args.hold,
    clip: clipFor(engine, args, actor),
  };
}

/**
 * Start a reach: the tasks that play it. The only call site of reaching in the act language (tasks.ts lowers
 * every `reach` step through here).
 */
export function startReach(engine: Engine, script: Script, args: ReachArgs): Task[] {
  const actor = engine.world.get(args.actor);
  if (!actor) return [];
  const ik = ikArgs(engine, args, actor);
  if (ik) return [new IkReach(script.root, startIk(engine, script, ik), args.delay, engine)];
  if (args.back) return [];
  return [new StubReach(engine, script.root, args)];
}

/** The IK's reach, counted against the command's reach budget while it runs. */
class IkReach implements Task {
  entity: string;
  channel: Task['channel'];
  claims: Task['claims'];
  started = false;
  preempted = false;
  private counted = false;
  constructor(
    private readonly root: Script,
    readonly inner: ReachTask,
    public delay: number,
    private readonly engine: Engine,
  ) {
    this.entity = inner.entity;
    this.channel = inner.channel;
    this.claims = inner.claims;
  }
  start(): boolean {
    if (!this.inner.args.back) {
      if (this.root.reaches >= MAX_REACHES) {
        this.engine.warn('BUDGET_STEPS', `more than ${MAX_REACHES} reaches at once in ${this.root.id}: one is skipped`);
        return false;
      }
      this.root.reaches++;
      this.counted = true;
    }
    this.inner.started = true;
    if (this.inner.start()) {
      const a = this.inner.args;
      if (!a.back) this.engine.emit({ type: 'reach', id: this.entity, hand: a.hand, ...(typeof a.target === 'string' ? { to: a.target } : {}) });
      return true;
    }
    this.end();
    return false;
  }
  update(dt: number): boolean {
    if (!this.inner.update(dt)) return false;
    this.end();
    return true;
  }
  cancel(): void {
    this.inner.preempted = this.preempted;
    this.inner.cancel();
    this.end();
  }
  private end(): void {
    if (this.counted) {
      this.root.reaches--;
      this.counted = false;
    }
  }
}

/** The stand-in reach: the canned clip for the reach's time on the gesture channel. */
class StubReach implements Task {
  entity: string;
  channel = 'gesture' as const;
  delay: number;
  started = false;
  preempted = false;
  private t = 0;
  private dur = 0;
  private name: Gesture = 'point';
  private counted = false;
  constructor(
    private readonly engine: Engine,
    private readonly root: Script,
    private readonly args: ReachArgs,
  ) {
    this.entity = args.actor;
    this.delay = args.delay;
  }
  start(): boolean {
    const actor = this.engine.world.get(this.args.actor);
    if (!actor || this.args.back) return false;
    if (this.root.reaches >= MAX_REACHES) {
      this.engine.warn('BUDGET_STEPS', `more than ${MAX_REACHES} reaches at once in ${this.root.id}: one is skipped`);
      return false;
    }
    this.root.reaches++;
    this.counted = true;
    this.name = clipFor(this.engine, this.args, actor);
    this.dur = Math.max((this.args.dur ?? 0.5) * Math.max(1, this.args.times) + this.args.hold, 0.2);
    const t = this.args.targets[0];
    const follows = this.args.follow && t && t.k !== 'player' ? t.id : undefined;
    this.engine.emit({ type: 'anim', id: actor.id, name: this.name, times: 1, ...(follows ? { follows } : {}) });
    return true;
  }
  update(dt: number): boolean {
    const w = this.engine.world;
    this.t += dt;
    const clip = Math.min(this.dur, GESTURE_SECONDS[this.name]);
    if (w.has(this.entity)) w.trans(this.entity).gesture = { name: this.name, t: Math.min(this.t, clip), dur: clip };
    if (this.t < this.dur) return false;
    this.end();
    // a hand on a loose thing's grip takes it (what a real reach's grip contact will do)
    const actor = w.get(this.entity);
    const item = actor ? takes(this.engine, this.args, actor) : null;
    if (actor && item && item.parent !== actor.id && w.attach(item.id, actor.id, `@${HAND_OF[this.args.limb]}`)) this.engine.emit({ type: 'attach', id: item.id, to: actor.id });
    return true;
  }
  cancel(): void {
    this.end();
  }
  private end(): void {
    if (this.engine.world.has(this.entity)) delete this.engine.world.trans(this.entity).gesture;
    if (this.counted) {
      this.root.reaches--;
      this.counted = false;
    }
  }
}
