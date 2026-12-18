import { dependsOnFailure } from './plan';
import type { Entity, Vec3 } from '../types';
import type { AnimAction, EffectAction, MoveAction, OperateAction, PoseAction, ReattachAction, RemoveAction, ResolvedAction, ResolvedBuild, ResolvedDetach, ResolvedSet, ResolvedSpawn, SayAction, WordResolution } from '../schema';
import type { Anchor, PartPose } from '../types';
import type { Figure } from '../figure/types';
import { figureOfEntity, isSolidFigure, parentAnchor, topPoint } from './transform';
import { AnchorError, anchorRest, anchorsOf, anchorsStrict, parseAnchorRef, resolveAnchor, v1AnchorName, type AnchorType, type FigAnchor } from '../figure/anchors';
import { findPart, framesOf, restFacing, subtree, toWorldAxes } from '../figure/pose';
import { principalExtents } from '../props/units';
import { canonicalCompare, kindOf, partKinds, restGeometry } from '../figure/kinds';
import { I3, apply, euler, transpose } from '../figure/math';
import type { Place2, Step2, StepOf } from '../program/schema';
import { MAX_BOUND_STEPS } from '../program/bind';
import { MAX_MADE } from './budget';
import { anchorNamed, entitiesOf, evalCond, extentsOf, fitsAt, unitFitsAt, frameToWorld, freeFor, lenOf, partsCentre, pointOf, pointRef, resolveRef, structureNamed, type Target } from '../program/rel';
import { CallTask, EachTask, IfTask, UseTask } from './subscript';
import { startReach, type ReachArgs } from './reach';
import type { Cause } from './codes';
import { GESTURE_SECONDS, isGesture } from '../gestures';
import { clipForGesture } from '../figure/anim';
import { endTravel, gaitSpeed, travel } from './gait';
import { DEG, clamp, dir2, easeIn, easeInOut, easeOut, easeOutBack, lerp, rotateY } from './math';
import { bodyHeight, footprintRadius, renderHeight, massClassFor } from './sizing';
import { DIST_M, resolveOverlap, resolvePlace, stopAtEdge, supportAt, walkSurfaceAt } from './place';
import { moverBody, pushOut, type MoverBody } from './collide';
import { DETOUR, DETOUR_S, Steer } from './steer';
import { standSpot } from './approach';
import { PLAYER_BODY, REACH_M } from './body';
import { clampReach } from './aim';
import { faceViewer, flipFor, lerpAngle, visibleYaw, yawAlong } from './facing';
import { structureEntity } from '../structure/entity';
import type { Structure } from '../structure/types';
import type { AnyAction, Channel, Script, Task } from './scheduler';
import type { Engine } from './index';
import { canDie, deadSkips, isDead, missingVital, onDeath, refuseDead, vitalLoss } from './death';
import { isFeltKey } from '../mind/memory';
import { confined } from './contain';

const SPEED_M: Record<NonNullable<MoveAction['speed']>, number> = { slow: 0.7, walk: 1.4, run: 4, fly: 3, instant: Infinity };
const CHASE_CAP_S = 12;
/** Places by something that are kept by it as it moves (universal rule 22): all but on, in, under and over it. */
const TRACKED: ReadonlySet<string> = new Set(['near', 'at', 'front', 'behind', 'left', 'right', 'away', 'touch']);
export const GRAVITY = 14;
/** What a thing in flight keeps of its speed into what it hits (bouncing back), and of the rest (rubbing along). */
const BOUNCE = 0.35;
const SCRUB = 0.7;

abstract class BaseTask implements Task {
  entity?: string;
  channel?: Channel;
  delay: number;
  started = false;
  preempted = false;
  constructor(delay = 0) {
    this.delay = delay;
  }
  abstract start(): boolean;
  abstract update(dt: number): boolean;
}

/** Generic timed tween on one channel. */
class Tween extends BaseTask {
  private t = 0;
  constructor(
    entity: string | undefined,
    channel: Channel | undefined,
    private readonly dur: number,
    private readonly apply: (k: number) => void,
    private readonly onStart?: () => boolean,
    private readonly onEnd?: () => void,
    delay = 0,
  ) {
    super(delay);
    this.entity = entity;
    this.channel = channel;
  }
  start(): boolean {
    return this.onStart ? this.onStart() : true;
  }
  update(dt: number): boolean {
    this.t += dt;
    const k = this.dur <= 0 ? 1 : clamp(this.t / this.dur, 0, 1);
    this.apply(k);
    if (k >= 1) {
      this.onEnd?.();
      return true;
    }
    return false;
  }
  cancel(): void {
    this.onEnd?.();
  }
}

class WaitTask extends BaseTask {
  private t = 0;
  constructor(private readonly dur: number) {
    super(0);
  }
  start(): boolean {
    return true;
  }
  update(dt: number): boolean {
    this.t += dt;
    return this.t >= this.dur;
  }
}

/** Spawn: place, add, pop in. */
class SpawnTask extends BaseTask {
  private pop?: Tween;
  constructor(
    private readonly action: ResolvedSpawn,
    private readonly engine: Engine,
  ) {
    super(action.delay ?? 0);
  }
  start(): boolean {
    const e = this.engine.spawn(this.action);
    if (!e) return false;
    const target = this.action.scale ?? 1;
    e.scale = target * 0.05;
    this.pop = new Tween(e.id, 'scale', 0.45, (k) => {
      e.scale = target * lerp(0.05, 1, easeOutBack(k));
    });
    this.entity = e.id;
    this.channel = 'scale';
    this.pop.started = true;
    return true;
  }
  update(dt: number): boolean {
    return this.pop ? this.pop.update(dt) : true;
  }
  cancel(): void {
    const e = this.entity && this.engine.world.get(this.entity);
    if (e) e.scale = this.action.scale ?? 1;
  }
}

/** Build: place a structure facing the player and let it rise out of the ground. */
class BuildTask extends BaseTask {
  private rise?: Tween;
  constructor(
    private readonly action: ResolvedBuild,
    private readonly engine: Engine,
  ) {
    super(action.delay ?? 0);
  }
  start(): boolean {
    const e = this.engine.build(this.action);
    if (!e) return false;
    e.scale = 0.05;
    this.rise = new Tween(e.id, 'scale', 0.7, (k) => {
      e.scale = lerp(0.05, 1, easeOutBack(k));
    });
    this.entity = e.id;
    this.channel = 'scale';
    this.rise.started = true;
    this.engine.emit({ type: 'effect', key: `build:${e.id}:${this.engine.nextKey()}`, name: 'dust', id: e.id, dur: 0.8 });
    return true;
  }
  update(dt: number): boolean {
    return this.rise ? this.rise.update(dt) : true;
  }
  cancel(): void {
    const e = this.entity && this.engine.world.get(this.entity);
    if (e) e.scale = 1;
  }
}

/** Move toward a place; chases entity targets; styles add bobbing or hops. */
class MoveTask extends BaseTask {
  private e!: Entity;
  private dest: Vec3 = [0, 0, 0];
  private speed = 1.4;
  private style: NonNullable<MoveAction['style']> = 'walk';
  private elapsed = 0;
  private phase = 0;
  private chase?: Entity;
  /** A place kept by someone or something that moves: what it is by, where that stood and the place then. */
  private track?: { of: string; at: Vec3; dest: Vec3; edge: boolean };
  private followed = false;
  private attachOnArrive = false;
  private readonly rSelf: number = 0;
  /** Follows the ground (and bridges, patios) while moving instead of sliding in a straight line through hills. */
  private groundWalk = false;
  /** Going round what is in the way (or, sliding, stopping at it): anything moving along the ground. */
  private steer?: Steer;
  /** Seconds before it stops trying: a chase's, or long enough to go round things on the way. */
  private cap = CHASE_CAP_S;
  constructor(
    private readonly action: MoveAction,
    private readonly engine: Engine,
    /** Keep the way it faces (a move inside a click's act, or relative to itself): it ends facing as it began. */
    private readonly keepYaw = false,
  ) {
    super(action.delay ?? 0);
    this.entity = action.id;
    this.channel = 'xz';
  }
  start(): boolean {
    const e = this.engine.world.get(this.action.id);
    // shut in a closed box, it cannot go anywhere: the walls hold it (contain.ts, universal rule 24)
    if (!e || confined(this.engine, e.id)) return false;
    this.e = e;
    this.engine.world.trans(e.id).walk = this.keepYaw ? 'keep' : 'face';
    // (getting up off a seat, it walks off it, not out through its back)
    const from = e.parent;
    this.engine.world.detach(e.id);
    const kind = e.kind;
    const defaultSpeed = kind === 'animal' ? 2.2 : kind === 'human' || kind === 'humanoid' ? 1.4 : 2.5;
    this.style = this.action.style ?? (kind === 'animal' || kind === 'human' || kind === 'humanoid' ? 'walk' : 'slide');
    // speeds are a man's: a walker's are scaled to its legs (Froude, §7.5); flying keeps them
    const fly = this.style === 'fly' || this.action.speed === 'fly';
    this.speed = gaitSpeed(e, this.action.speed ? SPEED_M[this.action.speed] : defaultSpeed, fly ? 'fly' : this.style);
    if (this.style === 'fly' && !this.action.speed) this.speed = 3;
    const to = this.action.to;
    const target = to.of !== 'player' ? this.engine.world.get(to.of) : undefined;
    const chaseRels = new Set(['near', 'at', 'front', 'on', 'touch']);
    if (this.action.dest) {
      this.dest = [...this.action.dest];
      this.trackFrom(to);
    } else if (target && target.id === e.id) {
      // relative to itself (a dog dashing ahead, a car backing up): its own front, back and sides, worked out
      // once at the start, not a target that runs away as it moves
      const fig = figureOfEntity(e);
      const turn = ({ behind: 180, left: 90, right: -90 } as Record<string, number>)[to.rel ?? 'front'] ?? 0;
      const yaw = ((fig ? restFacing(e, fig) : (e.yaw ?? 0)) + turn) * DEG;
      const gap = DIST_M[to.dist ?? 'near'] + footprintRadius(e) * 2;
      const x = e.pos[0] + Math.sin(yaw) * gap, z = e.pos[2] + Math.cos(yaw) * gap;
      this.dest = [x, this.engine.world.ground(x, z), z];
    } else if (target && chaseRels.has(to.rel)) {
      this.chase = target;
      this.attachOnArrive = to.rel === 'on';
      this.dest = this.chaseDest();
    } else {
      const p = resolvePlace(to, this.engine.world, { id: e.id, radius: footprintRadius(e), heightM: renderHeight(e) }, this.engine.rngFor('move', e.id));
      this.dest = p.pos;
      if (to.of === 'player' && to.rel === 'at') {
        this.dest = stopAtEdge(e.pos, [this.engine.world.player.pos[0], 0, this.engine.world.player.pos[2]], 0.35, footprintRadius(e), 0.3);
        this.dest[1] = this.engine.world.ground(this.dest[0], this.dest[2]);
      }
      this.trackFrom(to);
    }
    const w = this.engine.world;
    this.groundWalk = this.style !== 'fly' && to.height === 'ground' && Math.abs(e.pos[1] - walkSurfaceAt(w, e.pos[0], e.pos[2], e.pos[1] + 0.6)) < 0.3;
    if (this.groundWalk && !this.attachOnArrive) this.dest[1] = walkSurfaceAt(w, this.dest[0], this.dest[2], this.dest[1] + 0.6);
    if (this.groundWalk && this.style !== 'fly' && this.speed !== Infinity) {
      // one getting onto a thing goes right up to it; anyone else goes round it, and round everything else
      const skip = [...(this.attachOnArrive && this.chase ? [this.chase.id] : []), ...(from ? [from] : [])];
      this.steer = new Steer(w, e, moverBody(e, { skip, turns: !this.keepYaw }), this.style === 'slide' ? 'stop' : 'steer');
      if (!this.chase) this.cap = Math.max(CHASE_CAP_S, (DETOUR * Math.hypot(this.dest[0] - e.pos[0], this.dest[2] - e.pos[2])) / this.speed + DETOUR_S);
    }
    if (this.speed === Infinity) {
      e.pos = [...this.dest];
      this.finish();
      return false;
    }
    return true;
  }
  /** Where what it goes by stands now (the player's place for the player), or undefined when it is gone. */
  private whereIs(of: string): Vec3 | undefined {
    const w = this.engine.world;
    if (of === 'player') return w.player.pos;
    const t = w.get(of);
    return t ? w.worldPos(t) : undefined;
  }
  /** A place by someone or something that can move (near the player, away from a dog): it is kept by it as it moves
   *  (universal rule 22), the same way off it as it was worked out at the start. */
  private trackFrom(to: MoveAction['to']): void {
    if (!TRACKED.has(to.rel) || to.of === this.e.id) return;
    const t = to.of === 'player' ? undefined : this.engine.world.get(to.of);
    if (to.of !== 'player' && (!t || t.structure || this.engine.descendants(this.e.id).includes(t.id))) return;
    const at = this.whereIs(to.of);
    if (!at) return;
    this.track = { of: to.of, at: [...at], dest: [...this.dest], edge: to.of === 'player' && to.rel === 'at' };
  }
  /** The tracked place where what it goes by stands now: unchanged while that has not moved. */
  private trackedDest(): Vec3 | null {
    const k = this.track!;
    const now = this.whereIs(k.of);
    if (!now) return null;
    if (now[0] === k.at[0] && now[1] === k.at[1] && now[2] === k.at[2]) return null;
    const w = this.engine.world;
    const e = this.e;
    const d: Vec3 = k.edge
      ? stopAtEdge(e.pos, [now[0], 0, now[2]], 0.35, footprintRadius(e), 0.3)
      : [k.dest[0] + now[0] - k.at[0], k.dest[1] + now[1] - k.at[1], k.dest[2] + now[2] - k.at[2]];
    if (this.groundWalk) d[1] = walkSurfaceAt(w, d[0], d[2], d[1] + 0.6);
    else if (k.edge) d[1] = w.ground(d[0], d[2]);
    if (!this.followed) {
      // it keeps after them a while longer, but not for ever
      this.followed = true;
      this.cap = Math.max(this.cap, CHASE_CAP_S);
    }
    return d;
  }
  private chaseDest(): Vec3 {
    const t = this.chase!;
    const tp = this.engine.world.worldPos(t);
    const pad = this.action.to.dist === 'close' ? 0.6 : this.action.to.dist === 'near' ? 1.5 : 0.1;
    const d = stopAtEdge(this.e.pos, tp, footprintRadius(t), footprintRadius(this.e), pad);
    const w = this.engine.world;
    if (this.action.to.height !== 'ground') d[1] = this.e.pos[1];
    else d[1] = this.groundWalk ? walkSurfaceAt(w, d[0], d[2], this.e.pos[1] + 0.6) : w.ground(d[0], d[2]);
    return d;
  }
  update(dt: number): boolean {
    const e = this.e;
    const w = this.engine.world;
    if (this.chase) {
      if (!w.has(this.chase.id)) {
        this.finish();
        return true;
      }
      this.dest = this.chaseDest();
    } else if (this.track) {
      const d = this.trackedDest();
      if (d) this.dest = d;
    }
    this.elapsed += dt;
    const dx = this.dest[0] - e.pos[0];
    const dz = this.dest[2] - e.pos[2];
    const dist = Math.hypot(dx, dz);
    const step = this.speed * dt;
    if (this.steer) return this.steered(dist, step, dt);
    if (dist > 0.02) this.face(dx, dz, dist, dt);
    const dy = this.dest[1] - e.pos[1];
    if (dist <= step || this.elapsed > this.cap) {
      e.pos[0] = this.dest[0];
      e.pos[2] = this.dest[2];
      e.pos[1] = this.dest[1];
      if (dist > 1e-6) travel(this.engine, e, dist * this.ahead(e, dx / dist, dz / dist), dt, this.style);
      this.finish();
      return true;
    }
    e.pos[0] += (dx / dist) * step;
    e.pos[2] += (dz / dist) * step;
    if (this.groundWalk) e.pos[1] = walkSurfaceAt(w, e.pos[0], e.pos[2], e.pos[1] + 0.6);
    // vertical: move toward the destination height proportionally to horizontal progress
    else e.pos[1] += dy * Math.min(1, step / dist);
    this.gait(step, dx / dist, dz / dist, dt);
    return false;
  }
  /** A step along the ground, round what is in the way: it ends there, or right by it with the way shut, or where it
   *  stopped getting anywhere (or, sliding, where it hit something). */
  private steered(dist: number, step: number, dt: number): boolean {
    const e = this.e;
    const w = this.engine.world;
    const steer = this.steer!;
    const [mx, mz] = steer.advance(this.dest[0], this.dest[2], step, dt);
    const moved = Math.hypot(mx, mz);
    if (moved > 1e-4) this.face(mx, mz, moved, dt);
    else if (dist > 0.02) this.face(this.dest[0] - e.pos[0], this.dest[2] - e.pos[2], dist, dt);
    e.pos[1] = walkSurfaceAt(w, e.pos[0], e.pos[2], e.pos[1] + 0.6);
    const left = Math.hypot(this.dest[0] - e.pos[0], this.dest[2] - e.pos[2]);
    // one that is taking too long with nothing in its way is put there, as a move always was
    if (left < 1e-3 || (this.elapsed > CHASE_CAP_S && !steer.detoured)) e.pos = [...this.dest];
    if (moved > 1e-6) this.gait(moved, mx / moved, mz / moved, dt);
    const near = steer.body.r + steer.body.len + 0.75;
    if (left < 1e-3 || this.elapsed > (steer.detoured ? this.cap : CHASE_CAP_S) || steer.stuck || (steer.blocked && (this.style === 'slide' || left < near))) {
      this.finish();
      return true;
    }
    return false;
  }
  /** Turn toward (dx, dz), of length `dist`. */
  private face(dx: number, dz: number, dist: number, dt: number): void {
    const e = this.e;
    const w = this.engine.world;
    e.faceDir = [dx / dist, dz / dist];
    const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
    if (fig) {
      // a solid model faces where it is going (and stays facing that way when it stops; the view smooths the
      // turn); a side-view one stands a quarter turn round from its yaw. Inside an act it keeps its facing
      if (!this.keepYaw) {
        const heading = (Math.atan2(dx, dz) * 180) / Math.PI;
        e.yaw = wrapYaw(fig.view === 'side' ? heading + 90 : heading);
        e.flip = false;
      }
    } else if (!this.keepYaw) {
      // the paper turns to contain the direction of travel, nudged so the player still sees its face
      const want = faceViewer(visibleYaw(yawAlong(dx / dist, dz / dist), e.pos, w.player.pos, 0.6), e.pos, w.player.pos);
      e.yaw = lerpAngle(e.yaw ?? want, want, Math.min(1, dt * 8));
      e.flip = flipFor(e.yaw, dx / dist, dz / dist);
    }
  }
  /** Wheels roll and legs step by `step` metres gone along (x, z); else a bob, a hop or a flutter. */
  private gait(step: number, x: number, z: number, dt: number): void {
    const e = this.e;
    const tr = this.engine.world.trans(e.id);
    this.phase += dt;
    const h = renderHeight(e);
    // wheels roll and a walker steps by the distance gone; one that animates its own travel needs no bob
    if (travel(this.engine, e, step * this.ahead(e, x, z), dt, this.style)) {
      tr.ofs[1] = 0;
      tr.sq = 1;
    } else if (this.style === 'walk') {
      tr.ofs[1] = Math.abs(Math.sin(this.phase * 9)) * Math.min(0.08, h * 0.05);
      tr.sq = 1 + Math.sin(this.phase * 18) * 0.02;
    } else if (this.style === 'hop') {
      tr.ofs[1] = Math.abs(Math.sin(this.phase * 6)) * Math.min(0.5, h * 0.6);
    } else if (this.style === 'fly') {
      // the bob scales with the flier: a fairy's is 1.8 cm, not a fixed 0.2 m that swamps her (§8.1)
      tr.ofs[1] = Math.sin(this.phase * 3) * 0.08 * bodyHeight(e);
    }
  }
  /** How much of a step along (x, z) goes the way it faces: all of it when it turns to face where it goes, the
   *  share ahead (negative backing up) when it keeps its facing. */
  private ahead(e: Entity, x: number, z: number): number {
    const fig = this.keepYaw && isSolidFigure(e) ? figureOfEntity(e) : null;
    if (!fig) return 1;
    const f = restFacing(e, fig) * DEG;
    return Math.sin(f) * x + Math.cos(f) * z;
  }
  private finish(): void {
    const e = this.e;
    const tr = this.engine.world.trans(e.id);
    tr.ofs[1] = 0;
    tr.sq = 1;
    endTravel(this.engine, e.id);
    const w = this.engine.world;
    if (this.attachOnArrive && this.chase && w.has(this.chase.id)) {
      w.attach(e.id, this.chase.id, '@top');
    } else if (w.heightAboveGround(e) <= 0.05) {
      e.pos[1] = w.ground(e.pos[0], e.pos[2]);
      // one that came along the ground already kept out of everything's way
      if (!this.steer) resolveOverlap(w, e, this.engine.rngFor('overlap', e.id));
    }
    delete tr.walk;
    if (this.action.face) this.engine.faceOnce(e, this.action.face);
    this.engine.emit({ type: 'arrive', id: e.id, target: this.chase?.id ?? (this.action.to.of === 'player' ? 'player' : undefined) });
  }
  cancel(): void {
    if (!this.e) return;
    const tr = this.engine.world.trans(this.e.id);
    tr.ofs[1] = 0;
    tr.sq = 1;
    delete tr.walk;
    endTravel(this.engine, this.e.id);
  }
}

