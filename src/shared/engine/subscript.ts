/**
 * Sub-script tasks (design §3.8): `if`, `each`, `use` and `call` run their steps as a child script that the task
 * advances in its own update. A child runs inside its parent's command: its claims never take an entity from its
 * own command, the names it looks up go through its parent (up to a call's scope), and when it ends its `lost` set
 * merges into the parent's. A child claims no channel itself and is not in `scheduler.scripts`, so `busy` still
 * counts commands only. Cancelling the task cancels the child's running tasks, then runs the task's `fin` (a
 * `use` lets go of its place), in a `finally`.
 */
import type { Entity, Vec3 } from '../types';
import type { Engine } from './index';
import type { Bound, Channel, Script, ScriptOwner, Task } from './scheduler';
import type { Cond, StepOf } from '../program/schema';
import { MAX_CALL_DEPTH, bindProgram, type BoundProgram } from '../program/bind';
import { isDead, isDown, refuseDead } from './death';
import { prankSteps } from '../program/mischief';
import { SOCIAL_VERBS, remembers } from '../mind/memory';
import { eatAfter, eatAfterSteps, fizzleSteps, outOfOrder } from '../sim/appliances';
import { achieve, callKey, condKey, failedBefore, noteFailure, preHolds, whyNoProgram, type Achieved } from './plan';
import { entitiesOf, evalCond, fitsAt, freeFor, itemExtents, pointOf, resolveRef, extentsOf, type Target } from '../program/rel';
import { parseAnchorRef, partsOfKind, type FigAnchor } from '../figure/anchors';
import { figureOfEntity, isSolidFigure } from './transform';
import { footprintRadius } from './sizing';
import { moverBody, type MoverBody } from './collide';
import { DETOUR, DETOUR_S, Steer } from './steer';
import { endTravel, gaitSpeed, travel } from './gait';
import { COMES_OVER, EYE_CLEAR_M, SOCIAL_GAP, SOCIAL_GAP_ELSE, clearWay, socialSpot, standSpot } from './approach';
import { PLAYER_BODY } from './body';
import { restGeometry } from '../figure/kinds';
import { restFacing } from '../figure/pose';
import { limbReach, limbsOf } from '../figure/limbs';
import { slotsOf } from './occupancy';
import { lerpAngle } from './facing';
import { easeInOut } from './math';
import { strikeSweep } from './swing';

/** The most members an `each` runs for (§3.9). */
export const MAX_EACH = 8;

abstract class SubScriptTask implements Task, ScriptOwner {
  entity?: string;
  channel?: Channel;
  delay = 0;
  started = false;
  preempted = false;
  protected child: Script | null = null;
  /** Ended early (its actor taken, its place gone): the next update finishes it. */
  protected ended = false;
  constructor(
    protected readonly engine: Engine,
    protected readonly script: Script,
  ) {}
  abstract start(): boolean;
  update(dt: number): boolean {
    if (this.ended) return true;
    if (!this.child) return this.idle();
    if (this.engine.scheduler.advanceChild(this.child, dt)) {
      this.child = null;
      return this.next();
    }
    return false;
  }
  /** Its child ended: start another (each), or finish. */
  protected next(): boolean {
    this.fin();
    return true;
  }
  /** No child running (a use waiting for its grant). */
  protected idle(): boolean {
    this.fin();
    return true;
  }
  /** A child script for these steps, run inside this task's script. */
  protected run(steps: StepOf<'if'>['then'], vars?: Array<[string, Bound]>): Script {
    const c = this.engine.scheduler.child(this.script, steps, this);
    for (const [k, v] of vars ?? []) c.vars.set(k, v);
    this.child = c;
    return c;
  }
  cancel(): void {
    try {
      if (this.child) this.engine.scheduler.cancelChild(this.child);
      this.child = null;
    } finally {
      this.fin();
    }
  }
  /** Another command took one of the entities a script inside this one acts on. */
  lost(_entity: string): void {}
  /** What it lets go of however it ends (finish, failure, removal, preemption). */
  protected fin(): void {}
}

/** `if`: the condition is evaluated when the step starts; the chosen branch runs as the child. */
export class IfTask extends SubScriptTask {
  constructor(
    engine: Engine,
    script: Script,
    private readonly step: StepOf<'if'>,
  ) {
    super(engine, script);
  }
  start(): boolean {
    const branch = evalCond(this.engine, this.script, this.step.cond) ? this.step.then : (this.step.else ?? []);
    if (!branch.length) return false;
    this.run(branch);
    return true;
  }
}

/** `each`: the set is fixed when the step starts (at most 8 members); `do` runs once per member, in order. */
export class EachTask extends SubScriptTask {
  private members: Bound[] = [];
  private i = 0;
  constructor(
    engine: Engine,
    script: Script,
    private readonly step: StepOf<'each'>,
  ) {
    super(engine, script);
  }
  start(): boolean {
    const res = resolveRef(this.engine, this.script, this.step.in, 'set');
    if (!res.ok) {
      this.engine.warn(res.code, `each: ${res.msg}`);
      return false;
    }
    const r = parseAnchorRef(this.step.in);
    for (const t of res.targets) {
      if (t.k === 'ent') this.members.push({ k: 'ent', ids: [t.id] });
      else if (t.k === 'anchor') this.members.push({ k: 'anchor', ent: t.id, name: t.a.name });
      else if (t.k === 'part') {
        // a kind's parts, one group (a hat's parts are one) per member
        const e = this.engine.world.get(t.id);
        const fig = e ? figureOfEntity(e) : null;
        const groups = fig && r?.kind && !r.sub ? partsOfKind(fig, r.kind, r.side) : [t.parts];
        for (const g of groups) this.members.push({ k: 'part', ent: t.id, parts: g });
      }
    }
    if (this.members.length > MAX_EACH) {
      this.engine.warn('BUDGET_STEPS', `each over ${this.step.in} has ${this.members.length} members; it runs for the first ${MAX_EACH}`);
      this.members.length = MAX_EACH;
    }
    if (!this.members.length) return false;
    this.run(this.step.do, [[this.step.as, this.members[0]]]);
    return true;
  }
  protected override next(): boolean {
    if (++this.i >= this.members.length) return true;
    this.run(this.step.do, [[this.step.as, this.members[this.i]]]);
    return false;
  }
}

