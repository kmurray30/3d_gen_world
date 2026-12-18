import type { MindState } from '../mind/types';
import type { Episode } from '../mind/memory';
import type { Entity, GoalState, PlayerState, TimeOfDay, Vec3, World, WorldRules } from '../types';
import { MAX_ENTITIES, WORLD_RADIUS, worldRadius } from '../types';
import { figureOfEntity, parentAnchor, worldPos } from './transform';
import { lerpAngle } from './facing';
import { authorSocket } from '../figure/anchors';
import { heldPlacement, releasedFeet } from '../figure/hold';
import { openingRot } from '../props/units';
import { bindPoseHost, restFacing, type ClipState, type IkHold, type PoseHost } from '../figure/pose';
import type { Figure } from '../figure/types';
import { terrainField, type TerrainField, type TerrainSpec } from '../terrain/field';
import { SpatialIndex } from './grid';

export const ATTACH_MAX_DEPTH = 4;

/** Transient per-entity render state that is never saved: additive position offset from wobbles and nudges. */
export interface Transient {
  ofs: Vec3;
  /** Vertical squash multiplier for bounces and landings (1 = none). */
  sq: number;
  /** A gesture being acted out (wave, clap...): seconds in, out of its length. Puppets move their pieces. */
  gesture?: { name: string; t: number; dur: number };
  /** Being walked by a move: 'face' turns a model to where it goes, 'keep' (a step aside inside an act, backing
   *  up) keeps the way it faces. Nothing else (a shove, a teleport) turns it. */
  walk?: 'face' | 'keep';
  /** The locomotion clip a move is playing (engine/gait.ts), sampled into the pose (figure/pose.ts, §7.3): its
   *  name, when it started (engine time), its rate (cycles a second, last step) and its phase in cycles, advanced
   *  by distance (`v·dt / stride`) and never wrapped. Views and poses read it instead of keeping a clock. */
  clip?: ClipState;
  /** Each wheel anchor's spin in radians, by anchor name: distance ÷ (r × scale), accumulated (engine/wheels.ts). */
  wheels?: Record<string, number>;
  /** The pose a reach holds (engine/ik.ts), blended over the clip until the next reach or `back`. */
  ik?: IkHold;
  /** A held thing whirled round (`anim whirl`): degrees turned about the hand that holds it, which views add to
   *  the way it faces and turn it round its grip by. */
  whirl?: number;
  /** Swinging what its hand holds (engine/swing.ts): the way the swing points now from the shoulder (unit, the
   *  figure's own frame). The held thing runs on along it (figure/hold.ts), so the arm's sweep is the blade's. */
  swing?: Vec3;
  /** A thing thrown, in flight: the way it is going (world axes). A view points a swung or aimed thing along it
   *  (figure/hold.ts flightTurn: a sword flies point first). */
  flight?: Vec3;
}

/**
 * Mutable world state with entity bookkeeping. The engine mutates entities in place (tweens write pos/scale/tilt
 * directly); `toWorld()` produces the saveable snapshot.
 */
export class WorldModel implements PoseHost {
  readonly entities = new Map<string, Entity>();
  readonly transient = new Map<string, Transient>();
  /** Top-level things by where they stand, for collision and support queries (grid.ts). */
  readonly grid = new SpatialIndex(this);
  player: PlayerState;
  slug: string;
  rev: number;
  createdAt: number;
  preset?: string;
  seed?: number;
  sky: TimeOfDay;
  /** The clock, in minutes since the first midnight (agenda.ts). */
  clock = 720;
  /** Actors' goals (agenda.ts), and the last goal number given. */
  agenda: GoalState[] = [];
  goalSeq = 0;
  /** Living things' needs and homes (shared/mind), by id. */
  minds = new Map<string, MindState>();
  /** What living things remember (shared/mind/memory.ts), by id. */
  memories = new Map<string, Episode[]>();
  /** Game rules (fire spread, the kernel); absent keys are on. */
  rules: WorldRules = {};
  /** The recipe and its baked heights; null = the flat meadow at y 0. */
  terrainSpec?: TerrainSpec;
  /** How many times every entity was replaced at once (an undo): whoever keeps hold of entities looks them up again. */
  loads = 0;
  terrain: TerrainField | null = null;
  /** How far from the centre the player and things may go. */
  radius = WORLD_RADIUS;