function wrapYaw(a: number): number {
  const m = ((a % 360) + 360) % 360;
  return m > 180 ? m - 360 : m;
}

/** Fall under gravity until something solid or the ground; land with a squash, attach to what was landed on. */
export class FallTask extends BaseTask {
  private vy = 0;
  private vx = 0;
  private vz = 0;
  private landing = -1;
  private e!: Entity;
  private body?: MoverBody;
  constructor(
    private readonly id: string,
    private readonly engine: Engine,
    delay = 0,
    /** A piece popping off this thing: it hops clear of it, toward the player, instead of landing back on it. */
    private readonly popFrom?: string,
    /** Its starting velocity (m/s): a thing the player throws. */
    private readonly launch?: Vec3,
  ) {
    super(delay);
    this.entity = id;
    this.channel = 'y';
  }
  start(): boolean {
    const w = this.engine.world;
    const e = w.get(this.id);
    if (!e || confined(this.engine, e.id)) return false;
    this.e = e;
    if (e.parent) {
      // Dropping something that sits on a parent means it falls off: nudge it just past the parent's footprint
      // edge on the player's side, then let gravity do the rest.
      const parent = w.get(e.parent);
      w.detach(e.id);
      if (parent) {
        const pp = w.worldPos(parent);
        const toPlayer = dir2(pp, [w.player.pos[0], 0, w.player.pos[2]]);
        const dist = footprintRadius(parent) + footprintRadius(e) + 0.15;
        e.pos[0] = pp[0] + toPlayer[0] * dist;
        e.pos[2] = pp[2] + toPlayer[2] * dist;
      }
    }
    const from = this.popFrom ? w.get(this.popFrom) : undefined;
    if (from) {
      // a small hop up and out, enough to clear the owner's footprint by the time it reaches the ground
      const fp = w.worldPos(from);
      // small pieces drop toward the player; big ones (a roof) slide off to one side rather than onto them
      let out = dir2(fp, [w.player.pos[0], 0, w.player.pos[2]]);
      if (footprintRadius(e) > 0.6) {
        const side = [...e.id].reduce((h, c) => h + c.charCodeAt(0), 0) % 2 ? 1 : -1;
        const a = side * 1.25;
        out = [out[0] * Math.cos(a) + out[2] * Math.sin(a), 0, -out[0] * Math.sin(a) + out[2] * Math.cos(a)];
      }
      const off = Math.hypot(e.pos[0] - fp[0], e.pos[2] - fp[2]);
      const need = Math.max(0, footprintRadius(from) + footprintRadius(e) + 0.15 - off);
      this.vy = 1.5;
      const drop = Math.max(0, e.pos[1] - fp[1]);
      const t = (this.vy + Math.sqrt(this.vy * this.vy + 2 * GRAVITY * drop)) / GRAVITY;
      const speed = need / Math.max(0.2, t);
      this.vx = out[0] * speed;
      this.vz = out[2] * speed;
    }
    if (this.launch) [this.vx, this.vy, this.vz] = this.launch;
    return true;
  }
  update(dt: number): boolean {
    const e = this.e;
    const w = this.engine.world;
    const tr = w.trans(e.id);
    if (this.landing >= 0) {
      this.landing += dt;
      const k = clamp(this.landing / 0.3, 0, 1);
      tr.sq = lerp(0.72, 1, easeOut(k));
      if (k >= 1) {
        tr.sq = 1;
        return true;
      }
      return false;
    }
    this.vy -= GRAVITY * dt;
    // thrown: in flight the way it is going (views point a blade along it)
    if (this.launch) tr.flight = [this.vx, this.vy, this.vz];
    const exclude = new Set([e.id, ...this.engine.descendants(e.id)]);
    if (this.popFrom) exclude.add(this.popFrom);
    const was = e.pos[1];
    const flat = Math.hypot(this.vx, this.vz) * dt;
    if (flat > 0) {
      // across in steps no longer than its radius, so nothing thin is jumped: a wall stops it, and it bounces off
      // what it hits (the player and the body they are in never: it left their hands)
      this.body ??= moverBody(e, { skip: [...exclude, PLAYER_BODY], player: false, stepUp: 0.02, over: 0.02 });
      const n = Math.max(1, Math.ceil(flat / Math.max(0.05, this.body.r)));
      for (let i = 0; i < n; i++) {
        e.pos[0] += (this.vx * dt) / n;
        e.pos[2] += (this.vz * dt) / n;
        const push = pushOut(w, e, this.body, e.pos);
        const l = Math.hypot(push.x, push.z);
        if (l < 1e-9) continue;
        const nx = push.x / l, nz = push.z / l;
        const vn = this.vx * nx + this.vz * nz;
        if (vn < 0) {
          this.vx = (this.vx - (1 + BOUNCE) * vn * nx) * SCRUB;
          this.vz = (this.vz - (1 + BOUNCE) * vn * nz) * SCRUB;
        }
      }
    }
    e.pos[1] += this.vy * dt;
    // it lands on a top it came down onto, not one it went in under the edge of
    let support = supportAt(w, e.pos[0], e.pos[2], exclude, was + 0.01, e.local);
    // a piece popping off falls past whoever stands by (a head knocked off lands on the ground, not on the knight)
    const by = this.popFrom && support.id ? w.get(support.id) : undefined;
    if (by && (this.engine.props(by)?.flags ?? []).includes('alive')) support = supportAt(w, e.pos[0], e.pos[2], exclude.add(by.id), was + 0.01, e.local);
    if (e.pos[1] <= support.y) {
      e.pos[1] = support.y;
      this.vy = this.vx = this.vz = 0;
      this.landing = 0;
      delete tr.flight;
      if (support.id) {
        // it lands where it fell, as an occupant of the top: its offset is kept from the top's point
        const parent = w.get(support.id)!;
        const at = w.worldPos(parent);
        const top = topPoint(parent) ?? [0, 0, 0];
        const rel: Vec3 = [e.pos[0] - at[0] - top[0], 0, e.pos[2] - at[2] - top[2]];
        if (w.attach(e.id, parent.id, '@top')) e.pos = rel;
      } else {
        // on the ground: out of whatever it came down beside, the way it came (never out through a wall)
        pushOut(w, e, moverBody(e, { skip: [...exclude, PLAYER_BODY], player: false, stepUp: 0.02, over: 0 }), e.pos);
        e.pos[1] = supportAt(w, e.pos[0], e.pos[2], exclude, was + 0.01, e.local).y;
      }
      this.engine.emit({ type: 'land', id: e.id, on: support.id, height: support.y });
    }
    return false;
  }
  cancel(): void {
    if (this.e) {
      const tr = this.engine.world.trans(this.e.id);
      tr.sq = 1;
      delete tr.flight;
    }
  }
}

/** Turn the paper to a yaw over `dur` seconds. */
export class YawTask extends BaseTask {
  private t = 0;
  private from = 0;
  constructor(
    private readonly id: string,
    private readonly to: number,
    private readonly dur: number,
    private readonly engine: Engine,
    private readonly flip?: boolean,
  ) {
    super(0);
    this.entity = id;
    this.channel = 'facing';
  }
  start(): boolean {
    const e = this.engine.world.get(this.id);
    if (!e) return false;
    this.from = e.yaw ?? this.to;
    if (this.flip !== undefined) e.flip = this.flip;
    return true;
  }
  update(dt: number): boolean {
    const e = this.engine.world.get(this.id);
    if (!e) return true;
    this.t += dt;
    const k = this.dur <= 0 ? 1 : Math.min(1, this.t / this.dur);
    e.yaw = lerpAngle(this.from, this.to, easeInOut(k));
    return k >= 1;
  }
}

/** Seconds a whirl takes a turn at full speed. */
export const WHIRL_TURN_S = 0.45;

/** A whirl's angle in degrees at `k` (0..1) of `times` turns: easing up to speed over the first half turn and down
 *  over the last, steady between (always all the way round, back where it began). */
export function whirlAngle(k: number, times: number): number {
  const n = Math.max(1, times);
  const ramp = Math.min(0.5, 0.25 / n);
  // a trapezoid of speed: the eased ends take `ramp` of the time each and cover half their time's share
  const total = 1 - ramp;
  let d: number;
  if (k < ramp) d = (k * k) / (2 * ramp);
  else if (k > 1 - ramp) d = total - ((1 - k) * (1 - k)) / (2 * ramp);
  else d = k - ramp / 2;
  return (360 * n * d) / total;
}

/** How far over a knocked-out body lies (degrees of tilt, as `anim fall_over` leaves it). */
export const KNOCKED_TILT = 85;