/**
 * `use` (§1.8, §3.5): reserve the place (for `for`, an arriving item, else the actor), approach it, align, run `do`,
 * release. Reservations asked for in one tick are granted at its end in sorted holder id order; on NO_SLOT it
 * runs `else`. A place on the actor itself, or a `for`, skips approach and align. If another command takes the
 * actor (or the item), or either thing goes, the child is cancelled and the place let go in the same tick.
 */
export class UseTask extends SubScriptTask {
  private holder = '';
  private candidates: Array<{ id: string; a: FigAnchor }> = [];
  private place: { id: string; a: FigAnchor } | null = null;
  private waiting = false;
  constructor(
    engine: Engine,
    script: Script,
    private readonly step: StepOf<'use'>,
    private readonly actor: string,
  ) {
    super(engine, script);
  }
  start(): boolean {
    const e = this.engine;
    if (!e.world.has(this.actor)) return false;
    let item: string | null = null;
    if (this.step.for !== undefined) {
      const got = entitiesOf(e, this.script, this.step.for, true);
      if ('error' in got || !got.ids.length || got.ids[0] === 'player') {
        e.warn('error' in got ? got.error.code : 'EMPTY', `use: its "for" (${this.step.for}) is not there`);
        return false;
      }
      item = got.ids[0];
    }
    this.holder = item ?? this.actor;
    const res = resolveRef(e, this.script, this.step.at, 'place');
    if (!res.ok) {
      e.warn(res.code, `use: ${res.msg}`);
      return this.orElse();
    }
    for (const t of res.targets) if (t.k === 'anchor') this.candidates.push({ id: t.id, a: t.a });
    if (!this.candidates.length) {
      e.warn('ANCHOR_MISSING', `use: nothing matches ${this.step.at}`);
      return this.orElse();
    }
    this.waiting = true;
    e.occupancy.request(this.holder, () => this.grant(item));
    return true;
  }
  /** No place: run `else` (or finish). */
  private orElse(): boolean {
    if (!this.step.else?.length) return false;
    this.run(this.step.else);
    return true;
  }
  /** The tick's end: take the first free place that fits (only openings test the fit), or run `else`. */
  private grant(item: string | null): void {
    if (!this.waiting || this.ended) return;
    this.waiting = false;
    const e = this.engine;
    const w = e.world;
    if (!w.has(this.actor) || (item && !w.has(item))) {
      this.ended = true;
      return;
    }
    const thing = w.get(this.holder)!;
    for (const c of this.candidates) {
      const host = w.get(c.id);
      if (!host || !freeFor(e, this.holder, c.id, c.a) || !fitsAt(e, thing, host, c.a)) continue;
      if (e.occupancy.reserve(this.holder, c.id, c.a.name, slotsOf(c.a)) === null) continue;
      this.place = c;
      break;
    }
    if (!this.place) {
      e.warn('NO_SLOT', `use: no free ${this.step.at} for ${this.holder}`);
      if (this.step.else?.length) this.run(this.step.else);
      else this.ended = true;
      return;
    }
    const child = this.run(this.step.do, this.step.as ? [[this.step.as, { k: 'anchor', ent: this.place.id, name: this.place.a.name }]] : []);
    // a place on the actor itself (a catch's own hand) or one held for an arriving item: no approach, no align
    // (the player's body does it from where it stands: it only turns to it, engine/body.ts)
    if (!item && this.place.id !== this.actor) child.running.push(this.approach());
  }
  /**
   * How the actor gets to its place. The player's rooted body does things from where it stands: another body that
   * can walk comes to stand in front of it for an act done together (COMES_OVER: a handshake, a hug, a thing handed
   * over), else it turns to the place.
   * Anyone doing something to the player's rooted body comes to stand in front of it the same way. Anything else
   * walks up to the place (ApproachTask).
   */
  private approach(): Task {
    const e = this.engine;
    const place = this.place!;
    const host = e.world.get(place.id);
    const target: Target = { k: 'anchor', id: place.id, a: place.a };
    const verb = verbOf(this.script);
    if (e.bodyRooted(this.actor)) return host && COMES_OVER.has(verb) && walksOver(e, host) ? new ComeBeforeTask(e, host.id, this.actor, verb) : e.turnToward(this.actor, target);
    const me = e.world.get(this.actor);
    if (host && me && e.bodyRooted(host.id) && walksOver(e, me)) return new ComeBeforeTask(e, this.actor, host.id, verb);
    // up to another body for a handshake or a hug: its gap away in front of it, not 0.75 of a reach from its chest
    const off = host && me && host.id !== me.id && FACE_TO_FACE.has(verb) && walksOver(e, host) ? ComeBeforeTask.gap(e, me, host, verb) : undefined;
    return new ApproachTask(e, this.actor, target, off);
  }
  override update(dt: number): boolean {
    if (this.ended) {
      this.fin();
      return true;
    }
    if (this.waiting) return false;
    const w = this.engine.world;
    if (this.child && (!w.has(this.actor) || (this.place && !w.has(this.place.id)) || !w.has(this.holder))) {
      // either thing went: stop, and let go of the place
      this.cancel();
      return true;
    }
    return super.update(dt);
  }
  override lost(entity: string): void {
    if (entity !== this.actor && entity !== this.holder) return;
    // another command took the actor: let go now, however deep this use runs (§1.8)
    this.cancel();
    this.waiting = false;
    this.ended = true;
  }
  protected override fin(): void {
    this.waiting = false;
    if (this.place) this.engine.occupancy.release(this.holder, this.place.id, this.place.a.name);
    this.place = null;
  }
}

