/**
 * Containers contain (universal rule 24: "I put the fairy in the microwave and it just leaves by phasing through
 * it"). A living thing put inside a thing that shuts (a microwave, a fridge, a safe, a toy chest: anything in the
 * catalog with an `inside` anchor and a door or lid, that is a box and not a room or a ride) is *shut in*:
 *
 * - While it is shut, nothing moves it out through the walls: a move, roll or fall of a shut-in body does not
 *   start (`confined`, checked by the movement tasks), so neither its own fleeing nor a hop out of the kernel's
 *   gets it out. It panics instead, visibly and audibly, every PANIC_S, and remembers who shut it in (memory.ts
 *   `shut_in`).
 * - While it is open, after ESCAPE_DELAY_S it makes a break for it THROUGH THE OPENING: it creeps from where it
 *   sits to the mouth of the opening (along the inside anchor's outward normal: a microwave's front, a chest's
 *   top) over CRAWL_S, then hops out past it and runs from whoever shut it in. Shut the door before it is through
 *   and the attempt fails: it is pulled back in and goes on panicking.
 * - What the thing does to what is in it (sim/appliances.ts PROCESS_TABLE: a microwave's waves, a fridge's cold)
 *   happens to it meanwhile; what it ends as is remembered against whoever shut it in (the treatment's
 *   `remember`).
 *
 * All of it is the engine's own: driven by the fixed step's clock, lines picked by count (no randomness), in
 * sorted id order, so a replay does the same at the same tick.
 */
import type { Entity, Vec3 } from '../types';
import type { Engine, EngineEvent } from './index';
import type { ResolvedStep } from '../schema';
import { isOpen, primaryOpener } from './hands';
import { figureOfEntity, parentAnchor } from './transform';
import { anchorWorld, restFacing, toWorldAxes } from '../figure/pose';
import { boxCentre, boxSize, restGeometry } from '../figure/kinds';
import { footprintRadius, renderHeight } from './sizing';
import { isDown } from './death';
import { PROCESS_TABLE, contentClass, type Process, type Treatment } from '../sim/appliances';
import { PLAYER_BODY } from './body';
import { entityProps } from '../props/figureProps';

/** Open this long before it makes a break for it (seconds of play). */
export const ESCAPE_DELAY_S = 2;
/** It takes this long to get from where it sits to the opening: shut it before then and it stays in (the player's
 *  Close takes 0.83 s, so one who shuts it the moment it starts creeping out is in time). */
export const CRAWL_S = 1.5;
/** A panic beat this often while it is shut in. */
export const PANIC_S = 2.5;
/** A thing at least this tall, or this wide (footprint radius), is a room one goes into (a house, an elevator, a
 *  tent, a playhouse), not a box one is shut in. */
export const ROOM_H = 2;
export const ROOM_R = 0.8;

const LIVING = new Set(['human', 'humanoid', 'animal']);
const PEOPLE = new Set(['human', 'humanoid']);

/** What a shut-in body says while it panics, in turn (people talk; animals make their noises). */
export const PANIC_LINES: Record<'person' | 'creature', readonly string[]> = {
  person: ['Hey! Let me out!', 'Help! HELP!', "It's dark in here!", 'Open up! OPEN UP!'],
  creature: ['*thump thump thump*', '*scratch scratch scratch*', '*frantic squeaking*', '*BANG BANG*'],
};
const FAIL_LINE: Record<'person' | 'creature', string> = { person: 'Nooo! No no no!', creature: '*yelp!*' };
const BREAK_LINE: Record<'person' | 'creature', string> = { person: "I'm outta here!", creature: '*scrabble scrabble*' };
const FREE_LINE: Record<'person' | 'creature', string> = { person: 'Freedom! Stay AWAY from me!', creature: '*hiss!*' };

/** Whether a thing shuts living things in: a box with a door or lid, not a room one walks into or a ride. */
export function confines(engine: Engine, host: Entity): boolean {
  const f = engine.props(host)?.flags ?? [];
  if (!f.includes('openable') || f.includes('rideable') || f.includes('sittable') || f.includes('alive')) return false;
  return renderHeight(host) < ROOM_H && footprintRadius(host) < ROOM_R;
}

/** A living thing up and about: it notices it is shut in (not dead, out cold, asleep or frozen). */
export function awakeBody(engine: Engine, e: Entity): boolean {
  return LIVING.has(e.kind) && e.id !== PLAYER_BODY && !e.local && !isDown(e) && e.state.asleep !== true && e.state.frozen !== true && (engine.props(e)?.flags ?? []).includes('alive');
}

