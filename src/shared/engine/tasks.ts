import type { Entity, Vec3 } from '../types';
import type { AnimAction, EffectAction, MoveAction, OperateAction, PoseAction, ReattachAction, RemoveAction, ResolvedAction, ResolvedBuild, ResolvedDetach, ResolvedSet, ResolvedSpawn, SayAction } from '../schema';
import type { Anchor, PartPose } from '../types';
import { figureOfEntity, isSolidFigure, topPoint } from './transform';
import { AnchorError, anchorsStrict, parseAnchorRef, resolveAnchor, v1AnchorName, type AnchorType, type FigAnchor } from '../figure/anchors';
import { findPart, restFacing } from '../figure/pose';
import { GESTURE_SECONDS, isGesture } from '../gestures';
import { clipForGesture } from '../figure/anim';
import { endTravel, gaitSpeed, travel } from './gait';
import { DEG, clamp, dir2, easeIn, easeInOut, easeOut, easeOutBack, lerp } from './math';
import { bodyHeight, footprintRadius, renderHeight, massClassFor } from './sizing';
import { DIST_M, resolveOverlap, resolvePlace, stopAtEdge, supportAt, walkSurfaceAt } from './place';
import { faceViewer, flipFor, lerpAngle, visibleYaw, yawAlong } from './facing';
import { structureEntity } from '../structure/entity';
import type { Channel, Script, Task } from './scheduler';
import type { Engine } from './index';