/** Places on things a hand works (a handle, a button, a slot, a thing's top), which it may work from its own side of
 *  what they are on; anything else (a seat, a stand, inside, another's body) is approached the way it faces. */
const HANDLED = new Set(['grip', 'top', 'base', 'slot', 'hinge', 'slider', 'spinner', 'light', 'tip', 'emit', 'hook', 'pocket', 'wheel']);

/**
 * A `use`'s approach and align (§3.5): walk to 0.75 × the actor's reach out along the anchor's normal (from the
 * nearest edge of its host's footprint when it has no normal or one within 45° of vertical), then turn to face it.
 * Where that spot is in something solid (the table under a laptop), it walks to the nearest free spot round the
 * place instead (approach.ts `standSpot`), and it never walks through anything to get there: stopped close by, or
 * stuck within a reach and a bit, it stays where it is and turns to the place; a handle or a thing to take within
 * a reach from its own side it works from there; stuck further off, it tries another
 * side, twice at most. It claims the actor's ground and facing channels, so another command's walk takes the actor
 * (and the use lets go).
 */
class ApproachTask implements Task {
  entity: string;
  channel: Channel = 'xz';
  claims: Array<{ entity: string; channel: Channel }>;
  delay = 0;
  started = false;
  preempted = false;
  private dest: Vec3 = [0, 0, 0];
  private speed = 1.4;
  private turn = -1;
  private yaw0 = 0;
  private yaw1 = 0;
  /** The place, and how far from it is close enough when the way is shut or it is stuck. */
  private at: Vec3 = [0, 0, 0];
  private loose = 1;
  /** It walks round what is in the way, all but what it goes to. */
  private steer?: Steer;
  private t = 0;
  private cap = 0;
  private tried: Array<[number, number]> = [];
  /** Where what it walks to stood, and its yaw, when last aimed at; and the actor's reach. */
  private hostAt: [number, number, number] = [0, 0, 0];
  private reach = 0.5;
  constructor(
    private readonly engine: Engine,
    private readonly actor: string,
    private readonly target: Target,
    /** Metres from the middle of what the place is on, out along the place's normal (a face-to-face act's gap). */
    private readonly standOff?: number,
  ) {
    this.entity = actor;
    this.claims = [{ entity: actor, channel: 'facing' }];
  }
  start(): boolean {
    const w = this.engine.world;
    const e = w.get(this.actor);
    const p = pointOf(this.engine, this.target);
    if (!e || !p || this.target.k === 'player') return false;
    const host = w.get(this.target.id);
    if (!host) return false;
    const at = w.worldPos(e);
    const reach = extentsOf(this.engine, { k: 'ent', id: e.id })?.reach ?? 0.5;
    this.reach = reach;
    const [x, z] = this.want(e, host, reach)!;
    this.dest = [x, w.ground(x, z), z];
    this.speed = e.kind === 'animal' ? 2.2 : 1.4;
    if (!e.parent && w.onGround(e, 0.1)) {
      const body = moverBody(e, { skip: [host.id], turns: true });
      // close enough: within a reach and a bit of the place, more for a bigger body
      this.loose = Math.max(0.7, reach + 0.35, body.r + 0.5);
      const spot = standSpot(w, e, body, this.dest, this.at);
      if (spot) this.dest = spot;
      // a handle, a button or a thing to take within a reach from its own side when the way to the front is shut
      // (across the table from the laptop's front): it does it from there rather than walk round
      if (this.target.k === 'anchor' && HANDLED.has(this.target.a.type) && !clearWay(w, e, body, this.dest[0], this.dest[2])) {
        const dx = at[0] - this.at[0], dz = at[2] - this.at[2];
        const l = Math.hypot(dx, dz);
        if (l > 1e-6) {
          const own: Vec3 = [this.at[0] + (dx / l) * 0.75 * reach, at[1], this.at[2] + (dz / l) * 0.75 * reach];
          const b = standSpot(w, e, body, own, this.at);
          if (b && Math.hypot(b[0] - this.at[0], b[2] - this.at[2]) <= reach + 0.15 && Math.hypot(at[0] - b[0], at[2] - b[2]) + 0.5 < Math.hypot(at[0] - this.dest[0], at[2] - this.dest[2])) this.dest = b;
        }
      }
      if (Math.hypot(at[0] - this.dest[0], at[2] - this.dest[2]) >= 0.05) {
        this.steer = new Steer(w, e, body);
        this.cap = (DETOUR * Math.hypot(at[0] - this.dest[0], at[2] - this.dest[2])) / this.speed + DETOUR_S;
      }
    } else if (Math.hypot(at[0] - x, at[2] - z) >= 0.05) w.detach(e.id);
    if (!this.steer && Math.hypot(at[0] - this.dest[0], at[2] - this.dest[2]) < 0.05) this.beginTurn(e);
    return true;
  }
  /** Where it would stand for the place as it is now (x, z), keeping the place itself in `at`; null when it is gone. */
  private want(e: Entity, host: Entity, reach: number): [number, number] | null {
    const w = this.engine.world;
    const p = pointOf(this.engine, this.target);
    if (!p) return null;
    const at = w.worldPos(e);
    const n = p.n;
    let x: number, z: number;
    if (n && Math.abs(n[1]) < Math.SQRT1_2 && Math.hypot(n[0], n[2]) > 1e-6) {
      const l = Math.hypot(n[0], n[2]);
      const from = this.standOff !== undefined ? w.worldPos(host) : p.at;
      const out = this.standOff ?? 0.75 * reach;
      x = from[0] + (n[0] / l) * out;
      z = from[2] + (n[2] / l) * out;
    } else {
      const c = w.worldPos(host);
      let dx = at[0] - c[0], dz = at[2] - c[2];
      const l = Math.hypot(dx, dz);
      if (l < 1e-6) [dx, dz] = [0, 1];
      else [dx, dz] = [dx / l, dz / l];
      const r = footprintRadius(host) + footprintRadius(e) * 0.5;
      x = c[0] + dx * r;
      z = c[2] + dz * r;
    }
    this.at = [...p.at];
    const h = w.worldPos(host);
    this.hostAt = [h[0], h[2], host.yaw ?? 0];
    return [x, z];
  }
  /** What it walks to moved (someone walking off, turning round): it aims at where it is now (universal rule 22). */
  private follow(e: Entity, body: MoverBody): void {
    const w = this.engine.world;
    const host = this.target.k === 'player' ? undefined : w.get(this.target.id);
    if (!host) return;
    const h = w.worldPos(host);
    const [x0, z0, y0] = this.hostAt;
    if (Math.hypot(h[0] - x0, h[2] - z0) < REAIM_M && Math.abs(((((host.yaw ?? 0) - y0) % 360) + 540) % 360 - 180) < REAIM_DEG) return;
    const xz = this.want(e, host, this.reach);
    if (!xz) return;
    const want: Vec3 = [xz[0], w.ground(xz[0], xz[1]), xz[1]];
    this.dest = standSpot(w, e, body, want, this.at) ?? want;
    const me = w.worldPos(e);
    this.cap = Math.max(this.cap, Math.min(CHASE_S, this.t + (DETOUR * Math.hypot(me[0] - this.dest[0], me[2] - this.dest[2])) / this.speed + DETOUR_S));
  }
  /** Turn to face the place from wherever it stands. */
  private beginTurn(e: Entity): void {
    this.turn = 0;
    this.yaw0 = e.yaw ?? 0;
    const p = this.engine.world.worldPos(e);
    const heading = Math.hypot(this.at[0] - p[0], this.at[2] - p[2]) > 1e-3 ? (Math.atan2(this.at[0] - p[0], this.at[2] - p[2]) * 180) / Math.PI : this.yaw0;
    const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
    this.yaw1 = fig?.view === 'side' ? heading + 90 : heading;
  }
  update(dt: number): boolean {
    const w = this.engine.world;
    const e = w.get(this.actor);
    if (!e) return true;
    if (this.turn >= 0) {
      this.turn += dt;
      const k = Math.min(1, this.turn / 0.25);
      e.yaw = lerpAngle(this.yaw0, this.yaw1, easeInOut(k));
      e.flip = false;
      return k >= 1;
    }
    const dx = this.dest[0] - e.pos[0], dz = this.dest[2] - e.pos[2];
    const d = Math.hypot(dx, dz);
    const step = this.speed * dt;
    if (this.steer) {
      // round what is in the way; it stops right by the place when the way there is shut, or where it got stuck
      const steer = this.steer;
      this.t += dt;
      this.follow(e, steer.body);
      const [mx, mz] = steer.advance(this.dest[0], this.dest[2], step, dt);
      e.pos[1] = w.ground(e.pos[0], e.pos[2]);
      const left = Math.hypot(this.dest[0] - e.pos[0], this.dest[2] - e.pos[2]);
      const off = Math.hypot(this.at[0] - e.pos[0], this.at[2] - e.pos[2]);
      if (left < 1e-3) e.pos = [...this.dest];
      const near = left < steer.body.r + steer.body.len + 0.75 || off < this.loose;
      if (steer.stuck && !near && this.tried.length < 2 && this.t < this.cap) {
        // stuck far off: another side
        this.tried.push([this.dest[0], this.dest[2]]);
        const spot = standSpot(w, e, steer.body, this.dest, this.at, this.tried);
        if (spot) {
          this.dest = spot;
          this.steer = new Steer(w, e, steer.body);
          return false;
        }
      }
      if (left < 1e-3 || this.t > this.cap || steer.stuck || (steer.blocked && near)) {
        this.beginTurn(e);
        return false;
      }
      const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
      if (fig && Math.hypot(mx, mz) > 1e-3) {
        const heading = (Math.atan2(mx, mz) * 180) / Math.PI;
        e.yaw = fig.view === 'side' ? heading + 90 : heading;
      }
      return false;
    }
    if (d <= step) {
      e.pos = [...this.dest];
      this.beginTurn(e);
      return false;
    }
    e.pos[0] += (dx / d) * step;
    e.pos[2] += (dz / d) * step;
    e.pos[1] = w.ground(e.pos[0], e.pos[2]);
    const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
    const heading = (Math.atan2(dx, dz) * 180) / Math.PI;
    if (fig) e.yaw = fig.view === 'side' ? heading + 90 : heading;
    return false;
  }
}