  /** How many things the world may hold. */
  readonly cap: number;

  /** How far real time has got into the next 30 Hz logic step (0..1), and where each top-level thing stood before
   *  the last one: drawing slides between the two, so motion on the fixed step is smooth at any frame rate. Only
   *  what the steps moved slides: a thing the client moves each frame (traffic, the car you drive) is drawn where
   *  it is. 1 (no sliding) unless the engine runs `advance`. */
  drawAlpha = 1;
  /** Per top-level thing: where it stood before the last logic step (p, yaw) and after it (q, qyaw). */
  private readonly before = new Map<string, { p: Vec3; yaw: number | undefined; q: Vec3; qyaw: number | undefined }>();

  constructor(world: World) {
    this.slug = world.slug;
    this.rev = world.rev;
    this.createdAt = world.createdAt;
    this.player = { pos: [...world.player.pos], yaw: world.player.yaw, pitch: world.player.pitch, ...(world.player.held ? { held: world.player.held } : {}) };
    for (const e of byId(world.entities)) this.entities.set(e.id, this.bind(cloneEntity(e)));
    // a made world bigger than the cap (the town) still has room for what its things make (toast, a dropped slice)
    this.cap = world.entities.length > MAX_ENTITIES ? world.entities.length + 400 : MAX_ENTITIES;
    this.preset = world.preset;
    this.seed = world.seed;
    this.sky = world.sky ?? 'day';
    this.loadAgenda(world);
    this.rules = { ...(world.rules ?? {}) };
    this.setTerrain(world.terrain);
    this.ensureYaw();
  }

  /** Older saves have no yaw on sprites: face the player, like a fresh spawn. */
  ensureYaw(): void {
    const p = this.player.pos;
    for (const e of this.entities.values()) {
      if (e.yaw === undefined) e.yaw = Math.round((Math.atan2(p[0] - e.pos[0], p[2] - e.pos[2]) * 180) / Math.PI);
    }
  }

  setTerrain(spec: TerrainSpec | undefined): void {
    this.terrainSpec = spec;
    this.terrain = terrainField(spec);
    this.radius = worldRadius({ terrain: spec });
  }

  /** Height of the ground (terrain, not structures) at (x, z). */
  ground(x: number, z: number): number {
    return this.terrain ? this.terrain.height(x, z) : 0;
  }

  /** Whether a circle of radius r at (x, z) touches water. */
  wet(x: number, z: number, r = 0): boolean {
    return this.terrain ? this.terrain.wetWithin(x, z, r) : false;
  }

  /** How far an entity's feet are above the ground under it (unattached entities only; 0 for attached ones). */
  heightAboveGround(e: Entity): number {
    if (e.parent) return 0;
    return e.pos[1] - this.ground(e.pos[0], e.pos[2]);
  }

  /** Standing on the ground (structures always count: they are built on it). */
  onGround(e: Entity, tolerance = 0.05): boolean {
    if (e.parent) return false;
    if (e.structure) return true;
    return Math.abs(e.pos[1] - this.ground(e.pos[0], e.pos[2])) <= tolerance;
  }

  get(id: string): Entity | undefined {
    return this.entities.get(id);
  }

  has(id: string): boolean {
    return this.entities.has(id);
  }

  list(): Entity[] {
    return [...this.entities.values()];
  }

  get size(): number {
    return this.entities.size;
  }

  /** How many shared (not local) things there are. */
  sharedSize(): number {
    let n = 0;
    for (const e of this.entities.values()) if (!e.local) n++;
    return n;
  }