/** What a living thing is in: the box it sits in at an `inside` anchor, the anchor, and whether it is open now. */
export function containerOf(engine: Engine, e: Entity): { host: Entity; anchor: string; open: boolean } | null {
  if (!e.parent || !e.anchor?.startsWith('@') || !LIVING.has(e.kind)) return null;
  const host = engine.world.get(e.parent);
  if (!host) return null;
  const hit = parentAnchor(host, e.anchor.slice(1));
  if (!hit || hit.a.type !== 'inside' || !confines(engine, host)) return null;
  return { host, anchor: hit.a.name, open: isOpen(engine, host.id, hit.a.name) };
}

/** The closed thing a living body is shut in (a move of it does not start: it cannot pass through the walls), or
 *  undefined. */
export function confined(engine: Engine, id: string): Entity | undefined {
  const e = engine.world.get(id);
  const c = e ? containerOf(engine, e) : null;
  return c && !c.open ? c.host : undefined;
}

/** The way out of a box from where a thing sits inside it (world axes): through the door or lid of its
 *  compartment (the front for a door, the top for a lid or a flap, the top of a drawer). `n` is the opening's
 *  outward normal, `at` the anchor's point (from the box's feet) and `to` the way from there to the mouth: just
 *  past the door's plane, within the door's own extent (an ice machine's bin sits below its door: up to the door,
 *  then out). Read off the box's own geometry: a door or lid is a slab, its normal is its thinnest side, and it lies
 *  on the side of the compartment it covers. */
export function opening(engine: Engine, host: Entity, anchor: string): { n: Vec3; at: Vec3; to: Vec3 } {
  const hit = parentAnchor(host, anchor)!;
  const at = anchorWorld(host, hit.fig, hit.a).at;
  const fig = figureOfEntity(host) ?? hit.fig;
  const g = restGeometry(fig);
  const m = primaryOpener(engine, host.id, anchor);
  const part = m ? fig.parts.find((p) => p.name === m.part) : undefined;
  const door = part ? g.world.get(part.name) : undefined;
  // the anchor's point in the figure's own space
  const a = (restFacing(host, fig) * Math.PI) / 180;
  const k = host.scale || 1;
  const pf: Vec3 = [(at[0] * Math.cos(a) - at[2] * Math.sin(a)) / k, at[1] / k, (at[0] * Math.sin(a) + at[2] * Math.cos(a)) / k];
  const mouth: Vec3 = [...pf];
  let axis = 1;
  let sign = 1;
  if (door && part?.mover?.kind !== 'slide') {
    const size = boxSize(door);
    axis = [0, 1, 2].reduce((b, i) => (size[i] < size[b] ? i : b), 0);
    // (nothing opens into the floor)
    sign = axis === 1 || boxCentre(door)[axis] >= pf[axis] ? 1 : -1;
    for (let i = 0; i < 3; i++) if (i !== axis) mouth[i] = Math.min(door.max[i] - 0.25 * size[i], Math.max(door.min[i] + 0.25 * size[i], pf[i]));
    mouth[axis] = (sign > 0 ? door.max[axis] : door.min[axis]) + sign * 0.02;
  } else {
    // a drawer: up over its own sides (it carried the thing out with it; the sides are parts of it); nothing to
    // open: over the top
    let top = door ? door.max[1] : g.all.max[1];
    if (part) for (const p of fig.parts) if (descends(fig, p.name, part.name)) top = Math.max(top, g.world.get(p.name)?.max[1] ?? top);
    mouth[1] = Math.max(top, pf[1] + 0.05) + 0.02;
  }
  if ((mouth[axis] - pf[axis]) * sign < 0) mouth[axis] = pf[axis];
  const nf: Vec3 = [0, 0, 0];
  nf[axis] = sign;
  return { n: toWorldAxes(host, fig, nf, false), at, to: toWorldAxes(host, fig, [mouth[0] - pf[0], mouth[1] - pf[1], mouth[2] - pf[2]]) };
}

/** Whether figure part `name` is `anc` or hangs below it. */
function descends(fig: { parts: ReadonlyArray<{ name: string; parent?: string }> }, name: string, anc: string): boolean {
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  for (let p = byName.get(name), n = 0; p && n < 32; p = p.parent ? byName.get(p.parent) : undefined, n++) if (p.name === anc) return true;
  return false;
}