/** Verbs done face to face with another body, whose `use` approach stands the act's gap off (SOCIAL_GAP). */
const FACE_TO_FACE: ReadonlySet<string> = new Set(['handshake', 'hug', 'high_five']);

/** The verb of the program a script runs (its own, else the nearest caller's). */
function verbOf(script: Script): string {
  for (let s: Script | null = script; s; s = s.parent) if (s.verb) return s.verb;
  return '';
}

/** Whether a body can walk over to someone: on its own feet on the ground, awake, not the player's. */
function walksOver(engine: Engine, e: Entity): boolean {
  if (e.id === PLAYER_BODY || e.structure || e.parent || e.hidden || isDown(e) || e.state.alive === false) return false;
  if (e.kind !== 'human' && e.kind !== 'humanoid' && e.kind !== 'animal') return false;
  const fig = figureOfEntity(e);
  return !!fig && (fig.rig === 'biped' || fig.rig === 'quad') && engine.world.onGround(e, 0.1);
}

/**
 * Someone comes to stand in front of the player's rooted body for a two-person act (design: "As built (two-person
 * acts with the player)"): to a comfortable spot in their view (approach.ts `socialSpot`), the act's gap apart
 * (`SOCIAL_GAP`, a share of the two bodies' reach; never so near that the face is within EYE_CLEAR_M of the eye),
 * walking round what is in the way; then it turns to face them. One already standing in front of them at about
 * that gap only turns. The rooted body never moves or turns for it, but the player may walk while it comes: it aims
 * at where they are now, not where they were (universal rule 22), and when the player comes to meet it, it stops
 * as soon as it stands in front of them about the gap off.
 */
