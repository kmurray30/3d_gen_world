/**
 * Occupancy (design §1.8): who is in or on which anchor. An anchor with `slots` holds that many at once (a sofa
 * seat 1, a bench seat 3, a toaster slot 1; tops and bases any number). A slot is taken by a thing attached there
 * (`anchor === '@name'`) or by a running `use` step's reservation. A reservation is still free for its holder,
 * whose attach there fills it (`sit` attaches the sitter to the seat its `use` reserved; a caught item fills the
 * hand reserved for it), so a holder is never counted twice.
 *
 * Reservations asked for in one logic tick are granted together, in sorted holder id order, when the tick's
 * scripts have run (`request` and `flush`): four people told to sit on a three-seat sofa at once get seats in id
 * order and the fourth gets NO_SLOT, whatever order their commands were started in. Occupancy is rebuilt from
 * attachments on load: reservations live only while their `use` runs.
 */
import type { FigAnchor } from '../figure/anchors';
import type { WorldModel } from './world';

/** How many users an anchor takes at once: tops and bases any number, else its `slots` (default 1). */
export function slotsOf(a: Pick<FigAnchor, 'type' | 'slots'>): number {
  return a.type === 'top' || a.type === 'base' ? Infinity : (a.slots ?? 1);
}

interface Request {
  holder: string;
  seq: number;
  grant: () => void;
}

export class Occupancy {
  /** 'entityId#anchorName' -> holder ids (actors, or items a catch is waiting for), in slot order. */
  private readonly held = new Map<string, string[]>();
  private queue: Request[] = [];
  private seq = 0;

  constructor(private readonly world: WorldModel) {}

  private static key(entity: string, anchor: string): string {
    return `${entity}#${anchor}`;
  }

  /** The things attached at the anchor, in id order. */
  attached(entity: string, anchor: string): string[] {
    const at = `@${anchor}`;
    return this.world
      .children(entity)
      .filter((c) => c.anchor === at)
      .map((c) => c.id)
      .sort();
  }

  /** The holders of reservations on the anchor, in slot order. */
  reserved(entity: string, anchor: string): string[] {
    return [...(this.held.get(Occupancy.key(entity, anchor)) ?? [])];
  }

  /** Who takes the anchor's slots now: reservations in slot order, then attached things that hold none. */
  taken(entity: string, anchor: string): string[] {
    const r = this.reserved(entity, anchor);
    return [...r, ...this.attached(entity, anchor).filter((id) => !r.includes(id))];
  }

  /** How many slots are free (reserved + attached children count as taken). */
  free(entity: string, anchor: string, slots: number): number {
    return Math.max(0, slots - this.taken(entity, anchor).length);
  }

  /** Whether `holder` may take a slot there: a free one, or the one it already holds or sits in. */
  freeFor(holder: string, entity: string, anchor: string, slots: number): boolean {
    const t = this.taken(entity, anchor);
    return t.includes(holder) || t.length < slots;
  }

  /** Reserve a slot for `holder`: its slot index, or null when every slot is taken (NO_SLOT). */
  reserve(holder: string, entity: string, anchor: string, slots: number): number | null {
    const k = Occupancy.key(entity, anchor);
    const list = this.held.get(k) ?? [];
    const own = list.indexOf(holder);
    if (own >= 0) return own;
    const t = this.taken(entity, anchor);
    if (t.includes(holder)) {
      // attached there already: the reservation takes the slot it sits in
      list.push(holder);
      this.held.set(k, list);
      return list.length - 1;
    }
    if (t.length >= slots) return null;
    list.push(holder);
    this.held.set(k, list);
    return t.length;
  }

  /** Drop the holder's reservations: all of them by default, else those on one entity or one anchor. */
  release(holder: string, entity?: string, anchor?: string): void {
    for (const [k, list] of [...this.held]) {
      const hash = k.lastIndexOf('#');
      if (entity !== undefined && k.slice(0, hash) !== entity) continue;
      if (anchor !== undefined && k.slice(hash + 1) !== anchor) continue;
      const i = list.indexOf(holder);
      if (i < 0) continue;
      list.splice(i, 1);
      if (!list.length) this.held.delete(k);
    }
  }

  /** The anchors a holder has reserved (a caught item's hand). */
  reservationsOf(holder: string): Array<{ entity: string; anchor: string }> {
    const out: Array<{ entity: string; anchor: string }> = [];
    for (const [k, list] of this.held) {
      if (!list.includes(holder)) continue;
      const hash = k.lastIndexOf('#');
      out.push({ entity: k.slice(0, hash), anchor: k.slice(hash + 1) });
    }
    return out.sort((a, b) => (a.entity + '#' + a.anchor < b.entity + '#' + b.anchor ? -1 : 1));
  }

  /** An entity is gone: reservations on its anchors and its own go with it. */
  forget(entity: string): void {
    this.release(entity);
    for (const k of [...this.held.keys()]) if (k.slice(0, k.lastIndexOf('#')) === entity) this.held.delete(k);
    this.queue = this.queue.filter((r) => r.holder !== entity);
  }

  /** Ask for a reservation this tick: `grant` runs at the tick's end, in sorted holder order (`flush`). */
  request(holder: string, grant: () => void): void {
    this.queue.push({ holder, seq: this.seq++, grant });
  }

  /** Grant this tick's requests in sorted holder id order (ties: the order they were asked). */
  flush(): void {
    if (!this.queue.length) return;
    const list = this.queue.sort((a, b) => (a.holder < b.holder ? -1 : a.holder > b.holder ? 1 : a.seq - b.seq));
    this.queue = [];
    for (const r of list) r.grant();
  }

  /** Every reservation as `entity#anchor=holder,holder`, sorted (for the digest and tests). */
  entries(): string[] {
    return [...this.held]
      .map(([k, list]) => `${k}=${list.join(',')}`)
      .sort();
  }

  clear(): void {
    this.held.clear();
    this.queue = [];
  }
}