function setTasks(action: ResolvedSet, engine: Engine): Task[] {
  const tasks: Task[] = [];
  if (action.structure) {
    const w = engine.world;
    const next = action.structure;
    tasks.push(
      new Tween(
        action.id,
        'sprite',
        0.7,
        (k) => {
          const e = w.get(action.id);
          if (!e) return;
          w.trans(e.id).sq = k < 0.5 ? 1 - k * 0.16 : 0.92 + (k - 0.5) * 0.16;
          if (k >= 0.5 && e.structure !== next) {
            const fresh = structureEntity(e.id, e.word, next, e.pos, e.yaw ?? 0, e.createdAt, e.label);
            e.structure = next;
            e.heightM = fresh.heightM;
            e.sprite = fresh.sprite;
            e.huge = fresh.huge;
            engine.emit({ type: 'morph', id: e.id, word: e.word });
            engine.emit({ type: 'effect', key: `rebuild:${e.id}:${engine.nextKey()}`, name: 'dust', id: e.id, dur: 0.9 });
          }
        },
        () => w.has(action.id),
        () => {
          const e = w.get(action.id);
          if (e) w.trans(e.id).sq = 1;
        },
        action.delay ?? 0,
      ),
    );
  }
  const dur = action.dur ?? 0.5;
  const delay = action.delay ?? 0;
  const w = engine.world;
  if (action.state || action.face || action.res || action.expression) {
    tasks.push(
      new Tween(
        action.id,
        action.res ? 'sprite' : undefined,
        action.res ? 0.5 : 0,
        (k) => {
          if (!action.res) return;
          const e = w.get(action.id);
          if (!e) return;
          // morph: pop out, swap at the midpoint, settle back
          const punch = k < 0.5 ? 1 + k * 0.5 : 1.25 - (k - 0.5) * 0.5;
          w.trans(e.id).sq = punch;
          if (k >= 0.5 && e.word !== action.res.word) {
            // a solid model keeps the way it faces when it turns into a model drawn the other way round (a robot
            // standing front-on becoming a truck drawn side-on)
            const before = isSolidFigure(e) ? figureOfEntity(e) : null;
            const facing = before ? restFacing(e, before) : null;
            e.word = action.res.word;
            const after = facing !== null && isSolidFigure(e) ? figureOfEntity(e) : null;
            if (after && facing !== null) {
              e.yaw = wrapYaw(after.view === 'side' ? facing + 90 : facing);
              e.flip = false;
            }
            e.label = action.res.placeholder ? action.word ?? action.res.word : action.res.word;
            e.sprite = { ...action.res.sprite };
            e.kind = action.res.kind;
            e.heightM = action.res.heightM;
            e.solid = action.res.solid;
            e.huge = action.res.huge;
            e.massClass = massClassFor(e.kind, e.heightM);
            engine.emit({ type: 'morph', id: e.id, word: e.word });
          }
        },
        () => {
          const e = w.get(action.id);
          if (!e) return false;
          if (action.face) engine.faceOnce(e, action.face);
          if (action.expression) {
            const prev = e.state.expression;
            if (action.expression === 'neutral') delete e.state.expression;
            else e.state.expression = action.expression;
            if (prev !== e.state.expression) engine.emit({ type: 'stateChange', id: e.id, key: 'expression', value: action.expression });
          }
          if (action.state) {
            const wasDead = isDead(e);
            // the reaction table's memory keys are not state: what the thing remembers (mind/memory.ts)
            if (typeof action.state.felt === 'string') engine.memory.felt(e, action.state);
            for (const [key, value] of Object.entries(action.state)) {
              if (isFeltKey(key)) continue;
              // dead is dead: brought back to life only when nothing vital is off (reattach the head first)
              if (key === 'dead' && value !== true && wasDead && missingVital(e)) continue;
              const prev = e.state[key];
              e.state[key] = value;
              if (prev !== value) engine.emit({ type: 'stateChange', id: e.id, key, value });
            }
            if (!wasDead && isDead(e) && canDie(engine, e)) onDeath(engine, e, engine.scheduler.current);
          }
          return true;
        },
        () => {
          const e = w.get(action.id);
          if (e) w.trans(e.id).sq = 1;
        },
        delay,
      ),
    );
  }
  if (action.scale !== undefined) {
    let from = 1;
    const to = action.scale;
    tasks.push(
      new Tween(
        action.id,
        'scale',
        dur,
        (k) => {
          const e = w.get(action.id);
          if (e) e.scale = lerp(from, to, easeInOut(k));
        },
        () => {
          const e = w.get(action.id);
          if (!e) return false;
          from = e.scale;
          return true;
        },
        undefined,
        delay,
      ),
    );
  }
  // knocked out or dead, a body falls over where it stands (and stays down); coming round, it gets up again, unless
  // it is dead (the state above is set first: these read what it came to)
  const ko = action.state?.knocked_out;
  const dead = action.state?.dead;
  if (action.tilt !== undefined || typeof ko === 'boolean' || typeof dead === 'boolean') {
    let from = 0;
    let to = 0;
    /** Dying: it drops like a sack and bounces once where it lands. */
    let drops = false;
    tasks.push(
      new Tween(
        action.id,
        'tilt',
        dur,
        (k) => {
          const e = w.get(action.id);
          if (!e) return;
          if (!drops) e.tilt = lerp(from, to, easeInOut(k));
          else e.tilt = k < 0.75 ? lerp(from, to, easeIn(k / 0.75)) : to - 7 * Math.sin((Math.PI * (k - 0.75)) / 0.25);
        },
        () => {
          const e = w.get(action.id);
          if (!e) return false;
          from = e.tilt;
          const down = (isDead(e) && canDie(engine, e)) || e.state.knocked_out === true;
          to = action.tilt ?? (down ? KNOCKED_TILT : 0);
          drops = dead === true && action.tilt === undefined && isDead(e) && Math.abs(to - from) > 30;
          return true;
        },
        undefined,
        delay,
      ),
    );
  }
  return tasks;
}

function animTask(action: AnimAction, engine: Engine): Task {
  const w = engine.world;
  const times = Math.max(1, Math.round(action.times ?? 1));
  const name = action.name;
  if (isGesture(name)) {
    // a gesture: the engine only keeps time; puppets move their own pieces, plain drawings their whole card
    const dur = GESTURE_SECONDS[name] * times;
    return new Tween(
      action.id,
      'gesture',
      dur,
      (k) => {
        if (w.has(action.id)) w.trans(action.id).gesture = { name, t: k * dur, dur };
      },
      () => {
        const e = w.get(action.id);
        if (!e) return false;
        // a code-drawn figure plays the gesture's clip: one its rig lacks is a coded warning (§1.6)
        const fig = figureOfEntity(e);
        if (fig && !clipForGesture(fig, name)) engine.warn('NO_CLIP', `${e.word} has no clip for the gesture "${name}"`);
        engine.emit({ type: 'anim', id: action.id, name, times });
        return true;
      },
      () => {
        if (w.has(action.id)) delete w.trans(action.id).gesture;
      },
      action.delay ?? 0,
    );
  }
  const cycle: Record<string, number> = { hop: 0.5, wobble: 0.8, shake: 0.5, spin: 0.8, bounce: 0.5, fall_over: 0.6, pulse: 0.5, whirl: WHIRL_TURN_S };
  const dur = cycle[action.name] * times;
  let baseTilt = 0;
  let baseScale = 1;
  let baseYaw = 0;
  // a solid model spins round once on the spot (a flat cutout cartwheels in its plane)
  let turnSpin = false;
  // a whirl of a thing in a hand turns it round the hand (a view's business, the transient's `whirl`); a free
  // thing turns on the spot
  let heldWhirl = false;
  const usesTilt = action.name === 'wobble' || action.name === 'spin' || action.name === 'fall_over';
  const usesScale = action.name === 'pulse';
  return new Tween(
    action.id,
    usesTilt ? 'tilt' : usesScale ? 'scale' : action.name === 'whirl' ? 'facing' : undefined,
    dur,
    (k) => {
      const e = w.get(action.id);
      if (!e) return;
      const tr = w.trans(e.id);
      // whole-body moves scale with the thing's height h (§8.1): a dog hops 0.23 m, a man 0.7 m, a dragon 1 m
      const h = bodyHeight(e);
      const c = (k * times) % 1; // progress within the current cycle
      switch (action.name) {
        case 'hop':
          tr.ofs[1] = Math.sin(c * Math.PI) * Math.min(2.4, Math.max(0.04, h * 0.4));
          break;
        case 'wobble':
          e.tilt = baseTilt + Math.sin(c * Math.PI * 4) * 12 * (1 - c);
          break;
        case 'shake':
          tr.ofs[0] = Math.sin(c * Math.PI * 12) * h * 0.06 * (1 - c);
          break;
        case 'spin':
          if (turnSpin) e.yaw = baseYaw + easeInOut(c) * 360;
          else e.tilt = baseTilt + easeInOut(c) * 360;
          break;
        case 'bounce':
          tr.sq = 1 - Math.sin(c * Math.PI) * 0.25;
          tr.ofs[1] = Math.sin(c * Math.PI) * h * 0.03;
          break;
        case 'fall_over':
          e.tilt = lerp(baseTilt, KNOCKED_TILT, easeIn(k));
          break;
        case 'pulse':
          e.scale = baseScale * (1 + Math.sin(c * Math.PI) * 0.15);
          break;
        case 'whirl': {
          // up to speed in the first turn, steady, and slowing in the last
          const a = whirlAngle(k, times);
          if (heldWhirl) tr.whirl = a;
          else e.yaw = baseYaw + a;
          break;
        }
      }
    },
    () => {
      const e = w.get(action.id);
      if (!e) return false;
      baseTilt = e.tilt;
      baseScale = e.scale;
      baseYaw = e.yaw ?? 0;
      turnSpin = action.name === 'spin' && isSolidFigure(e);
      heldWhirl = action.name === 'whirl' && !!e.parent && !!e.anchor?.startsWith('@');
      engine.emit({ type: 'anim', id: action.id, name: action.name, times });
      return true;
    },
    () => {
      const e = w.get(action.id);
      if (!e) return;
      const tr = w.trans(e.id);
      tr.ofs[0] = 0;
      tr.ofs[1] = 0;
      tr.sq = 1;
      if (action.name === 'spin' || action.name === 'wobble') e.tilt = baseTilt;
      // ends facing exactly as it began
      if (turnSpin || (action.name === 'whirl' && !heldWhirl)) e.yaw = baseYaw;
      delete tr.whirl;
      if (action.name === 'pulse') e.scale = baseScale;
    },
    action.delay ?? 0,
  );
}

function removeTasks(action: RemoveAction, engine: Engine): Task[] {
  const w = engine.world;
  const ids = action.id === 'all' ? w.list().map((e) => e.id) : [action.id];
  const how = action.how ?? 'pop';
  const delay = action.delay ?? 0;
  return ids.map((id) => {
    let h = 1;
    let body = 1;
    let y0 = 0;
    let s0 = 1;
    const dur = how === 'fade' ? 0.6 : how === 'sink' ? 0.8 : how === 'fly_away' ? 1.2 : how === 'explode' ? 0.25 : 0.4;
    return new Tween(
      id,
      how === 'fade' || how === 'fly_away' ? 'alpha' : how === 'sink' ? 'y' : 'scale',
      dur,
      (k) => {
        const e = w.get(id);
        if (!e) return;
        switch (how) {
          case 'fade':
            e.alpha = 1 - k;
            break;
          case 'sink':
            e.pos[1] = y0 - h * easeIn(k);
            break;
          case 'fly_away':
            e.pos[1] = y0 + 6 * body * easeIn(k);
            e.alpha = 1 - k;
            break;
          case 'explode':
            e.scale = s0 * (1 + k * 0.6);
            e.alpha = 1 - easeIn(k);
            break;
          case 'pop':
          default:
            e.scale = s0 * (k < 0.35 ? 1 + k : Math.max(0.001, 1.35 * (1 - (k - 0.35) / 0.65)));
            break;
        }
      },
      () => {
        const e = w.get(id);
        if (!e) return false;
        h = renderHeight(e);
        body = bodyHeight(e);
        y0 = e.pos[1];
        s0 = e.scale;
        if (how === 'explode') engine.emit({ type: 'effect', key: `explode:${id}:${engine.time.toFixed(2)}`, name: 'explosion', pos: w.worldPos(e), dur: 1.2 });
        return true;
      },
      () => {
        engine.removeEntity(id, how);
      },
      delay,
    );
  });
}

/** A piece comes off its owner, becomes its own thing at the same spot, and falls to the ground. A living thing
 *  that loses its head (a paper cutout's pops off) or is cut in half is dead: it falls over and lies there for good,
 *  and the head bounces once where it lands. */
function detachTasks(action: ResolvedDetach, engine: Engine): Task[] {
  return [
    new Tween(
      action.id,
      undefined,
      0,
      () => undefined,
      () => {
        const got = engine.detachPiece(action.id, action.part, action.newId);
        if (got === null) return false;
        const owner = engine.world.get(action.id);
        // a living thing that loses its head (or is cut in half) is dead, for good (death.ts)
        if (owner && vitalLoss(engine, owner, got)) {
          engine.run([{ op: 'set', id: owner.id, state: { dead: true }, dur: 0.7, delay: 0.2 }, { op: 'anim', id: got, name: 'bounce', delay: 1 }], `rule_dead_${engine.nextKey()}`);
        }
        return true;
      },
      undefined,
      action.delay ?? 0,
    ),
    new FallTask(action.newId, engine, (action.delay ?? 0) + 0.01, action.id),
  ];
}

function reattachTask(action: ReattachAction, engine: Engine): Task {
  return new Tween(
    action.id,
    undefined,
    0,
    () => undefined,
    () => engine.reattachPiece(action.id, action.part),
    undefined,
    action.delay ?? 0,
  );
}

/** Degrees in (-180, 180]. */
function wrapDeg(a: number): number {
  const m = ((a % 360) + 360) % 360;
  return m > 180 ? m - 360 : m;
}
const isWholeTurn = (a: number): boolean => Math.abs(a) > 1e-6 && Math.abs(wrapDeg(a)) < 1e-6;

/** The parts each script has turned, so its end wraps each once. */
const turnedBy = new WeakMap<Script, Set<string>>();

/**
 * At the end of the script that turned it, a part's angles wrap into (-180, 180]: they look the same, and the
 * next script's turns start from there (a wheel spun 360 degrees is where it started, so the next spin turns it
 * again). Within the script they accumulate, so the kick scooter's wheels roll 980 degrees out and all the way
 * back (§8.1). A part another script is turning now is left to that script's end.
 */
function wrapAtEnd(script: Script, engine: Engine, id: string, channel: Channel, part: string): void {
  const key = `${id}\u0000${part}`;
  let set = turnedBy.get(script);
  if (!set) turnedBy.set(script, (set = new Set()));
  if (set.has(key)) return;
  set.add(key);
  script.ends.push(() => {
    if (engine.scheduler.isClaimed(id, channel)) return;
    const e = engine.world.get(id);
    const p = e?.pose?.[part];
    if (!e || !p?.r) return;
    const r: Vec3 = [wrapDeg(p.r[0]), wrapDeg(p.r[1]), wrapDeg(p.r[2])];
    if (r.every((v, i) => Math.abs(v - p.r![i]) < 1e-6)) return;
    const out: PartPose = { ...p, r };
    if (r.every((v) => Math.abs(v) < 1e-6)) delete out.r;
    if (Object.keys(out).length) e.pose![part] = out;
    else {
      delete e.pose![part];
      if (!Object.keys(e.pose!).length) delete e.pose;
    }
  });
}

/**
 * One part of a code-drawn thing glides to a new pose: turn, shift and size ease there over `dur`; a spin rate
 * takes effect at once. A part back at rest is dropped from the entity's poses. Turns accumulate until the script
 * ends (see `wrapAtEnd`); a turn back to rest from a whole number of turns does not unwind them, since the part
 * already looks as it does at rest (a rollercoaster train after its loop levels off, it does not loop backwards).
 */
export function poseTask(action: Pick<PoseAction, 'id' | 'part' | 'rot' | 'move' | 'scale' | 'spin' | 'dur' | 'delay' | 'times'>, engine: Engine, script?: Script): Task {
  let from: PartPose = {};
  let to: PartPose = {};
  let part = action.part;
  // times: there and back again that many times (each taking dur), ending where it began
  const times = action.times !== undefined ? Math.max(1, Math.round(action.times)) : 0;
  const dur = (action.dur ?? 0.4) * (times || 1);
  const lerp3 = (a: Vec3 | undefined, b: Vec3 | undefined, k: number): Vec3 => {
    const p = a ?? [0, 0, 0];
    const q = b ?? [0, 0, 0];
    return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k];
  };
  const write = (e: Entity, p: PartPose) => {
    const rest = (v?: Vec3) => !v || (Math.abs(v[0]) < 1e-6 && Math.abs(v[1]) < 1e-6 && Math.abs(v[2]) < 1e-6);
    const out: PartPose = {};
    if (!rest(p.r)) out.r = p.r;
    if (!rest(p.t)) out.t = p.t;
    if (p.s !== undefined && Math.abs(p.s - 1) > 1e-6) out.s = p.s;
    if (!rest(p.w)) out.w = p.w;
    if (Object.keys(out).length) {
      e.pose ??= {};
      e.pose[part] = out;
    } else if (e.pose) {
      delete e.pose[part];
      if (!Object.keys(e.pose).length) delete e.pose;
    }
  };
  // the part a name means, found when the step starts (the channel is claimed on it, so "Door" and "door" are one)
  let found: string | null | undefined;
  const resolve = (): string | null => {
    if (found !== undefined) return found;
    const e = engine.world.get(action.id);
    const fig = e ? figureOfEntity(e) : null;
    found = (fig && findPart(fig, action.part)?.name) || null;
    return found;
  };
  const tween = new Tween(
    action.id,
    undefined,
    dur,
    (k) => {
      const e = engine.world.get(action.id);
      if (!e) return;
      const t = times ? 0.5 - 0.5 * Math.cos(2 * Math.PI * k * times) : easeInOut(k);
      write(e, {
        r: lerp3(from.r, to.r, t),
        t: lerp3(from.t, to.t, t),
        s: (from.s ?? 1) + ((to.s ?? 1) - (from.s ?? 1)) * t,
        w: to.w,
      });
    },
    () => {
      const e = engine.world.get(action.id);
      const name = resolve();
      if (!e) return false;
      if (!name) {
        // a part that is not there is said out loud, not skipped in silence
        const msg = `${e.word} has no part "${action.part}" to pose`;
        if (figureOfEntity(e)) {
          engine.warn('ANCHOR_MISSING', msg);
          if (anchorsStrict()) throw new AnchorError('ANCHOR_MISSING', msg);
        }
        return false;
      }
      part = name;
      from = structuredClone(e.pose?.[part] ?? {});
      to = {
        r: action.rot ?? from.r,
        t: action.move ?? from.t,
        s: action.scale ?? from.s,
        w: action.spin ?? from.w,
      };
      if (from.r && to.r) {
        const back = to.r;
        from.r = from.r.map((a, i) => (Math.abs(back[i]) < 1e-6 && isWholeTurn(a) ? 0 : a)) as Vec3;
      }
      if (script) wrapAtEnd(script, engine, action.id, `pose:${part}`, part);
      engine.emit({ type: 'pose', id: action.id, part });
      return true;
    },
    undefined,
    action.delay ?? 0,
  );
  // the scheduler claims the channel as the step starts, before start(): resolve the part for it then
  Object.defineProperty(tween, 'channel', { get: (): Channel => `pose:${resolve() ?? action.part}`, set: () => undefined, configurable: true });
  return tween;
}