  /** Add a thing (false when its id is taken or the world is full; one client's own things don't fill it). */
  add(e: Entity): boolean {
    if (this.entities.has(e.id) || (!e.local && this.sharedSize() >= this.cap)) return false;
    this.entities.set(e.id, this.bind(e));
    this.grid.note(e);
    return true;
  }

  /** Its pose sees this world: its seat, its clip, its reach (figure/pose.ts). */
  private bind(e: Entity): Entity {
    bindPoseHost(e, this);
    return e;
  }

  /** The figure an entity is simulated as (null for buildings and pictures). */
  figureOf(e: Entity): Figure | null {
    return figureOfEntity(e);
  }

  /** Remove an entity. Children are detached (their world position baked in) and returned so the engine can drop them. */
  remove(id: string): Entity[] {
    const e = this.entities.get(id);
    if (!e) return [];
    const orphans: Entity[] = [];
    for (const other of this.entities.values()) {
      if (other.parent === id) {
        this.detach(other.id);
        orphans.push(other);
      }
    }
    this.entities.delete(id);
    this.transient.delete(id);
    this.before.delete(id);
    return orphans;
  }

  children(id: string): Entity[] {
    return this.list().filter((e) => e.parent === id);
  }

  worldPos(e: Entity): Vec3 {
    return worldPos(e, (id) => this.entities.get(id));
  }

  /** Before a logic step: note where each top-level thing stands (and forget it for things held by another,
   *  so one let go never slides from where it was picked up). */
  markStep(): void {
    for (const e of this.entities.values()) {
      if (e.parent) {
        this.before.delete(e.id);
        continue;
      }
      let b = this.before.get(e.id);
      if (!b) this.before.set(e.id, (b = { p: [0, 0, 0], yaw: undefined, q: [NaN, 0, 0], qyaw: undefined }));
      b.p[0] = e.pos[0];
      b.p[1] = e.pos[1];
      b.p[2] = e.pos[2];
      b.yaw = e.yaw;
    }
  }

  /** After the logic steps of a frame: note where each top-level thing ended them. */
  markStepped(): void {
    for (const [id, b] of this.before) {
      const e = this.entities.get(id);
      if (!e) continue;
      b.q[0] = e.pos[0];
      b.q[1] = e.pos[1];
      b.q[2] = e.pos[2];
      b.qyaw = e.yaw;
    }
  }

  /** Where a top-level thing slides from, if the steps moved it and nothing has since. */
  private slideOf(r: Entity): { p: Vec3; yaw: number | undefined; q: Vec3; qyaw: number | undefined } | undefined {
    const b = this.before.get(r.id);
    return b && b.q[0] === r.pos[0] && b.q[1] === r.pos[1] && b.q[2] === r.pos[2] && b.qyaw === r.yaw ? b : undefined;
  }

  /** The top-level thing an entity hangs from (itself when it hangs from nothing). */
  private rootOf(e: Entity): Entity {
    let cur = e;
    for (let d = 0; d < 6 && cur.parent; d++) {
      const p = this.entities.get(cur.parent);
      if (!p) break;
      cur = p;
    }
    return cur;
  }

  /** Rendered position: world position plus the transient offset, slid back toward where its top-level thing
   *  stood before the last logic step by what is left of the step (a jump of more than 3 m is drawn at once). */
  renderPos(e: Entity): Vec3 {
    const p = this.worldPos(e);
    const t = this.transient.get(e.id);
    if (t) (p[0] += t.ofs[0]), (p[1] += t.ofs[1]), (p[2] += t.ofs[2]);
    if (this.drawAlpha < 1) {
      const r = this.rootOf(e);
      const b = this.slideOf(r);
      if (b) {
        const dx = b.p[0] - r.pos[0], dy = b.p[1] - r.pos[1], dz = b.p[2] - r.pos[2];
        const k = 1 - this.drawAlpha;
        if (dx * dx + dy * dy + dz * dz < 9) (p[0] += dx * k), (p[1] += dy * k), (p[2] += dz * k);
      }
    }
    return p;
  }