class ComeBeforeTask implements Task {
  entity: string;
  channel: Channel = 'xz';
  claims: Array<{ entity: string; channel: Channel }>;
  delay = 0;
  started = false;
  preempted = false;
  private dest: Vec3 | null = null;
  private steer?: Steer;
  private t = 0;
  private cap = 0;
  private turn = -1;
  private yaw0 = 0;
  private yaw1 = 0;
  private gapM = 0;
  /** Where the partner stood and the way it faced when last aimed at (x, z, degrees). */
  private aimedAt: [number, number, number] = [0, 0, 0];
  /** The partner has moved since the walk began. */
  private followed = false;
  constructor(
    private readonly engine: Engine,
    private readonly mover: string,
    private readonly partner: string,
    private readonly verb: string,
  ) {
    this.entity = mover;
    this.claims = [{ entity: mover, channel: 'facing' }];
  }
  /** How far apart they stand, metres (feet to feet). */
  static gap(engine: Engine, mover: Entity, partner: Entity, verb: string): number {
    let d = (SOCIAL_GAP[verb] ?? SOCIAL_GAP_ELSE) * ((armReach(engine, mover) + armReach(engine, partner)) / 2);
    // the player's eye is over their feet: the face and chest (leaning in a little) stay out of it
    if (partner.id === PLAYER_BODY) d = Math.max(d, EYE_CLEAR_M + upperFront(mover) + 0.12);
    return Math.max(d, 0.5 * (footprintRadius(mover) + footprintRadius(partner)) + 0.1);
  }
  start(): boolean {
    const w = this.engine.world;
    const e = w.get(this.mover);
    const p = w.get(this.partner);
    if (!e || !p) return false;
    this.gapM = ComeBeforeTask.gap(this.engine, e, p, this.verb);
    // already in front of them, about that far off: it only turns to them
    if (this.before(e, p, 0.05)) {
      this.beginTurn(e);
      return true;
    }
    const body = moverBody(e, { skip: [p.id], turns: true });
    if (!this.aim(e, p, body) || e.parent || !w.onGround(e, 0.1)) {
      this.beginTurn(e);
      return true;
    }
    this.steer = new Steer(w, e, body);
    const me = w.worldPos(e);
    this.cap = (DETOUR * Math.hypot(me[0] - this.dest![0], me[2] - this.dest![2])) / gaitSpeedOf(e) + DETOUR_S;
    return true;
  }
  /** The way the partner faces now, degrees (the player's rooted body, the way the player looks). */
  private facingOf(p: Entity): number {
    if (p.id === PLAYER_BODY && this.engine.bodyRooted(p.id)) return (this.engine.world.player.yaw * 180) / Math.PI + 180;
    const fig = figureOfEntity(p);
    return fig ? restFacing(p, fig) : (p.yaw ?? 0);
  }
  /** Whether the mover stands in front of the partner as they are now, about the gap off (`under` metres nearer or
   *  `over` further is near enough: they met). */
  private before(e: Entity, p: Entity, under: number, over = 0.35): boolean {
    const w = this.engine.world;
    const at = w.worldPos(p);
    const me = w.worldPos(e);
    const now = Math.hypot(me[0] - at[0], me[2] - at[2]);
    const bearing = (Math.atan2(me[0] - at[0], me[2] - at[2]) * 180) / Math.PI;
    const off = Math.abs(((((bearing - this.facingOf(p)) % 360) + 540) % 360) - 180);
    return off <= 36 && now >= this.gapM - under && now <= this.gapM + over;
  }
  /** Aim at the spot in front of the partner where they stand now (universal rule 22): false when none is free. */
  private aim(e: Entity, p: Entity, body: MoverBody): boolean {
    const w = this.engine.world;
    const at = w.worldPos(p);
    const facing = this.facingOf(p);
    this.aimedAt = [at[0], at[2], facing];
    const d = socialSpot(w, e, body, at, facing, this.gapM);
    if (d) this.dest = d;
    return !!d;
  }
  /** The partner moved or turned since it was aimed at: aim again, giving it the time to get there. */
  private reaim(e: Entity, p: Entity): void {
    const w = this.engine.world;
    const at = w.worldPos(p);
    const [x, z, f] = this.aimedAt;
    const turned = Math.abs(((((this.facingOf(p) - f) % 360) + 540) % 360) - 180);
    if (Math.hypot(at[0] - x, at[2] - z) < REAIM_M && turned < REAIM_DEG) return;
    if (!this.aim(e, p, this.steer!.body)) return;
    this.followed = true;
    const me = w.worldPos(e);
    this.cap = Math.max(this.cap, Math.min(CHASE_S, this.t + (DETOUR * Math.hypot(me[0] - this.dest![0], me[2] - this.dest![2])) / gaitSpeedOf(e) + DETOUR_S));
  }
  private beginTurn(e: Entity): void {
    const w = this.engine.world;
    const p = w.get(this.partner);
    this.turn = 0;
    this.yaw0 = e.yaw ?? 0;
    const me = w.worldPos(e);
    const at = p ? w.worldPos(p) : me;
    const heading = Math.hypot(at[0] - me[0], at[2] - me[2]) > 1e-3 ? (Math.atan2(at[0] - me[0], at[2] - me[2]) * 180) / Math.PI : this.yaw0;
    const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
    this.yaw1 = fig?.view === 'side' ? heading + 90 : heading;
  }
  update(dt: number): boolean {
    const w = this.engine.world;
    const e = w.get(this.mover);
    if (!e || !w.has(this.partner)) return true;
    if (this.turn >= 0) {
      this.turn += dt;
      const k = Math.min(1, this.turn / 0.3);
      e.yaw = lerpAngle(this.yaw0, this.yaw1, easeInOut(k));
      e.flip = false;
      return k >= 1;
    }
    const p = w.get(this.partner)!;
    // they moved, and came to meet it: it is in front of them, near enough, and stops there (never walking past)
    if (this.followed && this.before(e, p, 0.15, 0.08)) {
      endTravel(this.engine, e.id);
      this.beginTurn(e);
      return false;
    }
    this.reaim(e, p);
    const dest = this.dest!;
    const steer = this.steer!;
    this.t += dt;
    const [mx, mz] = steer.advance(dest[0], dest[2], gaitSpeedOf(e) * dt, dt);
    e.pos[1] = w.ground(e.pos[0], e.pos[2]);
    const left = Math.hypot(dest[0] - e.pos[0], dest[2] - e.pos[2]);
    if (left < 1e-3) e.pos = [...dest];
    const moved = Math.hypot(mx, mz);
    const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
    if (fig && moved > 1e-4) {
      const heading = (Math.atan2(mx, mz) * 180) / Math.PI;
      e.yaw = fig.view === 'side' ? heading + 90 : heading;
      e.flip = false;
    }
    travel(this.engine, e, moved, dt, 'walk');
    // there, out of time or stuck close by: close enough, it turns to them from where it stands
    if (left < 1e-3 || this.t > this.cap || steer.stuck || (steer.blocked && left < steer.body.r + 0.6)) {
      endTravel(this.engine, e.id);
      this.beginTurn(e);
    }
    return false;
  }
  cancel(): void {
    endTravel(this.engine, this.mover);
  }
}