/** How a creature voices it. */
const voice = (e: Entity): 'person' | 'creature' => (PEOPLE.has(e.kind) ? 'person' : 'creature');

/** The process a host applies to what is inside it, from what it emits there (a microwave's waves, a fridge's cold). */
export function processOf(engine: Engine, host: Entity): Process | null {
  for (const em of entityProps(host)?.emits ?? []) {
    if (em.at !== '@inside') continue;
    if (em.event === 'radiate' || em.event === 'heat' || em.event === 'cold') return em.event;
  }
  return null;
}

interface Held {
  host: string;
  /** Who put it in or last shut it: "player" or an id. */
  by?: string;
  /** Since when the opening has been open (null: shut). */
  openSince: number | null;
  /** Since when it has been creeping to the opening (null: not trying). */
  crawl: number | null;
  /** It is through and hopping out (the escape script runs). */
  out: number | null;
  nextPanic: number;
  beats: number;
  /** The shut-in was remembered for this spell. */
  logged: boolean;
}

export class Containment {
  private readonly held = new Map<string, Held>();
  /** Who last put a living thing into, or shut, each host. */
  private readonly shutBy = new Map<string, string>();

  constructor(private readonly engine: Engine) {}

  /** Engine events: who put it in, who shut the door, and what the host did to it. */
  observe(ev: EngineEvent): void {
    const engine = this.engine;
    if (ev.type === 'attach') {
      const e = engine.world.get(ev.id);
      if (!e || !LIVING.has(e.kind)) return;
      const who = engine.memory.whoOf(ev.cause, e.id);
      if (who) this.shutBy.set(ev.to, who);
      return;
    }
    if (ev.type !== 'stateChange') return;
    if (ev.value === false && ev.key.startsWith('op_')) {
      const who = engine.memory.whoOf(ev.cause, ev.id);
      if (who) this.shutBy.set(ev.id, who);
      return;
    }
    // a lasting state its host's process left on it (frazzled in the microwave, shivering in the fridge)
    const h = ev.value === true ? this.held.get(ev.id) : undefined;
    const e = h ? engine.world.get(ev.id) : undefined;
    const host = h ? engine.world.get(h.host) : undefined;
    if (!h || !e || !host) return;
    const proc = processOf(engine, host);
    const t: Treatment | undefined = proc ? PROCESS_TABLE[proc][contentClass(engine.props(e))] : undefined;
    // (once, on the first of the states it ends in)
    if (!t?.remember || !t.result?.states || Object.keys(t.result.states)[0] !== ev.key) return;
    engine.memory.happened(e, t.remember, h.by, { item: host.id });
  }