  /** Rendered yaw of a top-level thing, turned between the last two logic steps; a held thing's own. */
  renderYaw(e: Entity): number | undefined {
    const b = this.drawAlpha < 1 && !e.parent ? this.slideOf(e) : undefined;
    return b && b.yaw !== undefined && e.yaw !== undefined ? lerpAngle(b.yaw, e.yaw, this.drawAlpha) : e.yaw;
  }

  trans(id: string): Transient {
    let t = this.transient.get(id);
    if (!t) {
      t = { ofs: [0, 0, 0], sq: 1 };
      this.transient.set(id, t);
    }
    return t;
  }

  offset(id: string): Vec3 {
    let t = this.transient.get(id);
    if (!t) {
      t = { ofs: [0, 0, 0], sq: 1 };
      this.transient.set(id, t);
    }
    return t.ofs;
  }

  /** Attach child to parent at an anchor (its derived top by default). Rejects cycles, self-attachment and chains
   *  deeper than ATTACH_MAX_DEPTH. */
  attach(childId: string, parentId: string, anchor: Entity['anchor'] = '@top'): boolean {
    const child = this.entities.get(childId);
    const parent = this.entities.get(parentId);
    if (!child || !parent || childId === parentId) return false;
    let depth = 1;
    for (let cur: Entity | undefined = parent; cur?.parent; cur = this.entities.get(cur.parent)) {
      if (cur.parent === childId) return false;
      if (++depth > ATTACH_MAX_DEPTH) return false;
    }
    if (this.subtreeDepth(childId) + depth > ATTACH_MAX_DEPTH) return false;
    this.detach(childId);
    child.parent = parentId;
    child.anchor = anchor;
    child.pos = [0, 0, 0];
    this.orient(child);
    return true;
  }

  /** Turn an attached thing to fit the opening it is in (design §2.7), or leave it unturned. */
  orient(child: Entity): void {
    delete child.rot;
    const parent = child.parent ? this.entities.get(child.parent) : undefined;
    if (!parent || !child.anchor?.startsWith('@')) return;
    const hit = parentAnchor(parent, child.anchor.slice(1));
    const fig = figureOfEntity(child);
    if (!hit || !fig) return;
    const rot = openingRot(fig, child.scale, hit.fig, parent.scale, hit.a, authorSocket(hit.fig, child.anchor.slice(1))?.yaw ?? 0);
    if (rot) child.rot = rot;
  }

  /** Detach, keeping the current world position (and dropping a turn to fit an opening). One getting out of a seat
   *  keeps the way it was drawn sitting, the seat's way, not the way it came at the seat. */
  detach(id: string): void {
    const e = this.entities.get(id);
    if (!e?.parent) return;
    const parent = this.entities.get(e.parent);
    const hit = parent && e.anchor?.startsWith('@') ? parentAnchor(parent, e.anchor.slice(1)) : null;
    const fig = figureOfEntity(e);
    if (parent && hit?.a.type === 'seat' && fig) {
      const facing = restFacing(parent, hit.fig) + (authorSocket(hit.fig, hit.a.name)?.yaw ?? 0);
      e.yaw = fig.view === 'side' ? facing - (e.flip ? 90 : -90) : facing;
    }
    e.pos = this.worldPos(e);
    // a thing held turned by its handle (a sword pointing up out of the fist) is let go where its grip was, standing
    // as it stands, not at its turned feet (figure/hold.ts)
    const held = parent && hit && fig ? heldPlacement(parent, hit.fig, hit.a, e, fig) : null;
    if (parent && held) {
      const pp = this.worldPos(parent);
      const f = releasedFeet(held, e, fig!);
      e.pos = [pp[0] + f[0], pp[1] + f[1], pp[2] + f[2]];
    }
    delete e.parent;
    delete e.anchor;
    delete e.rot;
    this.grid.note(e);
  }