const SPEED_M: Record<NonNullable<MoveAction['speed']>, number> = { slow: 0.7, walk: 1.4, run: 4, fly: 3, instant: Infinity };
const CHASE_CAP_S = 12;
const GRAVITY = 14;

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
  private attachOnArrive = false;
  private readonly rSelf: number = 0;
  /** Follows the ground (and bridges, patios) while moving instead of sliding in a straight line through hills. */
  private groundWalk = false;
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
    if (!e) return false;
    this.e = e;
    this.engine.world.trans(e.id).walk = this.keepYaw ? 'keep' : 'face';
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
    }
    const w = this.engine.world;
    this.groundWalk = this.style !== 'fly' && to.height === 'ground' && Math.abs(e.pos[1] - walkSurfaceAt(w, e.pos[0], e.pos[2], e.pos[1] + 0.6)) < 0.3;
    if (this.groundWalk && !this.attachOnArrive) this.dest[1] = walkSurfaceAt(w, this.dest[0], this.dest[2], this.dest[1] + 0.6);
    if (this.speed === Infinity) {
      e.pos = [...this.dest];
      this.finish();
      return false;
    }
    return true;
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
    }
    this.elapsed += dt;
    const dx = this.dest[0] - e.pos[0];
    const dz = this.dest[2] - e.pos[2];
    const dist = Math.hypot(dx, dz);
    const step = this.speed * dt;
    if (dist > 0.02) {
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
    const dy = this.dest[1] - e.pos[1];
    if (dist <= step || this.elapsed > CHASE_CAP_S) {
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
    const tr = w.trans(e.id);
    this.phase += dt;
    const h = renderHeight(e);
    // wheels roll and a walker steps by the distance gone; one that animates its own travel needs no bob
    if (travel(this.engine, e, step * this.ahead(e, dx / dist, dz / dist), dt, this.style)) {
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
    return false;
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
      resolveOverlap(w, e, this.engine.rngFor('overlap', e.id));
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
  constructor(
    private readonly id: string,
    private readonly engine: Engine,
    delay = 0,
    /** A piece popping off this thing: it hops clear of it, toward the player, instead of landing back on it. */
    private readonly popFrom?: string,
  ) {
    super(delay);
    this.entity = id;
    this.channel = 'y';
  }
  start(): boolean {
    const w = this.engine.world;
    const e = w.get(this.id);
    if (!e) return false;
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
    e.pos[0] += this.vx * dt;
    e.pos[1] += this.vy * dt;
    e.pos[2] += this.vz * dt;
    const exclude = new Set([e.id, ...this.engine.descendants(e.id)]);
    if (this.popFrom) exclude.add(this.popFrom);
    const support = supportAt(w, e.pos[0], e.pos[2], exclude, Infinity, e.local);
    if (e.pos[1] <= support.y) {
      e.pos[1] = support.y;
      this.vy = this.vx = this.vz = 0;
      this.landing = 0;
      if (support.id) {
        // it lands where it fell, as an occupant of the top: its offset is kept from the top's point
        const parent = w.get(support.id)!;
        const at = w.worldPos(parent);
        const top = topPoint(parent) ?? [0, 0, 0];
        const rel: Vec3 = [e.pos[0] - at[0] - top[0], 0, e.pos[2] - at[2] - top[2]];
        if (w.attach(e.id, parent.id, '@top')) e.pos = rel;
      } else {
        resolveOverlap(w, e, this.engine.rngFor('overlap', e.id));
      }
      this.engine.emit({ type: 'land', id: e.id, on: support.id, height: support.y });
    }
    return false;
  }
  cancel(): void {
    if (this.e) this.engine.world.trans(this.e.id).sq = 1;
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
            for (const [key, value] of Object.entries(action.state)) {
              const prev = e.state[key];
              e.state[key] = value;
              if (prev !== value) engine.emit({ type: 'stateChange', id: e.id, key, value });
            }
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
  if (action.tilt !== undefined) {
    let from = 0;
    const to = action.tilt;
    tasks.push(
      new Tween(
        action.id,
        'tilt',
        dur,
        (k) => {
          const e = w.get(action.id);
          if (e) e.tilt = lerp(from, to, easeInOut(k));
        },
        () => {
          const e = w.get(action.id);
          if (!e) return false;
          from = e.tilt;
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
  const cycle: Record<string, number> = { hop: 0.5, wobble: 0.8, shake: 0.5, spin: 0.8, bounce: 0.5, fall_over: 0.6, pulse: 0.5 };
  const dur = cycle[action.name] * times;
  let baseTilt = 0;
  let baseScale = 1;
  let baseYaw = 0;
  // a solid model spins round once on the spot (a flat cutout cartwheels in its plane)
  let turnSpin = false;
  const usesTilt = action.name === 'wobble' || action.name === 'spin' || action.name === 'fall_over';
  const usesScale = action.name === 'pulse';
  return new Tween(
    action.id,
    usesTilt ? 'tilt' : usesScale ? 'scale' : undefined,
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
          e.tilt = lerp(baseTilt, 85, easeIn(k));
          break;
        case 'pulse':
          e.scale = baseScale * (1 + Math.sin(c * Math.PI) * 0.15);
          break;
      }
    },
    () => {
      const e = w.get(action.id);
      if (!e) return false;
      baseTilt = e.tilt;
      baseScale = e.scale;
      baseYaw = e.yaw ?? 0;
      turnSpin = action.name === 'spin' && isSolidFigure(e);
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
      if (turnSpin) e.yaw = baseYaw;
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

/** A piece comes off its owner, becomes its own thing at the same spot, and falls to the ground. */
function detachTasks(action: ResolvedDetach, engine: Engine): Task[] {
  return [
    new Tween(
      action.id,
      undefined,
      0,
      () => undefined,
      () => engine.detachPiece(action.id, action.part, action.newId) !== null,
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
  const item: Vec3 | undefined = child && cf ? [cf.halfW * 2 * child.scale, cf.heightM * child.scale, cf.halfD * 2 * child.scale] : undefined;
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

function sayTask(action: SayAction, engine: Engine): Task {
  const dur = action.dur ?? 2.5;
  return new Tween(
    undefined,
    undefined,
    Math.min(dur, 0.8),
    () => undefined,
    () => {
      if (action.id && !engine.world.has(action.id)) return false;
      engine.emit({ type: 'say', id: action.id, text: action.text, dur });
      return true;
    },
    undefined,
    action.delay ?? 0,
  );
}

function effectTask(action: EffectAction, engine: Engine): Task {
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
      engine.emit({ type: 'effect', key, name: action.name, id: action.id, pos, dur: action.loop ? undefined : dur, loop: action.loop });
      return true;
    },
    () => {
      if (!action.loop) engine.emit({ type: 'effectStop', key });
    },
    action.delay ?? 0,
  );
}

export function makeTasks(action: ResolvedAction, _script: Script, engine: Engine): Task[] {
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