/** How many things other than `id` are attached on an anchor of `to` (top and base take any number). */
function usedOf(engine: Engine, id: string, to: string, a: FigAnchor): number {
  if (a.type === 'top' || a.type === 'base') return 0;
  return engine.world.children(to).filter((c) => c.id !== id && c.anchor === `@${a.name}`).length;
}

/** What a v1 `where` word asks for when it names no anchor: the anchor types that answer it. */
const WHERE_TYPES: Record<string, AnchorType[]> = { inside: ['inside', 'slot'], held: ['hand', 'mouth'] };

/**
 * Where an attach puts a thing, as stored on the attachment: `@` and the canonical name of an anchor of the
 * target. A name finds its anchor (v1 socket names find theirs, design §1.2); an anchor type or a v1 word
 * (inside, held) the first free one that fits, in canonical order (the toaster's second slot when the first is
 * full); no `where`, or a name the target lacks, its derived top. Plain anchors stay for things with no figure.
 */
function anchorFor(engine: Engine, id: string, to: string, where: string | undefined): Anchor {
  const t = engine.world.get(to);
  const fig = t ? figureOfEntity(t) : null;
  if (!where || where === 'top' || where === '@top') return '@top';
  if (!t || !fig) return where === 'held' || where === 'front' || where === 'inside' ? where : '@top';
  const named = v1AnchorName(fig, where.replace(/^@/, ''));
  if (named) return `@${named}`;
  const ref = parseAnchorRef(where);
  if (ref && (ref.type || ref.name !== undefined || ref.kind)) {
    // a reference (`bunk_bed_1@top`, `sofa_1@seat`, `bunk_bed_1.topL2`): its role is the target, its anchor is where
    const res = resolveAnchor(fig, where, 'place', { strict: false, free: (a) => usedOf(engine, id, to, a) < (a.slots ?? 1), scale: t.scale });
    if (res.ok && res.anchors.length) return `@${res.anchors[0].name}`;
  }
  const types = WHERE_TYPES[where] ?? [where.replace(/^@/, '')];
  const used = (a: FigAnchor) => usedOf(engine, id, to, a);
  const child = engine.world.get(id);
  const cf = child ? figureOfEntity(child) : null;
  // what fits is measured on the principal box (a sheet drawn turned is no wider for it, design §2.7)
  const item: Vec3 | undefined = child && cf ? principalExtents(cf, child.scale) : undefined;
  let first: FigAnchor | undefined;
  for (const type of types) {
    const res = resolveAnchor(fig, `t@${type}`, 'place', { strict: false, free: (a) => used(a) < (a.slots ?? 1), ...(item ? { item } : {}), scale: t.scale });
    if (res.ok) return `@${res.anchors[0].name}`;
    if (res.code === 'NO_SLOT' && !first) {
      const all = resolveAnchor(fig, `t@${type}`, 'set', { strict: false });
      if (all.ok) first = all.anchors[0];
    }
  }
  if (first) {
    // every one is taken: v1 lists double up (their own setups fill a slot again after a refill)
    engine.warn('NO_SLOT', `no free ${where} on ${t.word}`);
    return `@${first.name}`;
  }
  if (where === 'held' || where === 'front' || where === 'inside') return where;
  engine.warn('ANCHOR_MISSING', `${t.word} has no ${where}; put on its top`);
  return '@top';
}

function operateTask(action: OperateAction, engine: Engine): Task {
  // the step lasts as long as a door takes to swing, so "open, then close" shows the open
  return new Tween(
    action.id,
    undefined,
    0.5,
    () => undefined,
    () => engine.operate(action.id, action.part, action.to),
    undefined,
    action.delay ?? 0,
  );
}

/** Says in a `par` beside a motion of the speaker's own (a wave and "Hi there!"): no beat. */
const MOVING_SAYS = new WeakSet<Step2>();
/** Ops that move their `id` (or, for a call or a use, the roles they name). */
const MOVES = new Set<Step2['op']>(['anim', 'reach', 'pose', 'move', 'operate', 'use', 'call', 'attach', 'detach', 'drop', 'remove', 'spawn']);

/** Whether a step among `list` (but `not`) moves `id`. */
function movesIn(list: readonly Step2[], id: string, not?: Step2): boolean {
  return list.some((s) => {
    if (s === not) return false;
    if (s.op === 'par') return movesIn(s.do, id);
    if (!MOVES.has(s.op)) return s.op === 'set' && s.id === id && (s.tilt !== undefined || s.scale !== undefined);
    if (s.op === 'call') return Object.values(s.roles).includes(id);
    return 'id' in s && s.id === id;
  });
}

/**
 * Show, don't tell (design §8.4): a line said by a thing that is doing nothing else just then comes with a beat of
 * its body, so nobody only talks: a person nods (shakes their head at a "no", "won't" or "can't"), a creature hops
 * and a thing bounces. Nothing when it is already moving (a gesture, a walk, a reach held, a hop) or hidden.
 */
function beatTask(engine: Engine, script: Script, id: string, text: string, delay: number): Task | null {
  const e = engine.world.get(id);
  if (!e || e.hidden || e.structure || e.id === engine.world.player.held) return null;
  const tr = engine.world.transient.get(id);
  if (tr && (tr.gesture || tr.clip || tr.ik || tr.ofs[1] !== 0 || tr.sq !== 1)) return null;
  // never taken from another command (it would lose the speaker), nor from a step of this one still going
  for (const ch of ['gesture', 'xz', 'y', 'tilt', 'facing'] as const) if (engine.scheduler.isClaimed(id, ch)) return null;
  if (script.running.some((t) => t.entity === id)) return null;
  const fig = figureOfEntity(e);
  const no = /\b(no|not|won't|can't|don't|too)\b/i.test(text);
  let name: AnimAction['name'];
  if (fig?.rig === 'biped' && clipForGesture(fig, no ? 'shake_head' : 'nod')) name = no ? 'shake_head' : 'nod';
  else name = e.kind === 'animal' || e.kind === 'human' || e.kind === 'humanoid' ? 'hop' : 'bounce';
  return animTask({ op: 'anim', id, name, ...(delay ? { delay } : {}) }, engine);
}

function sayTask(action: SayAction, engine: Engine): Task {
  const dur = action.dur ?? 2.5;
  return new Tween(
    undefined,
    undefined,
    Math.min(dur, 0.8),
    () => undefined,
    () => {
      // the player is no thing, but says their lines in a talk turn
      if (action.id && action.id !== 'player' && !engine.world.has(action.id)) return false;
      engine.emit({ type: 'say', id: action.id, text: action.text, dur });
      return true;
    },
    undefined,
    action.delay ?? 0,
  );
}

function effectTask(action: EffectAction, engine: Engine, aim?: Vec3): Task {
  const dur = action.loop ? 0 : (action.dur ?? 2);
  const key = `${action.name}:${action.id ?? 'pos'}:${engine.nextKey()}`;
  return new Tween(
    undefined,
    undefined,
    dur,
    () => undefined,
    () => {
      const w = engine.world;
      let pos: Vec3 | undefined;
      if (action.id) {
        const e = w.get(action.id);
        if (!e) return false;
        if (action.loop) {
          if (!e.effects.includes(action.name)) e.effects.push(action.name);
        }
      } else {
        const p = action.at ? resolvePlace(action.at, w, { radius: 0.3, heightM: 1 }, engine.rngFor('effect')) : null;
        pos = p ? p.pos : [w.player.pos[0] - Math.sin(w.player.yaw) * 3, 0, w.player.pos[2] - Math.cos(w.player.yaw) * 3];
      }
      // poured where the player looks (aim.ts): the stream is drawn at the point; what it wets is still the thing
      if (aim && action.id) pos = [aim[0], aim[1], aim[2]];
      engine.emit({ type: 'effect', key, name: action.name, id: action.id, pos, dur: action.loop ? undefined : dur, loop: action.loop });
      return true;
    },
    () => {
      if (!action.loop) engine.emit({ type: 'effectStop', key });
    },
    action.delay ?? 0,
  );
}

export function makeTasks(any: AnyAction, _script: Script, engine: Engine): Task[] {
  // a bound program's steps (v2) have tasks of their own
  if (_script.lang === 2) return makeTasks2(any as Step2, _script, engine);
  const action = any as ResolvedAction;
  switch (action.op) {
    case 'spawn':
      return [new SpawnTask(action as ResolvedSpawn, engine)];
    case 'build':
      return [new BuildTask(action as ResolvedBuild, engine)];
    case 'move':
      // a move inside a click's act, or relative to the mover itself (a step aside, backing up), keeps its facing
      return [new MoveTask(action, engine, _script.id.startsWith('act_') || action.to.of === action.id)];
    case 'set':
      return setTasks(action as ResolvedSet, engine);
    case 'anim':
      return [animTask(action, engine)];
    case 'attach':
      return [
        new Tween(
          action.id,
          undefined,
          0,
          () => undefined,
          () => {
            const ok = engine.world.attach(action.id, action.to, anchorFor(engine, action.id, action.to, action.where));
            if (ok) engine.emit({ type: 'attach', id: action.id, to: action.to });
            return ok;
          },
          undefined,
          action.delay ?? 0,
        ),
      ];
    case 'drop':
      return [new FallTask(action.id, engine, action.delay ?? 0)];
    case 'detach':
      return detachTasks(action, engine);
    case 'reattach':
      return [reattachTask(action, engine)];
    case 'operate':
      return [operateTask(action, engine)];
    case 'pose':
      return [poseTask(action, engine, _script)];
    case 'remove':
      return removeTasks(action, engine);
    case 'say':
      return [sayTask(action, engine)];
    case 'effect':
      return [effectTask(action, engine)];
    case 'wait':
      return [new WaitTask(action.dur)];
    case 'sky':
      return [
        new Tween(
          undefined,
          undefined,
          0,
          () => undefined,
          () => {
            engine.world.sky = action.time;
            engine.emit({ type: 'sky', time: action.time });
            return true;
          },
          undefined,
          action.delay ?? 0,
        ),
      ];
    default:
      return [];
  }
}

export { Tween, WaitTask };
export const _test = { SPEED_M, DEG, dir2 };

/* =================================================================================================================
 * v2 steps (design §3.5, §3.8): a bound program's steps. Names are looked up in the running script when each step
 * starts (program/rel.ts). An `Id` field runs the step once per entity it names, together: each member of a `many`
 * role, every occupant of an anchor reference (none: EMPTY). Measures become metres when their task starts, at the
 * entity's scale then. Tasks that act on a part find it in `resolve()`, so channels are claimed on resolved parts.
 * ============================================================================================================== */

/** A timed emitter a step registered (§3.8 EmitTask): the 1d kernel reads these; nothing here simulates heat. */
export interface EmitRecord {
  id: string;
  event: StepOf<'emit'>['event'];
  /** The anchor it emits from, by canonical name (none: the whole thing). */
  at?: string;
  temp?: number;
  power?: number;
  /** Engine time it stops. */
  until: number;
  cause: Cause;
}

/** Words that turn a mover on or off, as `operate` reads them (the same as Engine.operateFigure's). */
const OP_ON = ['open', 'on', 'start', 'go', 'run', 'spin', 'out', 'lit', 'light', 'extend', 'pull', 'unlock'];
const OP_OFF = ['close', 'closed', 'shut', 'off', 'stop', 'in', 'dark', 'retract', 'push', 'lock'];
const OP_UP = ['up', 'raise', 'lift'];
const OP_DOWN = ['down', 'lower'];
/** Primary grips by the kind of what they open (§3.5 `pick … primary`). */
export const PRIMARY_KINDS = ['door', 'lid', 'hatch', 'drawer', 'gate', 'flap', 'curtain', 'zip'];

/** A part's pose written back, dropped when it is at rest. */
function writePartPose(e: Entity, part: string, p: PartPose): void {
  const rest = (v?: Vec3) => !v || (Math.abs(v[0]) < 1e-6 && Math.abs(v[1]) < 1e-6 && Math.abs(v[2]) < 1e-6);
  const out: PartPose = {};
  if (!rest(p.r)) out.r = p.r;
  if (!rest(p.t)) out.t = p.t;
  if (p.s !== undefined && Math.abs(p.s - 1) > 1e-6) out.s = p.s;
  if (!rest(p.w)) out.w = p.w;
  if (Object.keys(out).length) {
    e.pose ??= {};
    e.pose[part] = out;
  } else if (e.pose) {
    delete e.pose[part];
    if (!Object.keys(e.pose).length) delete e.pose;
  }
}
const lerpV = (a: Vec3 | undefined, b: Vec3 | undefined, k: number): Vec3 => {
  const p = a ?? [0, 0, 0], q = b ?? [0, 0, 0];
  return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k];
};
const axisVec = (ax: 'x' | 'y' | 'z', k: number): Vec3 => [ax === 'x' ? k : 0, ax === 'y' ? k : 0, ax === 'z' ? k : 0];

/** The entity a program's spawns and detaches are named after: its `self`, else the command's actor. */
function selfOf(script: Script): string {
  const b = script.lookup('self');
  return (b?.k === 'ent' ? b.ids[0] : undefined) ?? script.root.cause.actor ?? 'thing';
}

/** Bind a spawned or detached thing's ref in the program's scope, and keep it for the thing's later clicks. */
function bindRef(script: Script, ref: string, id: string): void {
  let s = script;
  while (s.parent && !s.scope) s = s.parent;
  s.vars.set(ref, { k: 'ent', ids: [id] });
  s.refs?.set(ref, id);
}

/** A typed command's id for a thing it spawns, builds or takes off: its ref, the id the server allocated (§3.10);
 *  else the program's way, the ref after its `self`. */
function madeId(engine: Engine, script: Script, ref: string, fallback: string): string {
  return engine.uniqueId(script.root.streamed ? ref : fallback);
}

/** The joints or piece a part field names on a structure by name (§1.9): null when it is an anchor reference,
 *  or not on this structure. */
function structurePart(engine: Engine, script: Script, e: Entity, ref: string, op: 'operate' | 'detach' | 'reattach'): string[] | null {
  if (!e.structure) return null;
  const r = parseAnchorRef(ref);
  if (r?.name === undefined || anchorNamed(e, r.name)) return null;
  const who = entitiesOf(engine, script, r.role, true);
  if ('error' in who || who.ids[0] !== e.id) return null;
  return structureNamed(e.structure, r.name, op);
}

/** The entities an `Id` field names now (§3.2); warns when it names nothing, or EMPTY when nobody is there. */
function idsOf(engine: Engine, script: Script, ref: string, op: string, first = false, player = false): string[] {
  const got = entitiesOf(engine, script, ref, first);
  if ('error' in got) {
    engine.warn(got.error.code, `${op}: ${got.error.msg}`);
    return [];
  }
  if (!got.ids.length && got.occupants) engine.warn('EMPTY', `${op} on ${ref}: nobody is there`);
  return player ? got.ids : got.ids.filter((id) => id !== 'player');
}