  private subtreeDepth(id: string): number {
    let max = 0;
    for (const c of this.children(id)) max = Math.max(max, 1 + this.subtreeDepth(c.id));
    return max;
  }

  toWorld(): World {
    return {
      slug: this.slug,
      rev: this.rev,
      player: { pos: [...this.player.pos], yaw: this.player.yaw, pitch: this.player.pitch, ...(this.player.held ? { held: this.player.held } : {}) },
      entities: this.list().map(cloneEntity),
      createdAt: this.createdAt,
      ...(this.preset ? { preset: this.preset } : {}),
      ...(this.seed !== undefined ? { seed: this.seed } : {}),
      ...(this.terrainSpec ? { terrain: this.terrainSpec } : {}),
      ...(this.sky !== 'day' ? { sky: this.sky } : {}),
      ...(Object.keys(this.rules).length ? { rules: { ...this.rules } } : {}),
      ...(this.clock !== 720 ? { clock: this.clock } : {}),
      ...(this.agenda.some((g) => g.state !== 'done') ? { agenda: this.agenda.filter((g) => g.state !== 'done').map(savedGoal) } : {}),
      ...(this.memories.size ? { memories: Object.fromEntries([...this.memories].filter(([, l]) => l.length).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, l]) => [id, structuredClone(l)])) } : {}),
      ...(this.minds.size ? { minds: Object.fromEntries([...this.minds].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, m]) => [id, structuredClone(m)])) } : {}),
    };
  }

  /** A snapshot's clock and goals: a goal that was running waits to run again (its script is not saved). */
  private loadAgenda(world: World): void {
    this.clock = world.clock ?? 720;
    this.agenda = (world.agenda ?? []).map(savedGoal);
    this.goalSeq = this.agenda.reduce((m, g) => Math.max(m, Number(g.id.slice(1)) || 0), 0);
    this.minds = new Map(Object.entries(world.minds ?? {}).map(([id, m]) => [id, structuredClone(m)]));
    this.memories = new Map(Object.entries(world.memories ?? {}).map(([id, l]) => [id, structuredClone(l)]));
  }

  /** Replace all state from a snapshot (undo/reset). */
  load(world: World): void {
    this.loads++;
    this.grid.invalidate();
    this.entities.clear();
    this.transient.clear();
    for (const e of byId(world.entities)) this.entities.set(e.id, this.bind(cloneEntity(e)));
    this.player.pos = [...world.player.pos];
    this.player.yaw = world.player.yaw;
    this.player.pitch = world.player.pitch;
    if (world.player.held) this.player.held = world.player.held;
    else delete this.player.held;
    this.rev = Math.max(this.rev, world.rev);
    this.preset = world.preset;
    this.seed = world.seed;
    this.sky = world.sky ?? 'day';
    this.loadAgenda(world);
    this.rules = { ...(world.rules ?? {}) };
    if (JSON.stringify(world.terrain ?? null) !== JSON.stringify(this.terrainSpec ?? null)) this.setTerrain(world.terrain);
    this.ensureYaw();
  }
}

function savedGoal(g: GoalState): GoalState {
  const c = structuredClone(g);
  if (c.state === 'run') {
    c.state = 'wait';
    c.resume = true;
  }
  delete c.script;
  return c;
}

/** A world's things in id order: the order the model keeps them in, so iterating them never depends on the order a
 *  save listed them in (later additions follow in the order they happen, the same in every replay). */
function byId(list: Entity[]): Entity[] {
  return [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function cloneEntity(e: Entity): Entity {
  // part poses change in place as they tween, so a snapshot (undo, save) gets its own copy
  return { ...e, pos: [...e.pos], sprite: { ...e.sprite }, state: { ...e.state }, effects: [...e.effects], ...(e.pose ? { pose: structuredClone(e.pose) } : {}), ...(e.rot ? { rot: [...e.rot] as Vec3 } : {}), ...(e.sim ? { sim: { ...e.sim } } : {}) };
}