  /** One fixed step: every living thing in a box, in id order. */
  tick(): void {
    const engine = this.engine;
    const now = engine.time;
    const seen = new Set<string>();
    const list: Entity[] = [];
    for (const e of engine.world.entities.values()) if (e.parent && LIVING.has(e.kind)) list.push(e);
    list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const e of list) {
      const c = containerOf(engine, e);
      if (!c || !awakeBody(engine, e)) continue;
      seen.add(e.id);
      let h = this.held.get(e.id);
      if (!h || h.host !== c.host.id) {
        h = { host: c.host.id, by: this.shutBy.get(c.host.id), openSince: null, crawl: null, out: null, nextPanic: now + 0.5, beats: 0, logged: false };
        this.held.set(e.id, h);
        // the moment it is put in, it knows where it is
        this.beat(e, [{ op: 'set', id: e.id, expression: 'scared' }]);
      }
      h.by = this.shutBy.get(c.host.id) ?? h.by;
      if (!c.open) {
        h.openSince = null;
        if (h.crawl !== null || h.out !== null) {
          // shut in time: pulled back in, and it goes on panicking
          e.pos = [0, 0, 0];
          h.crawl = null;
          h.out = null;
          this.beat(e, [{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'shake', times: 2 }, { op: 'say', id: e.id, text: FAIL_LINE[voice(e)], dur: 1.6 }] }]);
          h.nextPanic = now + PANIC_S;
        }
        if (!h.logged) {
          h.logged = true;
          engine.memory.happened(e, 'shut_in', h.by, { item: c.host.id });
        }
        if (now >= h.nextPanic) {
          h.nextPanic = now + PANIC_S;
          const lines = PANIC_LINES[voice(e)];
          const line = lines[h.beats++ % lines.length];
          this.beat(e, [{ op: 'par', do: [{ op: 'anim', id: e.id, name: 'shake', times: 3 }, { op: 'set', id: e.id, expression: 'scared' }, { op: 'say', id: e.id, text: line, dur: 1.8 }] }]);
        }
        continue;
      }
      h.logged = false;
      h.openSince ??= now;
      if (h.out !== null) {
        // the hop out did not start (something held it): it tries again
        if (now - h.out > 1) {
          h.out = null;
          h.crawl = null;
          e.pos = [0, 0, 0];
          h.openSince = now;
        }
        continue;
      }
      if (h.crawl === null) {
        if (now - h.openSince < ESCAPE_DELAY_S || this.busy(e.id)) continue;
        h.crawl = now;
        this.beat(e, [{ op: 'par', do: [{ op: 'set', id: e.id, expression: 'scared' }, { op: 'say', id: e.id, text: BREAK_LINE[voice(e)], dur: 1.4 }] }]);
      }
      // creeping to the mouth of the opening, along its outward normal (world axes, from the anchor)
      const way = opening(engine, c.host, c.anchor);
      const k = Math.min(1, (now - h.crawl) / CRAWL_S);
      e.pos = [way.to[0] * k, way.to[1] * k, way.to[2] * k];
      if (k < 1) continue;
      h.out = now;
      this.escape(e, c.host, way, h.by);
    }
    for (const id of [...this.held.keys()]) if (!seen.has(id)) this.held.delete(id);
  }

  /** Whether a command (not idle life or a rule) is moving it now: being taken out, say. */
  private busy(id: string): boolean {
    const by = this.engine.scheduler.claimant(id, 'xz');
    return by !== undefined && !by.startsWith('idle_') && !by.startsWith('rule_');
  }

  private beat(e: Entity, steps: ResolvedStep[]): void {
    const engine = this.engine;
    engine.withCause({ actor: e.id, verb: 'shut_in' }, () => engine.run(steps, `rule_contain_${engine.nextKey()}`, engine.cause()));
  }

  /** Out past the mouth (level with it, so it clears the rim), down, and away from whoever shut it in. */
  private escape(e: Entity, host: Entity, way: { n: Vec3; at: Vec3; to: Vec3 }, by: string | undefined): void {
    const engine = this.engine;
    const w = engine.world;
    const hp = w.worldPos(host);
    const me = w.worldPos(e);
    const r = footprintRadius(e);
    // out the way the opening faces; over the rim of a lid, on the side away from whoever shut it in
    let dx = way.n[0];
    let dz = way.n[2];
    const them = by === 'player' ? w.player.pos : by && w.get(by) ? w.worldPos(w.get(by)!) : undefined;
    if (Math.hypot(dx, dz) < 0.3) {
      const ax = them ? hp[0] - them[0] : 0;
      const az = them ? hp[2] - them[2] : 1;
      const l = Math.hypot(ax, az) || 1;
      dx = ax / l;
      dz = az / l;
    } else {
      const l = Math.hypot(dx, dz);
      dx /= l;
      dz /= l;
    }
    const out = footprintRadius(host) + r + 0.15;
    const ox = hp[0] + dx * out;
    const oz = hp[2] + dz * out;
    // then away from them (or straight on, away from the box)
    let fx = dx;
    let fz = dz;
    if (them) {
      const ax = ox - them[0];
      const az = oz - them[2];
      const l = Math.hypot(ax, az);
      if (l > 1e-3) {
        fx = ax / l;
        fz = az / l;
      }
    }
    const tx = ox + fx * 5;
    const tz = oz + fz * 5;
    const steps = [
      { op: 'move', id: e.id, to: { rel: 'away', of: host.id, height: 'low' }, dest: [ox, me[1], oz], style: 'hop', speed: 'run' },
      { op: 'drop', id: e.id },
      { op: 'par', do: [{ op: 'set', id: e.id, expression: 'angry' }, { op: 'say', id: e.id, text: FREE_LINE[voice(e)], dur: 1.8 }] },
      { op: 'move', id: e.id, to: { rel: 'away', of: host.id, height: 'ground' }, dest: [tx, w.ground(tx, tz), tz], speed: 'run' },
    ] as unknown as ResolvedStep[];
    engine.withCause({ actor: e.id, verb: 'escape' }, () => engine.run(steps, `rule_escape_${engine.nextKey()}`, engine.cause()));
  }
}