/** The nearest v1 distance word to a length (v1 places take words). */
function distWord(m: number): NonNullable<MoveAction['to']['dist']> {
  const words = Object.entries(DIST_M) as Array<[NonNullable<MoveAction['to']['dist']>, number]>;
  return words.reduce((a, b) => (Math.abs(b[1] - m) < Math.abs(a[1] - m) ? b : a))[0];
}

/** A v2 relation place as a v1 place (whose `of` is an entity id). */
function v1Place(engine: Engine, script: Script, p: Extract<Place2, { rel: string }>): MoveAction['to'] | null {
  let of = 'player';
  if (p.of !== undefined) {
    const ids = idsOf(engine, script, p.of, 'place', true, true);
    if (!ids.length) return null;
    of = ids[0];
  }
  const dist = typeof p.dist === 'string' ? p.dist : p.dist !== undefined ? distWord(lenOf(engine, script, p.dist, of === 'player' ? null : { k: 'ent', id: of })) : undefined;
  return { rel: p.rel, of, ...(dist ? { dist } : {}), height: p.height ?? 'ground' };
}

/** A place's anchor, else the first of its `alt` that resolves (ANCHOR_MISSING when none does, §3.7). */
function placeTarget(engine: Engine, script: Script, p: Extract<Place2, { anchor: string }>, what: string): Target | null {
  for (const ref of [p.anchor, ...(p.alt ?? [])]) {
    const res = resolveRef(engine, script, ref, 'point');
    if (res.ok && res.targets.length === 1) return res.targets[0];
    if (!p.alt?.length && !res.ok) {
      engine.warn(res.code, `${what}: ${res.msg}`);
      return null;
    }
  }
  engine.warn('ANCHOR_MISSING', `${what}: none of ${[p.anchor, ...(p.alt ?? [])].join(', ')} is there`);
  return null;
}

const SIDE_DIR: Record<NonNullable<Extract<Place2, { anchor: string }>['side']>, Vec3> = { front: [0, 0, 1], back: [0, 0, -1], left: [1, 0, 0], right: [-1, 0, 0], above: [0, 1, 0] };

/** Where an anchor place is now: the anchor's point, moved by `side` to `dist` beyond its host box. */
function placeAt(engine: Engine, script: Script, t: Target, p: Extract<Place2, { anchor: string }>): Vec3 | null {
  const pt = pointOf(engine, t);
  if (!pt) return null;
  if (!p.side) return pt.at;
  const host = t.k === 'player' ? undefined : engine.world.get(t.id);
  const dir = host ? frameToWorld(host, SIDE_DIR[p.side]) : SIDE_DIR[p.side];
  const x = extentsOf(engine, t);
  const half = !x ? 0 : p.side === 'above' ? x.h / 2 : p.side === 'left' || p.side === 'right' ? x.w / 2 : x.d / 2;
  const d = half + (p.dist !== undefined ? lenOf(engine, script, p.dist, t) : 0);
  return [pt.at[0] + dir[0] * d, pt.at[1] + dir[1] * d, pt.at[2] + dir[2] * d];
}

/** The part a part-field target means: a part (a kind's group), an anchor's host part. */
function partsOfTarget(t: Target): string[] {
  if (t.k === 'part') return t.parts;
  if (t.k === 'anchor' && t.a.on) return [t.a.on];
  return [];
}

/** A v2 move (§3.5): to an anchor place (re-read as it moves), or by an offset in the mover's own frame; arrives on
 *  the 3D distance, over `dur` or at its speed; `arc` flies a parabola peaking 0.25 × the distance up. */
class Move2Task extends BaseTask {
  private e!: Entity;
  private from: Vec3 = [0, 0, 0];
  private dest: Vec3 = [0, 0, 0];
  private target: Target | null = null;
  private dur = 0;
  private t = 0;
  private phase = 0;
  private peak = 0;
  private style: NonNullable<StepOf<'move'>['style']> = 'walk';
  private last: Vec3 = [0, 0, 0];
  /** Along the ground: round what is in the way at `speed` (or, sliding, stopped by it), over `flat0` metres. */
  private steer?: Steer;
  private speed = 0;
  private flat0 = 0;
  constructor(
    private readonly step: StepOf<'move'>,
    id: string,
    private readonly script: Script,
    private readonly engine: Engine,
    private readonly keepYaw: boolean,
  ) {
    super(step.delay ?? 0);
    this.entity = id;
    this.channel = 'xz';
  }
  claims = [] as Array<{ entity: string; channel: Channel }>;
  resolve(): boolean {
    this.claims = [{ entity: this.entity!, channel: 'y' }];
    return true;
  }
  start(): boolean {
    const w = this.engine.world;
    const e = w.get(this.entity!);
    if (!e || confined(this.engine, e.id)) return false;
    this.e = e;
    const living = e.kind === 'animal' || e.kind === 'human' || e.kind === 'humanoid';
    this.style = this.step.style ?? (living ? 'walk' : 'slide');
    let speed = this.step.speed ? SPEED_M[this.step.speed] : e.kind === 'animal' ? 2.2 : living ? 1.4 : 2.5;
    if ((this.style === 'fly' || this.style === 'arc') && !this.step.speed) speed = 3;
    // a walker's speed scales with its legs (Froude, §7.5); arcs and slides keep theirs
    if (this.style === 'walk' || this.style === 'hop' || this.style === 'fly') speed = gaitSpeed(e, speed, this.style);
    const parent = e.parent ? w.get(e.parent) : undefined;
    const seated = !!parent && !!e.anchor?.startsWith('@') && parentAnchor(parent, e.anchor.slice(1))?.a.type === 'seat';
    w.detach(e.id);
    this.from = [...e.pos];
    const self: Target = { k: 'ent', id: e.id };
    if (this.step.by) {
      const off = this.step.by.map((l) => lenOf(this.engine, this.script, l, self)) as Vec3;
      const o = frameToWorld(e, off);
      this.dest = [this.from[0] + o[0], this.from[1] + o[1], this.from[2] + o[2]];
      // one getting out of a seat, with no rise or fall asked for, gets down: onto what is under where it ends
      if (seated && this.step.by[1] === 0) this.dest[1] = walkSurfaceAt(w, this.dest[0], this.dest[2], this.from[1]);
      // never into the ground: a fall asked for further than there is stops on it (fuzz: a baby moved 1.2 m down)
      this.dest[1] = Math.max(this.dest[1], w.ground(this.dest[0], this.dest[2]));
    } else if (this.step.to && 'rel' in this.step.to) {
      const place = v1Place(this.engine, this.script, this.step.to);
      if (!place) return false;
      this.dest = resolvePlace(place, w, { id: e.id, radius: footprintRadius(e), heightM: renderHeight(e) }, this.engine.rngFor('move', e.id)).pos;
    } else if (this.step.to) {
      this.target = placeTarget(this.engine, this.script, this.step.to, `move ${e.id}`);
      const at = this.target ? placeAt(this.engine, this.script, this.target, this.step.to) : null;
      if (!at) return false;
      this.dest = at;
    }
    const dist = Math.hypot(this.dest[0] - this.from[0], this.dest[1] - this.from[1], this.dest[2] - this.from[2]);
    this.dur = this.step.dur ?? (speed === Infinity ? 0 : dist / speed);
    if (this.style === 'arc') this.peak = 0.25 * dist;
    this.last = [...this.from];
    w.trans(e.id).walk = this.keepYaw ? 'keep' : 'face';
    // standing free on the ground to the ground (not out of a hand or a seat, not a throw or a flight): it goes round
    // what is in the way, all but what it goes to
    const grounded = (q: Vec3) => Math.abs(q[1] - walkSurfaceAt(w, q[0], q[2], q[1] + 0.3)) < Math.min(0.1, 0.25 * renderHeight(e));
    if (!parent && this.style !== 'fly' && this.style !== 'arc' && this.dur > 1e-6 && grounded(this.from) && grounded(this.dest)) {
      this.flat0 = Math.hypot(this.dest[0] - this.from[0], this.dest[2] - this.from[2]);
      this.speed = this.flat0 / this.dur;
      const skip = this.target && this.target.k !== 'player' ? [this.target.id] : [];
      // what an act moves is not stopped by the one acting (the man pushing the car is right behind it)
      const actor = this.script.lookup('self');
      if (this.style === 'slide' && actor?.k === 'ent') skip.push(...actor.ids.filter((x) => x !== e.id));
      if (this.flat0 > 1e-3) {
        const body = moverBody(e, { skip, turns: !this.keepYaw });
        // a walker never goes into something solid to stand there: the nearest free spot round it instead
        // (approach.ts); what it goes to (a seat, a bed) it may go into
        if (living && this.style !== 'slide') {
          const free = standSpot(w, e, body, this.dest, this.dest);
          if (free && (free[0] !== this.dest[0] || free[2] !== this.dest[2])) {
            this.dest = [free[0], this.dest[1], free[2]];
            this.flat0 = Math.hypot(this.dest[0] - this.from[0], this.dest[2] - this.from[2]);
          }
        }
        if (this.flat0 > 1e-3) this.steer = new Steer(w, e, body, this.style === 'slide' ? 'stop' : 'steer');
      }
    }
    if (this.dur <= 1e-6) {
      e.pos = [...this.dest];
      this.finish();
      return false;
    }
    return true;
  }
  update(dt: number): boolean {
    const e = this.e;
    const w = this.engine.world;
    if (!w.has(e.id)) return true;
    if (this.target && this.step.to && 'anchor' in this.step.to) {
      const at = placeAt(this.engine, this.script, this.target, this.step.to);
      if (at) this.dest = at;
    }
    this.t += dt;
    if (this.steer) return this.steered(dt);
    const k = Math.min(1, this.t / this.dur);
    const p: Vec3 = [this.from[0] + (this.dest[0] - this.from[0]) * k, this.from[1] + (this.dest[1] - this.from[1]) * k, this.from[2] + (this.dest[2] - this.from[2]) * k];
    if (this.style === 'arc') p[1] += 4 * this.peak * k * (1 - k);
    const dx = this.dest[0] - this.from[0], dz = this.dest[2] - this.from[2];
    // a throw flies the way it is going (views point a blade along it)
    if (this.style === 'arc') w.trans(e.id).flight = k < 1 ? [dx, this.dest[1] - this.from[1] + 4 * this.peak * (1 - 2 * k), dz] : undefined;
    const flat = Math.hypot(dx, dz);
    if (flat > 0.02 && !this.keepYaw && isSolidFigure(e)) {
      const fig = figureOfEntity(e)!;
      const heading = (Math.atan2(dx, dz) * 180) / Math.PI;
      e.yaw = wrapYaw(fig.view === 'side' ? heading + 90 : heading);
      e.flip = false;
    }
    // wheels turn and a walker's gait advances by the distance covered (§7.5); an arc is a throw, not a walk
    const own = travel(this.engine, e, Math.hypot(p[0] - this.last[0], p[2] - this.last[2]), dt, this.style === 'arc' ? 'slide' : this.style);
    this.last = [...p];
    e.pos = p;
    const tr = w.trans(e.id);
    this.phase += dt;
    const h = bodyHeight(e);
    if (own) tr.ofs[1] = 0;
    else if (this.style === 'walk') tr.ofs[1] = Math.abs(Math.sin(this.phase * 9)) * Math.min(0.08, h * 0.05);
    else if (this.style === 'hop') tr.ofs[1] = Math.abs(Math.sin(this.phase * 6)) * Math.min(0.5, h * 0.6);
    else if (this.style === 'fly') tr.ofs[1] = Math.sin(this.phase * 3) * 0.08 * h;
    if (k < 1) return false;
    this.finish();
    return true;
  }
  /** A step along the ground round what is in the way; its height goes from where it began to where it is going as
   *  it gets nearer. It ends there, or right by it with the way shut, or where it stopped getting anywhere (or,
   *  sliding, where it hit something), or when it has taken far longer than it should. */
  private steered(dt: number): boolean {
    const e = this.e;
    const w = this.engine.world;
    const steer = this.steer!;
    const [mx, mz] = steer.advance(this.dest[0], this.dest[2], this.speed * dt, dt);
    const moved = Math.hypot(mx, mz);
    const left = Math.hypot(this.dest[0] - e.pos[0], this.dest[2] - e.pos[2]);
    const k = clamp(1 - left / this.flat0, 0, 1);
    e.pos[1] = this.from[1] + (this.dest[1] - this.from[1]) * k;
    if (left < 1e-3) e.pos = [...this.dest];
    if (moved > 1e-3 && !this.keepYaw && isSolidFigure(e)) {
      const fig = figureOfEntity(e)!;
      const heading = (Math.atan2(mx, mz) * 180) / Math.PI;
      e.yaw = wrapYaw(fig.view === 'side' ? heading + 90 : heading);
      e.flip = false;
    }
    const own = travel(this.engine, e, moved, dt, this.style);
    const tr = w.trans(e.id);
    this.phase += dt;
    const h = bodyHeight(e);
    if (own) tr.ofs[1] = 0;
    else if (this.style === 'walk') tr.ofs[1] = Math.abs(Math.sin(this.phase * 9)) * Math.min(0.08, h * 0.05);
    else if (this.style === 'hop') tr.ofs[1] = Math.abs(Math.sin(this.phase * 6)) * Math.min(0.5, h * 0.6);
    const near = steer.body.r + steer.body.len + 0.75;
    if (left >= 1e-3 && this.t < this.dur * DETOUR + DETOUR_S && !steer.stuck && !(steer.blocked && (this.style === 'slide' || left < near))) return false;
    this.finish();
    return true;
  }
  private finish(): void {
    const e = this.e;
    const w = this.engine.world;
    const tr = w.trans(e.id);
    tr.ofs[1] = 0;
    tr.sq = 1;
    delete tr.walk;
    endTravel(this.engine, e.id);
    // an item arriving at a hand (or chest, or mouth) reserved for it is caught there (§1.8, §10 example 9)
    const to = this.target && this.target.k !== 'player' ? this.target.id : null;
    const held = to ? this.engine.occupancy.reservationsOf(e.id).find((r) => r.entity === to && ['hand', 'chest', 'mouth'].includes(anchorNamed(w.get(to)!, r.anchor)?.type ?? '')) : undefined;
    if (held && w.attach(e.id, held.entity, `@${held.anchor}`)) this.engine.emit({ type: 'attach', id: e.id, to: held.entity });
    // a landing just above the ground lands on it; "just" is relative, so a tiny fairy can float two centimetres
    else if (w.heightAboveGround(e) <= Math.min(0.05, 0.1 * e.heightM * e.scale)) e.pos[1] = w.ground(e.pos[0], e.pos[2]);
    if (this.step.face) {
      const f = idsOf(this.engine, this.script, this.step.face, 'move face', true, true)[0];
      if (f) this.engine.faceOnce(e, f);
    }
    this.engine.emit({ type: 'arrive', id: e.id, ...(to ? { target: to } : {}) });
  }
  cancel(): void {
    if (!this.e) return;
    endTravel(this.engine, this.e.id);
    const tr = this.engine.world.trans(this.e.id);
    tr.ofs[1] = 0;
    tr.sq = 1;
    delete tr.walk;
  }
}