/** How far a body's arm reaches from the shoulder, metres (its longer arm, straight out; else what its extents
 *  say a reach is). */
export function armReach(engine: Engine, e: Entity): number {
  const fig = figureOfEntity(e);
  const arms = fig ? limbsOf(fig).arms : null;
  const l = arms ? (arms.R ?? arms.L) : null;
  if (fig && l) return limbReach(fig, l) * (e.scale || 1);
  return extentsOf(engine, { k: 'ent', id: e.id })?.reach ?? 0.6;
}

/** How far a body's upper half (its chest, its head) stands out in front of its feet, metres. */
function upperFront(e: Entity): number {
  const fig = figureOfEntity(e);
  if (!fig) return footprintRadius(e);
  const g = restGeometry(fig);
  let front = 0;
  for (const p of fig.parts) {
    const b = g.world.get(p.name);
    if (b && p.scale !== 0 && b.max[1] > 0.55 * fig.heightM) front = Math.max(front, b.max[2]);
  }
  return front * (e.scale || 1);
}

/** How far the one walked to moves (metres), or turns (degrees), before the walker aims afresh (universal rule 22),
 *  and the longest it keeps after one who keeps moving off (seconds). */
const REAIM_M = 0.05;
const REAIM_DEG = 5;
const CHASE_S = 12;

/** A walker's pace, as the reach's walk takes it (the gait's speed for its legs, §7.5). */
const gaitSpeedOf = (e: Entity): number => gaitSpeed(e, e.kind === 'animal' ? 2.2 : 1.4, 'walk');

