/**
 * A spatial hash of the world's top-level things, for "what is near here" (collision, support, walk surfaces). Cells
 * are 4 m; a thing goes in every cell its bounding circle covers, and things bigger than a few cells (a jet, a
 * castle) in a short list every query sees. It is rebuilt lazily after each logic step (the engine calls
 * `invalidate`) and when a world is loaded; things added or let go of during a step are put in as they come. Movers
 * stray a little from the cells they were filed under within a step, so a query looks a metre further than asked.
 * Positions are read live, and answers come in id order, so what is found never depends on when it was filed.
 * Sizes and shapes worked out from a thing's figure are kept for the step too (`memo`).
 */
import type { Entity } from '../types';
import { figureOfEntity } from './transform';
import { footprintRadius } from './sizing';
import { structureRadius } from '../structure/collide';

const CELL = 4;
/** Bounding radius past which a thing is checked from everywhere instead of filed under cells. */
const BIG = 3 * CELL;
/** How far a thing may have moved since it was filed and still be found. */
const SLACK = 1;

const key = (ix: number, iz: number): number => (ix + 0x8000) * 0x10000 + (iz + 0x8000);

/** The radius of a circle round a thing's footprint, whatever its shape (a building's bounds, a model's box). */
export function boundRadius(e: Entity): number {
  if (e.structure) return structureRadius(e.structure, e.scale);
  const fig = figureOfEntity(e);
  const r = footprintRadius(e);
  return fig ? Math.max(r, Math.hypot(fig.halfW, fig.halfD) * e.scale) : r;
}

/** `boundRadius` as last worked out for a thing, while what it depends on is unchanged (filing every step). */
const bounds = new WeakMap<Entity, { word: string; scale: number; look: Entity['look']; h: number; sw: number; sh: number; r: number }>();
function cachedBound(e: Entity): number {
  if (e.structure) return structureRadius(e.structure, e.scale);
  const b = bounds.get(e);
  if (b && b.word === e.word && b.scale === e.scale && b.look === e.look && b.h === e.heightM && b.sw === e.sprite.w && b.sh === e.sprite.h) return b.r;
  const r = boundRadius(e);
  bounds.set(e, { word: e.word, scale: e.scale, look: e.look, h: e.heightM, sw: e.sprite.w, sh: e.sprite.h, r });
  return r;
}

interface Host {
  readonly entities: Map<string, Entity>;
}

export class SpatialIndex {
  private readonly cells = new Map<number, Entity[]>();
  private big: Entity[] = [];
  private built = false;
  /** What collision has worked out about a thing's shape this step (collide.ts `pushOut`): kept until the next. */
  readonly memo = new Map<Entity, unknown>();

  constructor(private readonly world: Host) {}

  /** Forget everything filed: the next query files the world afresh. */
  invalidate(): void {
    this.built = false;
    this.memo.clear();
  }

  /** A thing became top-level (added, or let go of): file it now, if the index is built. */
  note(e: Entity): void {
    if (this.built && !e.parent && !e.hidden) this.file(e);
  }

  private build(): void {
    this.cells.clear();
    this.big = [];
    for (const e of this.world.entities.values()) if (!e.parent && !e.hidden) this.file(e);
    this.built = true;
  }

  private file(e: Entity): void {
    const r = cachedBound(e);
    if (r > BIG) {
      this.big.push(e);
      return;
    }
    const x0 = Math.floor((e.pos[0] - r) / CELL), x1 = Math.floor((e.pos[0] + r) / CELL);
    const z0 = Math.floor((e.pos[2] - r) / CELL), z1 = Math.floor((e.pos[2] + r) / CELL);
    for (let ix = x0; ix <= x1; ix++)
      for (let iz = z0; iz <= z1; iz++) {
        const k = key(ix, iz);
        const cell = this.cells.get(k);
        if (cell) cell.push(e);
        else this.cells.set(k, [e]);
      }
  }

  /** Top-level, visible things whose footprint may come within `r` of (x, z), in id order. */
  near(x: number, z: number, r: number): Entity[] {
    if (!this.built) this.build();
    const reach = r + SLACK;
    const seen = new Set<Entity>();
    const x0 = Math.floor((x - reach) / CELL), x1 = Math.floor((x + reach) / CELL);
    const z0 = Math.floor((z - reach) / CELL), z1 = Math.floor((z + reach) / CELL);
    for (let ix = x0; ix <= x1; ix++)
      for (let iz = z0; iz <= z1; iz++) {
        const cell = this.cells.get(key(ix, iz));
        if (cell) for (const e of cell) seen.add(e);
      }
    for (const e of this.big) seen.add(e);
    const out: Entity[] = [];
    for (const e of seen) if (!e.parent && !e.hidden && this.world.entities.get(e.id) === e) out.push(e);
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}