/** `roll` (§3.5, §3.8): along the thing's facing by a signed distance, or to a place, keeping its facing. */
class RollTask extends BaseTask {
  private e!: Entity;
  private from: Vec3 = [0, 0, 0];
  private dest: Vec3 = [0, 0, 0];
  private dur = 0;
  private t = 0;
  private sign = 1;
  private done = 0;
  private dist = 0;
  /** On the ground it stops at what it runs into. */
  private steer?: Steer;
  constructor(
    private readonly step: StepOf<'roll'>,
    id: string,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(step.delay ?? 0);
    this.entity = id;
    this.channel = 'xz';
  }
  start(): boolean {
    const w = this.engine.world;
    const e = w.get(this.entity!);
    if (!e || confined(this.engine, e.id)) return false;
    this.e = e;
    w.detach(e.id);
    this.from = [...e.pos];
    if (this.step.to) {
      let at: Vec3 | null = null;
      if ('rel' in this.step.to) {
        const place = v1Place(this.engine, this.script, this.step.to);
        if (place) at = resolvePlace(place, w, { id: e.id, radius: footprintRadius(e), heightM: renderHeight(e) }, this.engine.rngFor('roll', e.id)).pos;
      } else {
        const t = placeTarget(this.engine, this.script, this.step.to, `roll ${e.id}`);
        at = t ? placeAt(this.engine, this.script, t, this.step.to) : null;
      }
      if (!at) return false;
      this.dest = [at[0], 0, at[2]];
      const f = frameToWorld(e, [0, 0, 1]);
      this.sign = (this.dest[0] - this.from[0]) * f[0] + (this.dest[2] - this.from[2]) * f[2] < 0 ? -1 : 1;
    } else {
      const d = this.step.by !== undefined ? lenOf(this.engine, this.script, this.step.by, { k: 'ent', id: e.id }) : 0;
      const f = frameToWorld(e, [0, 0, 1]);
      const l = Math.hypot(f[0], f[2]) || 1;
      this.dest = [this.from[0] + (f[0] / l) * d, 0, this.from[2] + (f[2] / l) * d];
      this.sign = d < 0 ? -1 : 1;
    }
    this.dist = Math.hypot(this.dest[0] - this.from[0], this.dest[2] - this.from[2]);
    const speed = this.step.speed ? SPEED_M[this.step.speed] : 1.4;
    this.dur = speed === Infinity ? 0 : this.dist / speed;
    if (this.dur <= 1e-6) {
      this.place(1);
      return false;
    }
    if (Math.abs(this.from[1] - w.ground(this.from[0], this.from[2])) < 0.05) this.steer = new Steer(w, e, moverBody(e), 'stop');
    return true;
  }
  private place(k: number): void {
    const e = this.e;
    const w = this.engine.world;
    const x = this.from[0] + (this.dest[0] - this.from[0]) * k;
    const z = this.from[2] + (this.dest[2] - this.from[2]) * k;
    const onGround = Math.abs(this.from[1] - w.ground(this.from[0], this.from[2])) < 0.05;
    e.pos = [x, onGround ? w.ground(x, z) : this.from[1], z];
    const rolled = this.dist * k;
    // a roll turns wheels and nothing else: it is not a walk
    travel(this.engine, e, this.sign * (rolled - this.done), 0, 'slide');
    this.done = rolled;
  }
  update(dt: number): boolean {
    const w = this.engine.world;
    if (!w.has(this.e.id)) return true;
    this.t += dt;
    const k = Math.min(1, this.t / this.dur);
    if (this.steer) {
      // as far toward where the roll has got to as it can go: it stops at what it runs into
      const e = this.e;
      const kk = easeInOut(k);
      const x = this.from[0] + (this.dest[0] - this.from[0]) * kk;
      const z = this.from[2] + (this.dest[2] - this.from[2]) * kk;
      const [mx, mz] = this.steer.advance(x, z, Math.hypot(x - e.pos[0], z - e.pos[2]), dt);
      e.pos[1] = w.ground(e.pos[0], e.pos[2]);
      travel(this.engine, e, this.sign * Math.hypot(mx, mz), 0, 'slide');
      if (k < 1 && !this.steer.blocked) return false;
      this.engine.emit({ type: 'arrive', id: e.id });
      return true;
    }
    this.place(easeInOut(k));
    if (k < 1) return false;
    this.engine.emit({ type: 'arrive', id: this.e.id });
    return true;
  }
}

/** `emit` (§3.8): registers a timed emitter for the kernel (1d) for `dur` seconds. */
class EmitTask extends BaseTask {
  private rec: EmitRecord | null = null;
  private t = 0;
  private readonly dur: number;
  constructor(
    private readonly step: StepOf<'emit'>,
    id: string,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(step.delay ?? 0);
    this.entity = id;
    this.dur = step.dur ?? 1;
  }
  start(): boolean {
    const e = this.engine.world.get(this.entity!);
    if (!e) return false;
    let at: string | undefined;
    if (this.step.at) {
      const t = pointRef(this.engine, this.script, this.step.at, `emit ${e.id}`);
      if (!t) return false;
      if (t.k === 'anchor') at = t.a.name;
    }
    this.rec = { id: e.id, event: this.step.event, ...(at ? { at } : {}), ...(this.step.temp !== undefined ? { temp: this.step.temp } : {}), ...(this.step.power !== undefined ? { power: this.step.power } : {}), until: this.engine.time + this.dur, cause: this.engine.cause() };
    this.engine.emitters.push(this.rec);
    return true;
  }
  update(dt: number): boolean {
    this.t += dt;
    if (this.t < this.dur && this.engine.world.has(this.entity!)) return false;
    this.cancel();
    return true;
  }
  cancel(): void {
    const i = this.rec ? this.engine.emitters.indexOf(this.rec) : -1;
    if (i >= 0) this.engine.emitters.splice(i, 1);
    this.rec = null;
  }
}

/**
 * `pick` (§3.5): names one anchor of a set when its step starts, and finishes in the same tick. `nearest` and
 * `farthest` measure from `to`; `free` takes the first free one; `primary` keeps the grips on a role hint's mover
 * or host part, else ranks grips by what they open (door > lid > hatch > drawer > gate > flap > curtain > zip),
 * then nearest. Ties within 1 mm go to canonical order (lowest x, then z, then y), never to names.
 */
class PickTask extends BaseTask {
  constructor(
    private readonly step: StepOf<'pick'>,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(0);
  }
  start(): boolean {
    const engine = this.engine;
    const res = resolveRef(engine, this.script, this.step.from, 'set');
    const what = `pick ${this.step.as}`;
    if (!res.ok) {
      engine.warn(res.code, `${what}: ${res.msg}`);
      return false;
    }
    let list = res.targets.filter((t): t is Extract<Target, { k: 'anchor' }> => t.k === 'anchor');
    if (!list.length) {
      engine.warn('ANCHOR_MISSING', `${what}: nothing matches ${this.step.from}`);
      return false;
    }
    const w = engine.world;
    const fromPt = (t: Target) => pointOf(engine, t)?.at ?? [0, 0, 0];
    let origin: Vec3 | null = null;
    if (this.step.to) {
      const t = pointRef(engine, this.script, this.step.to, what);
      origin = t ? (pointOf(engine, t)?.at ?? null) : null;
    } else {
      const self = selfOf(this.script);
      const s = w.get(self);
      origin = s ? w.worldPos(s) : null;
    }
    const distOf = (t: Target) => {
      const p = fromPt(t);
      return origin ? Math.hypot(p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]) : 0;
    };
    /** canonical order: the anchor's point in its owner's frame (figure space at rest, or structure-local) */
    const canon = (t: Extract<Target, { k: 'anchor' }>): Vec3 => {
      const e = w.get(t.id);
      if (!e || e.structure) return [...t.a.u];
      const fig = figureOfEntity(e);
      return fig ? anchorRest(fig, t.a) : [...t.a.u];
    };
    const tieThen = (d: (t: Extract<Target, { k: 'anchor' }>) => number) => (a: Extract<Target, { k: 'anchor' }>, b: Extract<Target, { k: 'anchor' }>) => {
      const x = d(a) - d(b);
      return Math.abs(x) > 1e-3 ? x : canonicalCompare(canon(a), canon(b));
    };
    let pick: Extract<Target, { k: 'anchor' }> | undefined;
    switch (this.step.by) {
      case 'nearest':
        pick = [...list].sort(tieThen(distOf))[0];
        break;
      case 'farthest':
        pick = [...list].sort(tieThen((t) => -distOf(t)))[0];
        break;
      case 'free':
        pick = list.find((t) => freeFor(engine, null, t.id, t.a));
        break;
      case 'primary': {
        const hint = res.hint;
        if (hint) {
          const kept = list.filter((t) => this.underHint(t, hint));
          if (kept.length) list = kept;
          else engine.warn('ANCHOR_MISSING', `${what}: the hint "${hint}" names no grip; ranking them all`);
        }
        const rank = (t: Extract<Target, { k: 'anchor' }>) => {
          const k = this.openerKind(t);
          const i = k ? PRIMARY_KINDS.indexOf(k) : -1;
          return i < 0 ? PRIMARY_KINDS.length : i;
        };
        pick = [...list].sort((a, b) => rank(a) - rank(b) || tieThen(distOf)(a, b))[0];
        break;
      }
    }
    if (!pick) {
      engine.warn('NO_SLOT', `${what}: none of ${this.step.from} is free`);
      return false;
    }
    this.script.vars.set(this.step.as, { k: 'anchor', ent: pick.id, name: pick.a.name });
    return false;
  }
  update(): boolean {
    return true;
  }
  /** The kind of what a grip opens: its mover's part kind (a structure's door or window). */
  private openerKind(t: Extract<Target, { k: 'anchor' }>): string | undefined {
    const e = this.engine.world.get(t.id);
    if (!e) return undefined;
    if (e.structure) return /^door/.test(t.a.on) ? 'door' : /^window/.test(t.a.on) ? 'hatch' : /^gate/.test(t.a.on) ? 'gate' : undefined;
    const fig = figureOfEntity(e);
    if (!fig) return undefined;
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    const kinds = partKinds(fig);
    for (let p = byName.get(t.a.on); p; p = p.parent ? byName.get(p.parent) : undefined) {
      const k = kinds.get(p.name)?.kind;
      if (k && PRIMARY_KINDS.includes(k)) return k;
      if (p.mover) return k;
    }
    return undefined;
  }
  /** Whether a grip is on the mover or host part a hint names (a canonical name, or a part name). */
  private underHint(t: Extract<Target, { k: 'anchor' }>, hint: string): boolean {
    if (t.a.name === hint) return true;
    const e = this.engine.world.get(t.id);
    if (!e) return false;
    if (e.structure) return t.a.on === hint;
    const fig = figureOfEntity(e);
    if (!fig) return false;
    const named = anchorsOf(fig).list.find((a) => a.name === hint);
    const part = named ? named.on : hint;
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    for (let p = byName.get(t.a.on); p; p = p.parent ? byName.get(p.parent) : undefined) if (p.name === part) return true;
    return false;
  }
}

/** One mover an `operate` works: a part with a mover, or a derived mechanism (a button's slider) by its anchor. */
interface Work {
  part: string;
  kind: 'swing' | 'slide' | 'spin' | 'light';
  ax: 'x' | 'y' | 'z';
  amount: number;
  on: boolean;
}

/** The mover a part-field target belongs to (§3.2): a hinge, slider, spinner or light its own; a grip its hinge's
 *  or slider's; a part the first mover up its tree. */
function workOf(fig: Figure, t: Target): Work | null {
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const startAt = t.k === 'anchor' ? t.a.on : t.k === 'part' ? t.parts[0] : '';
  for (let p = byName.get(startAt); p; p = p.parent ? byName.get(p.parent) : undefined) {
    if (!p.mover) continue;
    const m = p.mover;
    const ax = m.axis ?? (m.kind === 'slide' || m.kind === 'spin' ? 'z' : 'x');
    const amount = m.amount ?? (m.kind === 'swing' ? 100 : m.kind === 'spin' ? 720 : m.kind === 'slide' ? 0.3 : 0);
    return { part: p.name, kind: m.kind, ax, amount, on: !!m.on };
  }
  // a mechanism derived on a part with no mover: its anchor's own range or travel (a grip: its hinge's, up its tree)
  const list = anchorsOf(fig).list;
  const ups = new Set<string>();
  for (let p = byName.get(startAt); p; p = p.parent ? byName.get(p.parent) : undefined) ups.add(p.name);
  const own = t.k === 'anchor' && (t.a.type === 'hinge' || t.a.type === 'slider' || t.a.type === 'spinner') ? t.a : undefined;
  const a = own ?? list.find((x) => (x.type === 'hinge' || x.type === 'slider') && ups.has(x.on));
  if (!a?.ax || !a.on) return null;
  if (a.type === 'hinge' && a.m?.range !== undefined) return { part: a.on, kind: 'swing', ax: a.ax, amount: a.m.range, on: false };
  if (a.type === 'slider' && a.m?.travel !== undefined) return { part: a.on, kind: 'slide', ax: a.ax, amount: a.m.travel, on: false };
  if (a.type === 'spinner') return { part: a.on, kind: 'spin', ax: a.ax, amount: 720, on: false };
  return null;
}

/**
 * `operate` (§3.5): works movers to a state word or a fraction (0..1) of their range or travel, over `dur` (default
 * 0.5 s), in this script (its pose channels are claimed on the resolved parts). A structure's joints are worked by
 * name (§1.9). `screens: true` lights the screens under a moved lid.
 */
class Operate2Task extends BaseTask {
  private works: Work[] = [];
  private joints: string[] = [];
  private poses: Array<{ part: string; from: PartPose; to: PartPose }> = [];
  private t = 0;
  private dur = 0.5;
  constructor(
    private readonly step: StepOf<'operate'>,
    id: string,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(step.delay ?? 0);
    this.entity = id;
  }
  claims = [] as Array<{ entity: string; channel: Channel }>;
  resolve(): boolean {
    const e = this.engine.world.get(this.entity!);
    if (!e) return false;
    const fig = e.structure ? null : figureOfEntity(e);
    for (const ref of Array.isArray(this.step.part) ? this.step.part : [this.step.part]) {
      // a building's joint by name: its door, flag, windows (§1.9)
      const joints = structurePart(this.engine, this.script, e, ref, 'operate');
      if (joints?.length) {
        for (const j of joints) if (!this.joints.includes(j)) this.joints.push(j);
        continue;
      }
      if (joints) {
        this.engine.warn('ANCHOR_MISSING', `operate ${e.id}: ${ref} names no joint or anchor of it`);
        continue;
      }
      const t = pointRefIn(this.engine, this.script, ref, 'part', `operate ${e.id}`);
      if (!t || t.k === 'player') continue;
      if (t.id !== e.id) {
        this.engine.warn('STEP_SKIPPED', `operate ${e.id}: ${ref} is on ${t.id}`);
        continue;
      }
      if (e.structure) {
        if (t.k === 'anchor') this.joints.push(t.a.on || t.a.name);
        continue;
      }
      const w = fig ? workOf(fig, t) : null;
      if (!w) {
        this.engine.warn('ANCHOR_MISSING', `operate ${e.id}: ${ref} moves nothing`);
        continue;
      }
      if (!this.works.some((x) => x.part === w.part)) this.works.push(w);
    }
    if (!this.works.length && !this.joints.length) return false;
    const posed = this.works.filter((w) => w.kind !== 'light').map((w) => w.part);
    this.channel = posed.length ? `pose:${posed[0]}` : undefined;
    this.claims = posed.slice(1).map((p) => ({ entity: this.entity!, channel: `pose:${p}` as Channel }));
    return true;
  }
  start(): boolean {
    const engine = this.engine;
    const e = engine.world.get(this.entity!);
    if (!e) return false;
    const to = this.step.to ?? 'toggle';
    for (const j of this.joints) engine.operate(e.id, j, to);
    const fig = figureOfEntity(e);
    const stateOf = (w: Work) => (typeof e.state[`op_${w.part}`] === 'boolean' ? (e.state[`op_${w.part}`] as boolean) : w.on);
    const current = this.works.every(stateOf);
    const goesDown = this.works.every((w) => w.amount < 0);
    let f: number;
    if (typeof to === 'number') f = to;
    else {
      const t = to.toLowerCase();
      const v = OP_ON.includes(t) ? true : OP_OFF.includes(t) ? false : OP_UP.includes(t) ? !goesDown : OP_DOWN.includes(t) ? goesDown : !current;
      f = v ? 1 : 0;
    }
    // a part's state, its mover's default (`on`) until something sets it: working it to what it already is writes nothing
    const onAtRest = (part: string) => !!fig?.parts.find((p) => p.name === part)?.mover?.on;
    const setState = (part: string, v: boolean) => {
      const was = e.state[`op_${part}`];
      if ((typeof was === 'boolean' ? was : onAtRest(part)) === v) return;
      e.state[`op_${part}`] = v;
      engine.emit({ type: 'stateChange', id: e.id, key: `op_${part}`, value: v });
    };
    for (const w of this.works) {
      const start = w.kind === 'swing' ? { r: axisVec(w.ax, w.amount) } : w.kind === 'slide' ? { t: axisVec(w.ax, w.amount) } : w.kind === 'spin' ? { w: axisVec(w.ax, w.amount) } : null;
      // a part that starts on (open, spinning) is posed so first, so working it moves it from there
      if (w.on && typeof e.state[`op_${w.part}`] !== 'boolean' && !e.pose?.[w.part] && start) e.pose = { ...(e.pose ?? {}), [w.part]: start };
      setState(w.part, f >= 0.5);
      if (this.step.screens && fig) {
        const kinds = partKinds(fig);
        for (const p of subtree(fig, w.part)) if (p.name !== w.part && kinds.get(p.name)?.kind === 'screen' && p.mover?.kind === 'light') setState(p.name, f >= 0.5);
      }
      if (w.kind === 'light') continue;
      const from = structuredClone(e.pose?.[w.part] ?? {});
      const dest: PartPose = { ...from };
      if (w.kind === 'swing') dest.r = axisVec(w.ax, w.amount * f);
      else if (w.kind === 'slide') dest.t = axisVec(w.ax, w.amount * f);
      else dest.w = f > 0 ? axisVec(w.ax, w.amount) : undefined;
      this.poses.push({ part: w.part, from, to: dest });
      if (w.kind === 'swing') wrapAtEnd(this.script.root, engine, e.id, `pose:${w.part}`, w.part);
      engine.emit({ type: 'pose', id: e.id, part: w.part });
    }
    this.dur = this.step.dur ?? 0.5;
    return true;
  }
  update(dt: number): boolean {
    const e = this.engine.world.get(this.entity!);
    if (!e) return true;
    this.t += dt;
    const k = this.dur <= 0 ? 1 : Math.min(1, this.t / this.dur);
    const s = easeInOut(k);
    for (const p of this.poses) writePartPose(e, p.part, { r: lerpV(p.from.r, p.to.r, s), t: lerpV(p.from.t, p.to.t, s), s: p.from.s, w: p.to.w });
    return k >= 1;
  }
}