/**
 * `call` (§3.8): binds the callee when its step starts (so it sees things spawned earlier in the script) and runs it
 * as the child, in a scope of its own. Depth is at most 4 (BUDGET_DEPTH); a verb already running further up is a
 * cycle (BIND_FAILED); `prog` pins one program by hash.
 *
 * A callee with preconditions (`Program.pre`) is planned first (engine/plan.ts): each one that does not hold gets
 * its achiever's steps as a child, then is checked again; one that cannot be made to hold has the actor say why and
 * the verb is not done. A role that names a thing that is not there is said too ("Where's the cheese?"), unless it
 * is a thing this command was to make and did not (its maker failed): that is skipped quietly.
 */
export class CallTask extends SubScriptTask {
  private bound: BoundProgram | null = null;
  /** The callee's names, to read its preconditions with. */
  private names: Script | null = null;
  private pre: Cond[] = [];
  private at = 0;
  private tries = 0;
  private phase: 'pre' | 'body' | 'end' = 'pre';
  private actor = '';
  private ids: Record<string, string> = {};
  /** Steps after the verb's own (a cough after eating something burnt). */
  private after: StepOf<'if'>['then'] = [];
  constructor(
    engine: Engine,
    script: Script,
    private readonly step: StepOf<'call'>,
    /** A program bound already (a program run on its own, `Engine.runProgram`): only its plan and steps run. */
    private readonly given?: BoundProgram,
  ) {
    super(engine, script);
  }
  start(): boolean {
    const e = this.engine;
    const verb = this.step.verb;
    if (this.given) {
      for (const [k, v] of this.given.vars) if (v.k === 'ent' && v.ids[0]) this.ids[k] = v.ids[0];
      this.actor = this.ids.self ?? '';
      if (isDead(e.world.get(this.actor))) return false;
      return this.ready(this.given);
    }
    if (this.script.callDepth + 1 > MAX_CALL_DEPTH) {
      e.warn('BUDGET_DEPTH', `call ${verb}: calls nest deeper than ${MAX_CALL_DEPTH}`);
      return false;
    }
    for (let s: Script | null = this.script; s; s = s.parent) {
      if (s.verb === verb) {
        e.warn('BIND_FAILED', `call ${verb}: ${verb} is already running (a cycle)`);
        return false;
      }
    }
    const roles: Record<string, string[]> = {};
    const hints: Record<string, string> = {};
    let missing: string | null = null;
    for (const [role, value] of Object.entries(this.step.roles)) {
      const [name, hint] = value.split('.');
      const b = this.script.lookup(name);
      const ids = b?.k === 'ent' ? b.ids.filter((id) => e.world.has(id)) : b ? [] : name === 'player' ? ['player'] : e.world.has(name) ? [name] : [];
      if (!ids.length) {
        // a thing that is not there: the actor asks after it (missing), or, with no actor, the call is dropped
        if (role !== 'self') missing ??= name;
        else {
          e.warn('BIND_FAILED', `call ${verb}: role ${role} names "${name}", which is not there`);
          return false;
        }
        continue;
      }
      roles[role] = ids;
      if (hint) hints[role] = hint;
    }
    const self = roles.self?.[0];
    // the dead do nothing (death.ts): the verb is not done, and someone standing by says so
    if (self && isDead(e.world.get(self))) {
      for (const [k, v] of Object.entries(roles)) this.ids[k] = v[0];
      noteFailure(e, this.script, { actor: self, verb, roles: { ...this.ids }, reason: 'dead', cond: `dead ${self}` }, `dead:${self}`);
      refuseDead(e, this.script, self);
      return false;
    }
    if (missing !== null) return this.missing(missing, self);
    for (const [k, v] of Object.entries(roles)) this.ids[k] = v[0];
    this.actor = self ?? '';
    // a thing in no state to do it (a broken phone, a charred page, a frozen drink: sim/appliances.ts) tries and
    // fails, visibly, and whoever tried says so
    for (const ids of Object.values(roles)) {
      const x = e.world.get(ids[0]);
      const o = x ? outOfOrder(x, e.props(x), verb) : null;
      if (!x || !o) continue;
      const by = self && self !== x.id ? e.world.get(self) : undefined;
      const person = !!by && (by.kind === 'human' || by.kind === 'humanoid');
      noteFailure(e, this.script, { actor: self ?? x.id, verb, roles: { ...this.ids }, reason: o.line, cond: `${o.state} ${x.id}` }, `${o.state}:${x.id}`);
      this.phase = 'end';
      this.run(fizzleSteps(x.id, o, by?.id, person));
      return true;
    }
    // what eating it does besides (burnt food makes them cough)
    const ate = verb === 'eat' && self && roles.item?.[0] ? eatAfter(e.world.get(roles.item[0])) : null;
    if (ate && self) this.after = eatAfterSteps(self, ate);
    const prog = this.step.prog ? e.programs.byHash(this.step.prog) : e.programs.choose(e, verb, roles);
    if (!prog || prog.verb !== verb) {
      // a thing they cannot lift or hold: they say so (an outcome, PLAN_FAILED), and the chain goes on
      const why = this.step.prog ? null : whyNoProgram(e, self, roles);
      if (why) return this.fail(why, false, callKey(verb, this.ids));
      e.warn('BIND_FAILED', this.step.prog ? `call ${verb}: no program ${this.step.prog}` : `call ${verb}: no ${verb} program binds these roles`);
      return false;
    }
    const bound = bindProgram(e, prog, roles, { strict: false, hints, label: `call ${verb}` });
    if (!bound) return false;
    return this.ready(bound);
  }
  /** Bound: its preconditions are planned, then its steps run. */
  private ready(bound: BoundProgram): boolean {
    const prog = bound.prog;
    this.bound = bound;
    this.pre = prog.pre ?? [];
    if (this.pre.length) {
      // the callee's names, to read its preconditions with (a child of the caller's script that runs nothing)
      const n = this.engine.scheduler.child(this.script, []);
      for (const [k, v] of bound.vars) n.vars.set(k, v);
      n.scope = true;
      n.cls = prog.class;
      n.verb = prog.verb;
      n.finished = true;
      this.names = n;
    }
    return this.plan();
  }
  /** A role names a thing that is not there: a thing this command was to make and did not (its maker was skipped or
   *  failed) is passed over quietly; anything else the actor asks after. */
  private missing(name: string, self: string | undefined): boolean {
    const e = this.engine;
    const made = this.script.root.streamed && !e.world.has(name) && !/_[0-9]+$/.test(name);
    if (made || !self || self === 'player' || !e.world.has(self)) {
      e.warn('BIND_FAILED', `call ${this.step.verb}: "${name}" is not there`);
      return false;
    }
    const what = name.replace(/_[0-9]+$/, '').replace(/_/g, ' ');
    noteFailure(e, this.script, { actor: self, verb: this.step.verb, roles: { self }, reason: `Where's the ${what}?`, cond: `there ${name}` }, `there:${name}`);
    this.phase = 'end';
    this.run([{ op: 'say', id: self, text: `Where's the ${what}?`, dur: 1.6 }]);
    return true;
  }
  /** Make the next precondition hold, or run the verb's steps once they all do. True while something runs. */
  private plan(): boolean {
    const e = this.engine;
    const bound = this.bound!;
    while (this.at < this.pre.length) {
      const c = this.pre[this.at];
      const names = this.names!;
      if (preHolds(e, names, c)) {
        this.at++;
        this.tries = 0;
        continue;
      }
      const key = condKey(e, names, c);
      const before = failedBefore(this.script, key);
      const got: Achieved = before !== undefined ? { fail: before, silent: true } : achieve(e, names, this.actor, c, this.tries++);
      if ('fail' in got) return this.fail(got.fail, !!got.silent, key);
      if (!got.steps.length) {
        this.at++;
        continue;
      }
      // the achiever's steps run in the callee's scope: they name things by id, and its roles by name
      const child = this.run(got.steps, [...bound.vars]);
      child.scope = true;
      child.cls = bound.prog.class;
      child.verb = bound.prog.verb;
      return true;
    }
    this.phase = 'body';
    // a prank (smack_butt...) plays the evil button's own steps for who does it and to whom (program/mischief.ts)
    const body0 = prankSteps(e, bound.prog.verb, this.ids) ?? bound.steps;
    // whoever it is done to remembers it (mind/memory.ts); one who holds a grudge grumbles first, and does it
    const body = [...grumble(e, bound.prog.verb, this.ids), ...body0];
    e.memory.onCall(bound.prog.verb, this.ids);
    const child = this.run(this.after.length ? [...body, ...this.after] : body, [...bound.vars]);
    child.scope = true;
    child.cls = bound.prog.class;
    child.verb = bound.prog.verb;
    // a blow's own swing is swept through the world: what it does to its target is physical (engine/swing.ts)
    if (bound.prog.verb === 'strike') strikeSweep(e, this.ids, child);
    return true;
  }
  /** A precondition cannot be made to hold: the actor says why (once per command), and the verb is not done. */
  private fail(reason: string, silent: boolean, key: string): boolean {
    const e = this.engine;
    noteFailure(e, this.script, { actor: this.actor, verb: this.step.verb, roles: { ...this.ids }, reason, cond: key }, key);
    this.phase = 'end';
    if (silent || !this.actor || this.actor === 'player' || !e.world.has(this.actor)) return false;
    this.run([{ op: 'say', id: this.actor, text: reason, dur: 1.6 }]);
    return true;
  }
  protected override next(): boolean {
    if (this.phase !== 'pre') return true;
    return !this.plan();
  }
}

/** A two-person act (a handshake, a hug) with someone who holds a grudge against the doer: told to (a typed command
 *  is obeyed), they do it, but grumble first (the action bar's button is refused instead: player-actions.ts). */
function grumble(engine: Engine, verb: string, ids: Readonly<Record<string, string>>): StepOf<'if'>['then'] {
  if (!SOCIAL_VERBS.has(verb) || !ids.self) return [];
  const self = ids.self;
  const other = Object.entries(ids).find(([r, id]) => r !== 'self' && id !== self && remembers(engine.world.get(id)))?.[1];
  if (!other) return [];
  const f = engine.memory.feelingAbout(other, self);
  if (!f.grudge && !f.scared) return [];
  const lines = ['Fine. But I haven\u2019t forgotten.', 'Ugh. Fine. Just this once.', 'Hmph. If I must.'];
  const text = lines[engine.memory.times(other, self, verb) % lines.length];
  return [{ op: 'par', do: [{ op: 'set', id: other, face: self, expression: 'angry' }, { op: 'say', id: other, text, dur: 1.8 }] }];
}

/** The extents of a thing for a use's fit test (re-exported for tests). */
export const _test = { itemExtents };
