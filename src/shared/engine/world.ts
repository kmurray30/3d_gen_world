import type { Entity, PlayerState, TimeOfDay, Vec3, World } from '../types';
import { MAX_ENTITIES, WORLD_RADIUS, worldRadius } from '../types';
import { figureOfEntity, parentAnchor, worldPos } from './transform';
import { authorSocket } from '../figure/anchors';
import { openingRot } from '../props/units';
import { bindPoseHost, type ClipState, type IkHold, type PoseHost } from '../figure/pose';
import type { Figure } from '../figure/types';
import { terrainField, type TerrainField, type TerrainSpec } from '../terrain/field';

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
}

/**
 * Mutable world state with entity bookkeeping. The engine mutates entities in place (tweens write pos/scale/tilt
 * directly); `toWorld()` produces the saveable snapshot.
 */
export class WorldModel implements PoseHost {
  readonly entities = new Map<string, Entity>();
  readonly transient = new Map<string, Transient>();
  player: PlayerState;
  slug: string;
  rev: number;
  createdAt: number;
  preset?: string;
  seed?: number;
  sky: TimeOfDay;
  /** The recipe and its baked heights; null = the flat meadow at y 0. */
  terrainSpec?: TerrainSpec;
  /** How many times every entity was replaced at once (an undo): whoever keeps hold of entities looks them up again. */
  loads = 0;
  terrain: TerrainField | null = null;
  /** How far from the centre the player and things may go. */
  radius = WORLD_RADIUS;

  /** How many things the world may hold. */
  readonly cap: number;

  constructor(world: World) {
    this.slug = world.slug;
    this.rev = world.rev;
    this.createdAt = world.createdAt;
    this.player = { pos: [...world.player.pos], yaw: world.player.yaw, pitch: world.player.pitch };
    for (const e of byId(world.entities)) this.entities.set(e.id, this.bind(cloneEntity(e)));
    // a made world bigger than the cap (the town) still has room for what its things make (toast, a dropped slice)
    this.cap = world.entities.length > MAX_ENTITIES ? world.entities.length + 400 : MAX_ENTITIES;
    this.preset = world.preset;
    this.seed = world.seed;
    this.sky = world.sky ?? 'day';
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
    return orphans;
  }

  children(id: string): Entity[] {
    return this.list().filter((e) => e.parent === id);
  }

  worldPos(e: Entity): Vec3 {
    return worldPos(e, (id) => this.entities.get(id));
  }

  /** Rendered position: world position plus the transient offset. */
  renderPos(e: Entity): Vec3 {
    const p = this.worldPos(e);
    const t = this.transient.get(e.id);
    return t ? [p[0] + t.ofs[0], p[1] + t.ofs[1], p[2] + t.ofs[2]] : p;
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

  /** Detach, keeping the current world position (and dropping a turn to fit an opening). */
  detach(id: string): void {
    const e = this.entities.get(id);
    if (!e?.parent) return;
    e.pos = this.worldPos(e);
    delete e.parent;
    delete e.anchor;
    delete e.rot;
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
      player: { pos: [...this.player.pos], yaw: this.player.yaw, pitch: this.player.pitch },
      entities: this.list().map(cloneEntity),
      createdAt: this.createdAt,
      ...(this.preset ? { preset: this.preset } : {}),
      ...(this.seed !== undefined ? { seed: this.seed } : {}),
      ...(this.terrainSpec ? { terrain: this.terrainSpec } : {}),
      ...(this.sky !== 'day' ? { sky: this.sky } : {}),
    };
  }

  /** Replace all state from a snapshot (undo/reset). */
  load(world: World): void {
    this.loads++;
    this.entities.clear();
    this.transient.clear();
    for (const e of byId(world.entities)) this.entities.set(e.id, this.bind(cloneEntity(e)));
    this.player.pos = [...world.player.pos];
    this.player.yaw = world.player.yaw;
    this.player.pitch = world.player.pitch;
    this.rev = Math.max(this.rev, world.rev);
    this.preset = world.preset;
    this.seed = world.seed;
    this.sky = world.sky ?? 'day';
    if (JSON.stringify(world.terrain ?? null) !== JSON.stringify(this.terrainSpec ?? null)) this.setTerrain(world.terrain);
    this.ensureYaw();
  }
}

/** A world's things in id order: the order the model keeps them in, so iterating them never depends on the order a
 *  save listed them in (later additions follow in the order they happen, the same in every replay). */
function byId(list: Entity[]): Entity[] {
  return [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function cloneEntity(e: Entity): Entity {
  // part poses change in place as they tween, so a snapshot (undo, save) gets its own copy
  return { ...e, pos: [...e.pos], sprite: { ...e.sprite }, state: { ...e.state }, effects: [...e.effects], ...(e.pose ? { pose: structuredClone(e.pose) } : {}), ...(e.rot ? { rot: [...e.rot] as Vec3 } : {}) };
}