/** A point- or part-field reference's one target (warned when it has none or several). */
function pointRefIn(engine: Engine, script: Script, ref: string, field: 'point' | 'part', what: string): Target | null {
  const res = resolveRef(engine, script, ref, field);
  if (!res.ok) {
    engine.warn(res.code, `${what}: ${res.msg}`);
    return null;
  }
  if (res.targets.length !== 1) {
    engine.warn(res.targets.length ? 'ANCHOR_AMBIGUOUS' : 'ANCHOR_MISSING', `${what}: ${ref} matches ${res.targets.length}`);
    return null;
  }
  return res.targets[0];
}

/**
 * v2 `pose` (§3.5): a part, or a kind's group (a hat's parts, posed as one rigid body about their combined box),
 * turns (`rot`, degrees from rest), shifts (`move`: lengths in the entity's frame, or `{to, off}`: its box centre
 * onto a point), rolls (`roll`: a ball turned by distance ÷ r about the horizontal axis across its motion), sizes
 * and spins, over `dur`.
 */
class Pose2Task extends BaseTask {
  private parts: string[] = [];
  private poses: Array<{ part: string; from: PartPose; to: PartPose }> = [];
  private t = 0;
  private dur = 0.4;
  private times = 0;
  constructor(
    private readonly step: StepOf<'pose'>,
    id: string,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(step.delay ?? 0);
    this.entity = id;
  }
  claims = [] as Array<{ entity: string; channel: Channel }>;
  resolve(): boolean {
    const e = this.engine.world.get(this.entity!);
    if (!e) return false;
    const t = pointRefIn(this.engine, this.script, this.step.part, 'part', `pose ${e.id}`);
    this.parts = t && t.k !== 'player' && t.id === e.id && !e.structure ? partsOfTarget(t) : [];
    if (!this.parts.length) {
      if (t) this.engine.warn('ANCHOR_MISSING', `pose ${e.id}: ${this.step.part} is no part of it`);
      return false;
    }
    this.channel = `pose:${this.parts[0]}`;
    this.claims = this.parts.slice(1).map((p) => ({ entity: e.id, channel: `pose:${p}` as Channel }));
    return true;
  }
  start(): boolean {
    const engine = this.engine;
    const e = engine.world.get(this.entity!);
    const fig = e ? figureOfEntity(e) : null;
    if (!e || !fig) return false;
    const st = this.step;
    const self: Target = { k: 'part', id: e.id, parts: this.parts };
    const frames = framesOf(e, fig);
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    const parentR = (part: string): number[] => {
      const par = byName.get(part)?.parent;
      return par ? (frames.get(par)?.R ?? I3) : I3;
    };
    const toFig = (v: Vec3): Vec3 => {
      // world axes (metres) into figure space
      const a = restFacing(e, fig) * DEG;
      const r = rotateY(v, -a);
      return [r[0] / e.scale, r[1] / e.scale, r[2] / e.scale];
    };
    // the shift, in figure space (from where the parts rest, or from where they are for `to`)
    let shift: Vec3 | null = null;
    let fromNow = false;
    if (Array.isArray(st.move)) shift = st.move.map((l) => lenOf(engine, this.script, l, self) / e.scale) as Vec3;
    else if (st.move) {
      const tt = pointRefIn(engine, this.script, st.move.to, 'point', `pose ${e.id}`);
      const p = tt ? pointOf(engine, tt) : null;
      if (!p) return false;
      const off = st.move.off ? frameToWorld(e, st.move.off.map((l) => lenOf(engine, this.script, l, self)) as Vec3) : [0, 0, 0];
      const at = engine.world.worldPos(e);
      const c = toWorldAxes(e, fig, partsCentre(e, fig, this.parts));
      shift = toFig([p.at[0] + off[0] - at[0] - c[0], p.at[1] + off[1] - at[1] - c[1], p.at[2] + off[2] - at[2] - c[2]]);
      fromNow = true;
    }
    // a group turns about its combined centre: each joint moves round it (rest rotations are taken as their own)
    const g = restGeometry(fig);
    let centre: Vec3 | null = null;
    if (st.rot && this.parts.length > 1) {
      let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const p of this.parts) {
        const b = g.world.get(p);
        if (!b) continue;
        lo = [Math.min(lo[0], b.min[0]), Math.min(lo[1], b.min[1]), Math.min(lo[2], b.min[2])];
        hi = [Math.max(hi[0], b.max[0]), Math.max(hi[1], b.max[1]), Math.max(hi[2], b.max[2])];
      }
      centre = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    }
    const r = extentsOf(engine, self)?.r ?? 0;
    for (const part of this.parts) {
      const from = structuredClone(e.pose?.[part] ?? {});
      const to: PartPose = { ...from };
      const R = parentR(part);
      const Rt = transpose(R);
      let t: Vec3 | undefined = from.t;
      if (shift) {
        const local = apply(Rt, shift);
        const base = fromNow ? (from.t ?? [0, 0, 0]) : [0, 0, 0];
        t = [base[0] + local[0], base[1] + local[1], base[2] + local[2]];
      } else if (st.move) t = undefined;
      if (st.rot) {
        to.r = [...st.rot];
        if (centre) {
          const par = byName.get(part)?.parent;
          const pf = par ? frames.get(par) : undefined;
          const T = pf?.T ?? [0, 0, 0];
          const Gp = apply(Rt, [centre[0] - T[0], centre[1] - T[1], centre[2] - T[2]]);
          const J = byName.get(part)!.at;
          const d: Vec3 = [J[0] - Gp[0], J[1] - Gp[1], J[2] - Gp[2]];
          const q = apply(euler(st.rot), d);
          const extra: Vec3 = [Gp[0] + q[0] - J[0], Gp[1] + q[1] - J[1], Gp[2] + q[2] - J[2]];
          t = [(t?.[0] ?? 0) + extra[0], (t?.[1] ?? 0) + extra[1], (t?.[2] ?? 0) + extra[2]];
        }
      }
      if (st.roll && shift && r > 0) {
        // rolls without slipping: distance ÷ r, about the horizontal axis across the motion (in figure space)
        const k = e.scale / r / DEG;
        const base = from.r ?? [0, 0, 0];
        to.r = [(st.rot?.[0] ?? base[0]) + shift[2] * k, st.rot?.[1] ?? base[1], (st.rot?.[2] ?? base[2]) - shift[0] * k];
      }
      if (t !== undefined || st.move) to.t = t;
      if (st.scale !== undefined) to.s = st.scale;
      if (st.spin) to.w = [...st.spin];
      if (from.r && to.r) {
        const back = to.r;
        from.r = from.r.map((a, i) => (Math.abs(back[i]) < 1e-6 && isWholeTurn(a) ? 0 : a)) as Vec3;
      }
      this.poses.push({ part, from, to });
      wrapAtEnd(this.script.root, engine, e.id, `pose:${part}`, part);
      engine.emit({ type: 'pose', id: e.id, part });
    }
    this.times = st.times ?? 0;
    this.dur = (st.dur ?? 0.4) * (this.times || 1);
    return true;
  }
  update(dt: number): boolean {
    const e = this.engine.world.get(this.entity!);
    if (!e) return true;
    this.t += dt;
    const k = this.dur <= 0 ? 1 : Math.min(1, this.t / this.dur);
    const s = this.times ? 0.5 - 0.5 * Math.cos(2 * Math.PI * k * this.times) : easeInOut(k);
    for (const p of this.poses) writePartPose(e, p.part, { r: lerpV(p.from.r, p.to.r, s), t: lerpV(p.from.t, p.to.t, s), s: (p.from.s ?? 1) + ((p.to.s ?? 1) - (p.from.s ?? 1)) * s, w: p.to.w });
    return k >= 1;
  }
}

/** v2 `attach` (§3.5): to the target's derived top, or the first free place of `where` that the thing fits (only
 *  openings test the fit; a name a `use` bound was tested there). NO_SLOT skips it. */
function attach2Task(step: StepOf<'attach'>, id: string, script: Script, engine: Engine): Task {
  return new Tween(
    id,
    undefined,
    0,
    () => undefined,
    () => {
      const w = engine.world;
      const child = w.get(id);
      const to = idsOf(engine, script, step.to, 'attach to', true)[0];
      if (!child || !to) {
        if (child) engine.warn('STEP_SKIPPED', `attach ${id}: its target ${step.to} is not there`);
        return false;
      }
      let at: Anchor = '@top';
      if (step.where) {
        const res = resolveRef(engine, script, step.where, 'place');
        if (!res.ok) {
          engine.warn(res.code, `attach ${id}: ${res.msg}`);
          return false;
        }
        const bound = script.lookup(step.where)?.k === 'anchor';
        const isPlace = (t: Target): t is Extract<Target, { k: 'anchor' }> => t.k === 'anchor';
        let place = res.targets.find((t): t is Extract<Target, { k: 'anchor' }> => {
          if (!isPlace(t)) return false;
          const host = w.get(t.id);
          return !!host && freeFor(engine, id, t.id, t.a) && (bound || fitsAt(engine, child, host, t.a));
        });
        // with `unit`, a whole that does not fit puts one unit taken off it there instead (§2.7): a slice off the
        // cheese wedge goes into the toaster, and the wedge stays where it was
        let what = id;
        if (!place && step.unit) {
          place = res.targets.find((t): t is Extract<Target, { k: 'anchor' }> => {
            if (!isPlace(t)) return false;
            const host = w.get(t.id);
            return !!host && freeFor(engine, id, t.id, t.a) && unitFitsAt(engine, child, host, t.a);
          });
          const unit = place ? engine.props(child)?.unit : undefined;
          const piece = unit ? engine.detachPiece(id, unit) : null;
          if (place && !piece) place = undefined;
          if (piece) what = piece;
        }
        if (!place) {
          // an outcome, not an error (§1.6): no STEP_SKIPPED on top of it
          engine.warn('NO_SLOT', `attach ${id}: no free ${step.where} that it fits`);
          return false;
        }
        const target = place.id;
        if (!w.attach(what, target, `@${place.a.name}`)) return false;
        // dropped into an open container where the player looks: at that spot of its bottom, kept inside its walls
        const aim = place.a.type === 'base' ? aimOf(script) : undefined;
        const host = aim ? w.get(target) : undefined;
        const item = aim ? w.get(what) : undefined;
        if (aim && host && item) {
          const hp = w.worldPos(item);
          const room = Math.max(0, footprintRadius(host) * 0.7 - footprintRadius(item));
          const dx = aim[0] - hp[0], dz = aim[2] - hp[2];
          const d = Math.hypot(dx, dz);
          const k = d > room ? room / (d || 1) : 1;
          item.pos = [dx * k, 0, dz * k];
        }
        engine.emit({ type: 'attach', id: what, to: target });
        return true;
      }
      if (!w.attach(id, to, at)) return false;
      engine.emit({ type: 'attach', id, to });
      return true;
    },
    undefined,
    step.delay ?? 0,
  );
}

/** The point the player looked at as they started the command a script is part of (aim.ts), if a button gave one. */
function aimOf(script: Script): Vec3 | undefined {
  for (let s: Script | null = script; s; s = s.parent) if (s.aim) return s.aim;
  return undefined;
}

/** The aim, when it is on (or right by) the thing: where on it a stream poured on it lands. */
function aimOn(engine: Engine, script: Script, id: string): Vec3 | undefined {
  const aim = aimOf(script);
  const e = aim ? engine.world.get(id) : undefined;
  if (!aim || !e) return undefined;
  const q = engine.world.worldPos(e);
  return Math.hypot(aim[0] - q[0], aim[2] - q[2]) <= footprintRadius(e) + 0.3 ? aim : undefined;
}

/** v2 `spawn`: the first of its words that resolves, at a relation place or an anchor point; binds its ref. */
class Spawn2Task extends BaseTask {
  private inner: SpawnTask | null = null;
  constructor(
    private readonly step: StepOf<'spawn'>,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(step.delay ?? 0);
  }
  start(): boolean {
    const engine = this.engine;
    const st = this.step;
    // a typed command's words were resolved by the server, against the vocabulary's drawings (§3.10)
    let res: WordResolution | null = engine.resolvedFor(st)?.words?.[st.word] ?? null;
    if (!res) for (const word of [st.word, ...(st.alt ?? [])]) if ((res = engine.resolveWord(word))) break;
    if (!res) {
      engine.warn('STEP_SKIPPED', `spawn ${st.ref}: no thing is called "${st.word}"`);
      return false;
    }
    let at: MoveAction['to'] = { rel: 'near', of: selfOf(this.script), height: 'ground' };
    let point: Vec3 | null = null;
    if ('rel' in st.at) {
      const p = v1Place(engine, this.script, st.at);
      if (!p) return false;
      at = p;
    } else {
      const t = placeTarget(engine, this.script, st.at, `spawn ${st.ref}`);
      point = t ? placeAt(engine, this.script, t, st.at) : null;
      if (!point) return false;
    }
    if (!engine.world.has(at.of) && at.of !== 'player') at = { ...at, of: 'player' };
    const face = st.face ? idsOf(engine, this.script, st.face, 'spawn face', true, true)[0] : undefined;
    const id = madeId(engine, this.script, st.ref, `${selfOf(this.script)}_${st.ref}`);
    const action: ResolvedSpawn = { op: 'spawn', ref: st.ref, word: res.word, at, id, res, ...(st.scale !== undefined ? { scale: st.scale } : {}), ...(face ? { face } : {}) };
    this.inner = new SpawnTask(action, engine);
    if (!this.inner.start()) return false;
    const e = engine.world.get(this.inner.entity!);
    if (!e) return false;
    if (point) {
      engine.world.detach(e.id);
      e.pos = [...point];
    }
    // what the player's own act puts on the ground in front of them (a puddle poured out) is where they look
    const aim = aimOf(this.script);
    if (aim && !point && 'rel' in st.at && st.at.rel === 'front' && (st.at.height ?? 'ground') === 'ground' && (at.of === 'player' || at.of === PLAYER_BODY) && !e.parent) {
      const to = clampReach(engine.world.player, aim, REACH_M);
      e.pos = [to[0], engine.world.ground(to[0], to[2]), to[2]];
    }
    bindRef(this.script, st.ref, e.id);
    this.entity = e.id;
    return true;
  }
  update(dt: number): boolean {
    return this.inner ? this.inner.update(dt) : true;
  }
  cancel(): void {
    this.inner?.cancel();
  }
}

/** A streamed `build` (§3.10): the structure the server made, at a relation place or near an anchor's thing; binds
 *  its ref. */
class Build2Task extends BaseTask {
  private inner: BuildTask | null = null;
  constructor(
    private readonly step: StepOf<'build'>,
    private readonly built: { structure: Structure; label: string },
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(step.delay ?? 0);
  }
  start(): boolean {
    const engine = this.engine;
    const st = this.step;
    let at: MoveAction['to'] | null;
    if ('rel' in st.at) at = v1Place(engine, this.script, st.at);
    else {
      // structures stand on the ground: near the thing whose anchor it names
      const t = placeTarget(engine, this.script, st.at, `build ${st.ref}`);
      at = t ? { rel: 'near', of: t.k === 'player' ? 'player' : t.id, height: 'ground' } : null;
    }
    if (!at) return false;
    const id = madeId(engine, this.script, st.ref, st.ref);
    this.inner = new BuildTask({ op: 'build', ref: st.ref, id, word: st.word, label: this.built.label, at, structure: this.built.structure }, engine);
    if (!this.inner.start()) return false;
    this.entity = this.inner.entity;
    this.channel = 'scale';
    if (this.entity) bindRef(this.script, st.ref, this.entity);
    return true;
  }
  update(dt: number): boolean {
    return this.inner ? this.inner.update(dt) : true;
  }
  cancel(): void {
    this.inner?.cancel();
  }
}

/** `wait … until` (§3.5): ends when the condition holds, else after `dur`. */
class WaitUntilTask extends BaseTask {
  private t = 0;
  constructor(
    private readonly step: StepOf<'wait'>,
    private readonly script: Script,
    private readonly engine: Engine,
  ) {
    super(0);
  }
  start(): boolean {
    return true;
  }
  update(dt: number): boolean {
    this.t += dt;
    return evalCond(this.engine, this.script, this.step.until!) || this.t >= this.step.dur;
  }
}

/** An effect at an anchor place's point. */
function effectAtTask(step: StepOf<'effect'>, script: Script, engine: Engine): Task {
  const dur = step.loop ? 0 : (step.dur ?? 2);
  const key = `${step.name}:at:${engine.nextKey()}`;
  return new Tween(
    undefined,
    undefined,
    dur,
    () => undefined,
    () => {
      const p = step.at && 'anchor' in step.at ? step.at : null;
      const t = p ? placeTarget(engine, script, p, `effect ${step.name}`) : null;
      const pos = t && p ? placeAt(engine, script, t, p) : null;
      if (!pos) return false;
      engine.emit({ type: 'effect', key, name: step.name, pos, dur: step.loop ? undefined : dur, loop: step.loop });
      return true;
    },
    () => {
      if (!step.loop) engine.emit({ type: 'effectStop', key });
    },
    step.delay ?? 0,
  );
}

/** The reach a v2 `reach` step asks for, resolved as its step starts (§3.7), for `startReach`. */
function reachArgs(step: StepOf<'reach'>, actor: string, script: Script, engine: Engine): ReachArgs | null {
  const targets: Target[] = [];
  for (const ref of [...(step.to ? [step.to] : []), ...(step.alt ?? [])]) {
    const res = resolveRef(engine, script, ref, 'point');
    if (res.ok && res.targets.length === 1) targets.push(res.targets[0]);
    else if (!step.alt?.length && !res.ok) engine.warn(res.code, `reach ${actor}: ${res.msg}`);
  }
  if ((step.to || step.alt?.length) && !targets.length) {
    if (step.alt?.length) engine.warn('ANCHOR_MISSING', `reach ${actor}: none of ${[step.to, ...step.alt].filter(Boolean).join(', ')} is there`);
    if (!step.back) return null;
  }
  const self: Target = { k: 'ent', id: actor };
  const bring = step.bring ? pointRef(engine, script, step.bring, `reach ${actor} bring`) : null;
  return {
    actor,
    limb: step.limb,
    targets,
    ...(step.off ? { off: step.off.map((l) => lenOf(engine, script, l, self)) as Vec3 } : {}),
    ...(bring ? { bring } : {}),
    lean: !!step.lean,
    follow: !!step.follow,
    meet: !!step.meet,
    back: !!step.back,
    hold: step.hold ?? 0,
    times: step.times ?? 1,
    ...(step.dur !== undefined ? { dur: step.dur } : {}),
    delay: step.delay ?? 0,
  };
}

/**
 * The tasks of one v2 step (the scheduler's factory for scripts of language 2). Every action of a `par` runs
 * together; a step whose `Id` field names several things runs once for each, together.
 */
/** Ops that show what a verb did to a thing: skipped on a thing the verb failed to act on. */
const CONSEQUENCES: ReadonlySet<Step2['op']> = new Set<Step2['op']>(['detach', 'reattach', 'set', 'remove', 'attach', 'anim', 'say', 'pose', 'drop', 'effect']);

export function makeTasks2(step: Step2, script: Script, engine: Engine): Task[] {
  const root = script.root;
  if (++root.stepsRun > MAX_BOUND_STEPS) {
    if (root.stepsRun === MAX_BOUND_STEPS + 1) engine.warn('BUDGET_STEPS', `${root.id} ran ${MAX_BOUND_STEPS} steps: it stops`);
    root.over ??= 'steps';
    return [];
  }
  // a command makes at most MAX_MADE things (engine/budget.ts): past that it stops
  if ((step.op === 'spawn' || step.op === 'build' || step.op === 'detach') && ++root.made > MAX_MADE) {
    if (!root.over) engine.warn('BUDGET_SPAWNS', `${root.id} made ${MAX_MADE} things: it stops`);
    root.over ??= 'spawns';
    return [];
  }
  // a step on a thing another command took from this one (or a script it runs inside) is skipped, as in v1 (§3.8)
  // a command's own step that acts on what a verb of it failed to act on (the arm that was not cut off, the man who
  // was not hit) is skipped: it depends on that verb (engine/plan.ts)
  const dependent = script.callDepth === 0 && CONSEQUENCES.has(step.op);
  // a dead thing does nothing by itself (death.ts): a command's step that would have it act is passed over, a
  // bystander saying so
  const each = (ref: string, op: string, fn: (id: string) => Task | Task[] | null): Task[] =>
    idsOf(engine, script, ref, op)
      .filter((id) => !script.isLost(id) && !(dependent && dependsOnFailure(script, id)))
      .filter((id) => !deadSkips(engine, step, id) || (root.streamed && script.callDepth === 0 && refuseDead(engine, script, id), false))
      .flatMap((id) => fn(id) ?? []);
  // a move inside a click's act, or by an offset of its own, keeps the way it faces (as v1's do)
  const actKeep = root.id.startsWith('act_');
  switch (step.op) {
    case 'par':
      // a line said beside a motion of the speaker's own needs no beat of its body (below)
      for (const s of step.do) if (s.op === 'say' && s.id && movesIn(step.do, s.id, s)) MOVING_SAYS.add(s);
      return step.do.flatMap((s) => makeTasks2(s, script, engine));
    case 'spawn':
      return [new Spawn2Task(step, script, engine)];
    case 'move':
      return each(step.id, 'move', (id) => {
        const keep = actKeep || !!step.by;
        if (step.to && 'rel' in step.to && step.style !== 'arc' && !step.dur) {
          const to = v1Place(engine, script, step.to);
          if (!to) return null;
          const face = step.face ? idsOf(engine, script, step.face, 'move face', true, true)[0] : undefined;
          const style = step.style === 'fly' || step.style === 'hop' || step.style === 'slide' || step.style === 'walk' ? step.style : undefined;
          return new MoveTask({ op: 'move', id, to, ...(step.speed ? { speed: step.speed } : {}), ...(style ? { style } : {}), ...(face ? { face } : {}), ...(step.delay ? { delay: step.delay } : {}) }, engine, keep || to.of === id);
        }
        return new Move2Task(step, id, script, engine, keep);
      });
    case 'set':
      return each(step.id, 'set', (id) => {
        const face = step.face ? idsOf(engine, script, step.face, 'set face', true, true)[0] : undefined;
        const resolved = engine.resolvedFor(step);
        let res: WordResolution | null = step.word ? (resolved?.words?.[step.word] ?? null) : null;
        if (step.word && !res) {
          for (const word of [step.word, ...(step.alt ?? [])]) if ((res = engine.resolveWord(word))) break;
          if (!res) engine.warn('STEP_SKIPPED', `set ${id}: no thing is called "${step.word}"`);
        }
        // a building's new parameters: the server built it again (§3.10)
        const structure = step.params ? resolved?.structures?.[id]?.structure : undefined;
        const a: ResolvedSet = {
          op: 'set',
          id,
          ...(res ? { word: res.word, res } : {}),
          ...(structure ? { structure } : {}),
          ...(step.scale !== undefined ? { scale: step.scale } : {}),
          ...(step.tilt !== undefined ? { tilt: step.tilt } : {}),
          ...(face ? { face } : {}),
          ...(step.state ? { state: step.state } : {}),
          ...(step.expression ? { expression: step.expression } : {}),
          ...(step.dur !== undefined ? { dur: step.dur } : {}),
          ...(step.delay ? { delay: step.delay } : {}),
        };
        return setTasks(a, engine);
      });
    case 'anim':
      return each(step.id, 'anim', (id) => animTask({ op: 'anim', id, name: step.name, ...(step.times ? { times: step.times } : {}), ...(step.delay ? { delay: step.delay } : {}) }, engine));
    case 'attach':
      return each(step.id, 'attach', (id) => attach2Task(step, id, script, engine));
    case 'drop':
      return each(step.id, 'drop', (id) => new FallTask(id, engine, step.delay ?? 0));
    case 'detach':
      return each(step.id, 'detach', (id) => {
        const e = engine.world.get(id);
        const piece = e ? structurePart(engine, script, e, step.part, 'detach') : null;
        const t = piece ? null : pointRefIn(engine, script, step.part, 'part', `detach ${id}`);
        const part = piece ? piece[0] : t ? partsOfTarget(t)[0] : undefined;
        if (!part) {
          if (t || piece) engine.warn('ANCHOR_MISSING', `detach ${id}: ${step.part} is no part of it`);
          return null;
        }
        const newId = step.ref ? madeId(engine, script, step.ref, `${id}_${part}`) : engine.uniqueId(`${id}_${part}`);
        if (step.ref) bindRef(script, step.ref, newId);
        return detachTasks({ op: 'detach', id, part, newId, ...(step.delay ? { delay: step.delay } : {}) }, engine);
      });
    case 'reattach':
      return each(step.id, 'reattach', (id) => {
        let part: string | undefined;
        if (step.part) {
          const e = engine.world.get(id);
          const piece = e ? structurePart(engine, script, e, step.part, 'reattach') : null;
          const t = piece ? null : pointRefIn(engine, script, step.part, 'part', `reattach ${id}`);
          part = piece ? piece[0] : t ? partsOfTarget(t)[0] : undefined;
          if (!part) return null;
        }
        return reattachTask({ op: 'reattach', id, ...(part ? { part } : {}), ...(step.delay ? { delay: step.delay } : {}) }, engine);
      });
    case 'operate':
      return each(step.id, 'operate', (id) => new Operate2Task(step, id, script, engine));
    case 'pose':
      return each(step.id, 'pose', (id) => new Pose2Task(step, id, script, engine));
    case 'remove':
      // `remove all` (streamed commands only): everything goes
      if (step.id === 'all') return removeTasks({ op: 'remove', id: 'all', ...(step.how ? { how: step.how } : {}), ...(step.delay ? { delay: step.delay } : {}) }, engine);
      return each(step.id, 'remove', (id) => removeTasks({ op: 'remove', id, ...(step.how ? { how: step.how } : {}), ...(step.delay ? { delay: step.delay } : {}) }, engine));
    case 'say': {
      const base = { op: 'say' as const, text: step.text, ...(step.dur !== undefined ? { dur: step.dur } : {}), ...(step.delay ? { delay: step.delay } : {}) };
      if (step.id === undefined) return [sayTask(base, engine)];
      // the player's own line (a talk turn, shared/talk.ts): the server makes a model's say by the player narration,
      // so only the client's own step names them here
      if (step.id === 'player') return [sayTask({ ...base, id: 'player' }, engine)];
      // the step a script is beginning: a top-level par is split by the scheduler, so its says are checked here
      const cur = script.steps[script.cursor - 1];
      const beside = cur?.op === 'par' && (cur.do as Step2[]).includes(step) ? (cur.do as Step2[]) : null;
      // no beat for a line too short to take it (it would hold the step up) or one said beside a motion of its own
      const beat = (step.dur ?? 2.5) >= 0.8 && !MOVING_SAYS.has(step) && !(beside && movesIn(beside, step.id, step));
      return each(step.id, 'say', (id) => {
        const say = sayTask({ ...base, id }, engine);
        const b = beat ? beatTask(engine, script, id, step.text, step.delay ?? 0) : null;
        return b ? [say, b] : say;
      });
    }
    case 'effect': {
      const base = { op: 'effect' as const, name: step.name, ...(step.dur !== undefined ? { dur: step.dur } : {}), ...(step.loop !== undefined ? { loop: step.loop } : {}), ...(step.delay ? { delay: step.delay } : {}) };
      if (step.id !== undefined) return each(step.id, 'effect', (id) => effectTask({ ...base, id }, engine, step.name === 'pour' ? aimOn(engine, script, id) : undefined));
      if (step.at && 'anchor' in step.at) return [effectAtTask(step, script, engine)];
      if (step.at) {
        const at = v1Place(engine, script, step.at);
        return at ? [effectTask({ ...base, at }, engine)] : [];
      }
      return [effectTask(base, engine)];
    }
    case 'wait':
      return [step.until ? new WaitUntilTask(step, script, engine) : new WaitTask(step.dur)];
    case 'if':
      return [new IfTask(engine, script, step)];
    case 'each':
      return [new EachTask(engine, script, step)];
    case 'use':
      return each(step.id, 'use', (id) => new UseTask(engine, script, step, id));
    case 'call':
      return [new CallTask(engine, script, step)];
    case 'pick':
      return [new PickTask(step, script, engine)];
    case 'reach':
      return each(step.id, 'reach', (id) => {
        const args = reachArgs(step, id, script, engine);
        return args ? startReach(engine, script, args) : null;
      });
    case 'roll':
      return each(step.id, 'roll', (id) => new RollTask(step, id, script, engine));
    case 'emit':
      return each(step.id, 'emit', (id) => new EmitTask(step, id, script, engine));
    case 'sky':
      return [
        new Tween(
          undefined,
          undefined,
          0,
          () => undefined,
          () => {
            engine.world.sky = step.time;
            engine.agenda.skyChanged(step.time);
            engine.emit({ type: 'sky', time: step.time });
            return true;
          },
          undefined,
          step.delay ?? 0,
        ),
      ];
    case 'goal': {
      // an actor's lasting goal (agenda.ts): given when the step runs, with the names the command bound so far
      const ent = (ref: string): string | undefined => {
        const b = script.lookup(ref);
        return b?.k === 'ent' ? b.ids[0] : engine.world.has(ref) ? ref : undefined;
      };
      return [
        new Tween(
          undefined,
          undefined,
          0,
          () => undefined,
          () => {
            const who = ent(step.id);
            if (!who) {
              engine.warn('STEP_SKIPPED', `goal for ${step.id}: there is no ${step.id}`);
              return true;
            }
            if (isDead(engine.world.get(who))) {
              refuseDead(engine, script, who);
              return true;
            }
            const after = step.after !== undefined ? ent(step.after) : undefined;
            const names: Record<string, string[]> = {};
            for (let s: Script | null = script; s; s = s.parent) {
              for (const [k, b] of s.vars) if (b.k === 'ent' && !(k in names) && !engine.world.has(k)) names[k] = [...b.ids];
            }
            engine.agenda.add({ ...step, ...(step.after !== undefined ? { after: after ?? step.after } : {}) }, who, root.id, names);
            return true;
          },
          undefined,
          0,
        ),
      ];
    }
    case 'build': {
      // a build's structure is generated by the server before it streams (§3.10); a bound program never builds
      const built = engine.resolvedFor(step)?.structures?.[step.ref];
      if (!script.root.streamed || !built) {
        engine.warn('STEP_SKIPPED', `build ${step.ref}: only a streamed command builds, with the structure the server made`);
        return [];
      }
      return [new Build2Task(step, built, script, engine)];
    }
  }
}
