/**
 * The kernel (design §2.3): heat, water and cold, 10 times a second, every third fixed logic step, over the active
 * things only (non-zero temperature or wetness, burning, or inside a source's reach this tick), in sorted id order.
 *
 * Each tick:
 * 1. **Sources.** Props emitters whose `when` holds (the toaster's slots while its lever is down, a lit candle's
 *    flame, a puddle's water), timed emitters from `emit` steps, every burning thing (600 °C, reaching
 *    0.5 + 0.5 × its largest extent past its edge) and the water of `water_spray` and `rain` effects (2.5 m and 5 m).
 * 2. **Exchange.** Contact heat (a thing in a source's slot, inside it, or resting on a burning thing) pulls its
 *    temperature toward the source's at 1/s; air heat, inside a source's reach, at 0.15/s × a linear falloff; with
 *    neither, a thing cools toward its resting temperature at its size's rate. Wetness rises 1/s × power in water
 *    and dries at 0.05/s. A source never heats itself.
 * 3. **Reactions.** The rows of reactions.ts, each at most once per 0.5 s per thing.
 * 4. **Quantise** every meter to 1/4096 and drop the ones that are back at rest.
 *
 * Arithmetic is + − × ÷, √, min, max and floor only, and every loop runs in sorted id order, so every JS engine
 * gives the same bits and a replay the same digest. Spread costs grow with the number of burning things, not with
 * the world: a 2 m spatial hash finds what each source can reach. Fire has no cap; over the tick's budgets (pair
 * checks, transitions) work waits for the next tick, in round-robin order, and is never dropped.
 */
import type { Entity, Meter, SimMeters, Vec3 } from '../types';
import { METERS } from '../types';
import type { Engine, EngineEvent } from '../engine/index';
import type { Cause } from '../engine/codes';
import type { Emit, Props } from '../props/schema';
import { entityProps } from '../props/figureProps';
import { anchorsOf, type FigAnchor } from '../figure/anchors';
import { boxSize, restGeometry } from '../figure/kinds';
import { structureAnchors } from '../structure/anchors';
import { figureOfEntity, thingAnchorWorld } from '../engine/transform';
import { footprintRadius, renderHeight, renderWidth } from '../engine/sizing';
import { moverOf, moverOn } from '../engine/offers';
import { ALIVE_HEAT_K, AMBIENT_C, COOL_RATE, FLAME_C, FLAME_D0_MAX, FLAME_D0_MIN, FLAME_MIN_C, FLAME_RATE, FLAME_SEARCH, FLAME_WEAK, flameFalloff, has, heatOf, restTemp } from './materials';
import { ROWS, contained, reactsToHeat, type Outcomes, type RowCtx } from './reactions';
import { PLAYER_BODY } from '../engine/body';
import { PROCESS_TABLE, beatSteps, contentClass, electronic, treatment, watery, zapSteps } from './appliances';

/** Seconds per kernel tick. */
export const KERNEL_S = 0.1;
/** Contact heat's rate (1/s) and air heat's (1/s at the source's edge). */
const CONTACT_RATE = 1;
const AIR_RATE = 0.15;
const DRY_RATE = 0.05;
/** Spatial hash cell, metres. */
const CELL = 2;
/** Budgets per tick (§2.4): pair checks and transitions; work over them waits for the next tick. */
export const PAIR_BUDGET = 4000;
/** Past this many things burning the kernel steps at 5 Hz with twice the step and half the pair checks (§7.7's
 *  phone fallback). It is a rule of the world's state, not of the device, so every client steps the same way. */
export const BUSY_BURNING = 64;
export const TRANSITION_BUDGET = 24;
const ROW_COOLDOWN_S = 0.5;
/** Food and drink cool (and warm back up) this much slower than their size says, between 0 and 100 °C. */
const WATER_HOLD = 0.1;
/** How long a word swap may take to land before the kernel stops waiting for it. */
const SWAP_S = 1;
/** Water reaches this far from a spray or rain (horizontally: rain falls from a cloud above). */
const SPRAY_M = 2.5;
const RAIN_M = 5;
/** Water poured onto a thing (a watering can, a bucket tipped over it) wets it and what is this close beside it. */
const POUR_M = 0.4;
const Q = 4096;
const NONE: Entity[] = [];
/** A hash cell's key as one number (cells span ±2^20 m in x). */
const cellKey = (ix: number, iz: number) => (ix + 1048576) * 2097152 + (iz + 1048576);
const q = (v: number) => Math.round(v * Q) / Q;

/** A source of heat, cold or water this tick. */
interface Source {
  id: string;
  /** `radiate`: a microwave's waves (sim/appliances.ts), on what is inside only. */
  kind: 'heat' | 'wet' | 'radiate';
  /** °C for heat (cold is heat toward a low temperature). */
  temp: number;
  power: number;
  /** Things that touch it: they get contact heat (or water). */
  contact: Entity[];
  /** Air reach past its edge, metres; 0 = contact only. */
  reach: number;
  /** Where it is: its centre, footprint radius and vertical span. */
  at: Geo;
  /** Water reaches flat (rain from above); heat measures in 3D. */
  flat: boolean;
  /** A directed delivery (a slot heating what is in it): no reacting row means `inert`. */
  directed: boolean;
  /** It reaches its own thing too: water thrown at a burning house wets the house. Heat never does. */
  self?: boolean;
  /** Ground water (a puddle) wets what stands in it, never a building beside it. */
  low?: boolean;
  /** A flame (materials.ts FLAME_MIN_C): heat from this point, falling off over its size d0 (flameFalloff). */
  point?: { x: number; y: number; z: number; d0: number };
  cause: Cause;
}

interface Geo {
  x: number;
  z: number;
  y0: number;
  y1: number;
  r: number;
}

/** A thing's exchange this tick. */
interface Take {
  rate: number;
  rateT: number;
  contact: number | null;
  wet: number;
  /** The source whose cause its transitions carry, and a directed source heating it, if any. */
  cause: Cause | null;
  directed: Source | null;
  /** The heat source that reaches it most, and how much (degrees above the air): what a living thing flees. */
  hot: string | null;
  hotHeat: number;
  /** Who threw the first water on it this tick: a fire put out is theirs. */
  wetCause: Cause | null;
  /** A microwave's waves on it (their power). */
  rad: number;
}

/** Timed water from effects (a spray from a bucket, rain from a cloud). */
interface Water {
  id?: string;
  pos?: Vec3;
  reach: number;
  until: number;
  cause: Cause;
}

export class Kernel {
  private acc = 0;
  /** Where the next tick's pair checks start, so sources over the budget go first next time. */
  private rr = 0;
  private readonly cooldown = new Map<string, number>();
  /** Directed-heat episodes under way, `${thing}|${source}`: whether the thing could react when it began. A
   *  thing that could (a slice of bread) stays put even once it has become something that cannot (burnt toast);
   *  the episode ends when the heat stops. */
  private readonly episodes = new Map<string, boolean>();
  /** Word swaps under way (a `set` takes a moment to pop), so a row does not ask twice: the word asked for and
   *  when, from what. A swap that never lands (its script cancelled by a newer command) is asked again after a
   *  second, once, while the thing is still what it was; then dropped. */
  private readonly swapping = new Map<string, { word: string; from: string; since: number; again?: boolean }>();
  /** The world's load count at the last tick: a reload (undo, a conflict, a reset) forgets everything under way. */
  private seenLoads = -1;
  private readonly water: Water[] = [];
  /** What set each burning thing alight: its fire's transitions carry it. */
  private readonly fireCause = new Map<string, Cause>();
  private readonly propsByWord = new Map<string, Props | null>();
  /** Live-slot zaps waiting to land on their victim. */
  private readonly zaps: Array<{ id: string; person: boolean; at: number }> = [];
  /** The last tick's cost, for the phone check: milliseconds, and how many things it touched. */
  lastMs = 0;
  lastActive = 0;
  /** This tick's step, seconds: KERNEL_S, or twice that while the world is busy burning. */
  dt = KERNEL_S;
  /** Things burning at the last tick. */
  burning = 0;
  /** Ticks run. */
  ticks = 0;

  constructor(private readonly engine: Engine) {
    engine.on((ev) => this.onEvent(ev));
    // every thing's props are read each tick (who emits, who burns): work them out now, while the world loads,
    // rather than in the first tick (about 0.1 s for the demo world's hundred things, cold)
    for (const e of engine.world.list()) this.props(e);
  }

  /** a new world was loaded: forget what the last one was doing (run before an event is recorded, too, so water
   * poured between a load and the kernel's first tick of it is not thrown away) */
  private syncLoad(): void {
    if (this.engine.world.loads === this.seenLoads) return;
    this.seenLoads = this.engine.world.loads;
    this.swapping.clear();
    this.fireCause.clear();
    this.episodes.clear();
    this.cooldown.clear();
    this.water.length = 0;
    this.zaps.length = 0;
  }

  private onEvent(ev: EngineEvent): void {
    this.syncLoad();
    if (ev.type === 'effect' && (ev.name === 'water_spray' || ev.name === 'rain' || ev.name === 'pour')) {
      this.water.push({ ...(ev.id ? { id: ev.id } : {}), ...(ev.pos ? { pos: [...ev.pos] as Vec3 } : {}), reach: ev.name === 'rain' ? RAIN_M : ev.name === 'pour' ? POUR_M : SPRAY_M, until: this.engine.time + (ev.dur ?? 2), cause: ev.cause });
    }
    if (ev.type === 'morph' && this.swapping.get(ev.id)?.word === ev.word) this.swapping.delete(ev.id);
    // a fire put out (by water, a command or its fuel running out) forgets what lit it: the next one has its own cause
    if (ev.type === 'stateChange' && ev.key === 'on_fire' && ev.value === false) this.fireCause.delete(ev.id);
    if (ev.type === 'remove') {
      this.fireCause.delete(ev.id);
      this.swapping.delete(ev.id);
    }
  }

  /** Logic time passes: run every whole kernel tick it makes room for. */
  update(dt: number): void {
    this.acc += dt;
    while (this.acc >= this.dt - 1e-9) {
      this.acc -= this.dt;
      this.tick();
      this.dt = this.burning > BUSY_BURNING ? 2 * KERNEL_S : KERNEL_S;
    }
  }

  private props(e: Entity): Props | null {
    if (e.structure) return entityProps(e);
    let p = this.propsByWord.get(e.word);
    if (p === undefined) {
      p = entityProps(e);
      this.propsByWord.set(e.word, p);
    }
    return p;
  }

  private geo(e: Entity): Geo {
    const w = this.engine.world;
    const p = w.worldPos(e);
    const h = e.structure ? e.structure.bounds.h * e.scale : renderHeight(e);
    // a structure's footprint as a circle of its mean half-width (a corner-to-corner circle would reach a metre
    // past a house's walls)
    const r = e.structure ? ((e.structure.bounds.w + e.structure.bounds.d) / 4) * e.scale : footprintRadius(e);
    return { x: p[0], z: p[2], y0: p[1], y1: p[1] + h, r };
  }

  /** Largest extent, metres. */
  private size(e: Entity): number {
    if (e.structure) return Math.max(e.structure.bounds.w, e.structure.bounds.h, e.structure.bounds.d) * e.scale;
    return Math.max(renderHeight(e), renderWidth(e));
  }

  /** Seconds it burns: its material's time, longer for big things (a house burns for minutes, a chair for 20 s). */
  private burnS(e: Entity, p: Props | null): number {
    const base = p ? heatOf(p).burnS : 10;
    return base * Math.max(1, this.size(e));
  }

  /** The anchors an emitter's `at` names (by type, `@slot`, or `@slot:l`), on a figure or a structure. */
  private anchorsAt(e: Entity, at: string): FigAnchor[] {
    const list = e.structure ? structureAnchors(e.structure).list : (() => {
      const fig = figureOfEntity(e);
      return fig ? anchorsOf(fig).list : [];
    })();
    const m = /^@([a-z]+)(?::([lrc]))?$/.exec(at);
    if (!m) return [];
    return list.filter((a) => a.type === m[1] && (!m[2] || a.side === m[2]));
  }

  /** Whether an emitter's `when` holds: a state key, or an anchor type whose mover is on. */
  private holds(e: Entity, when: string | undefined): boolean {
    if (!when) return true;
    if (!when.startsWith('@')) return e.state[when] === true;
    const fig = e.structure ? null : figureOfEntity(e);
    return this.anchorsAt(e, when).some((a) => moverOn(e, moverOf(e, fig, a)));
  }

  /** Which of a thing's children sit at these anchors (slot contents, things inside). */
  private at(children: Entity[], anchors: FigAnchor[]): Entity[] {
    if (!children.length || !anchors.length) return NONE;
    const names = new Set(anchors.map((a) => `@${a.name}`));
    return children.filter((c) => !!c.anchor && names.has(c.anchor));
  }

  private reachOf(e: Entity, em: Emit, anchors: FigAnchor[]): number {
    if (em.radius) {
      const u = em.radius.u;
      const h = e.structure ? e.structure.bounds.h * e.scale : renderHeight(e);
      const s = this.size(e);
      return em.radius.v * (u === 'm' ? 1 : u === 'h' ? h : s);
    }
    let most = 0;
    for (const a of anchors) if (a.ext) most = Math.max(most, a.ext[0], a.ext[1], a.ext[2]);
    return most * e.scale;
  }

  /** Where a flame thing's flames are (its emit anchors, in the world, as it is drawn: turned in a hand) and how big
   *  each is (half its flame part's largest extent). Up to 8; with no anchor, the top of the thing. */
  private flamePoints(e: Entity, anchors: FigAnchor[]): Array<{ x: number; y: number; z: number; d0: number }> {
    const w = this.engine.world;
    const p = w.worldPos(e);
    const fig = e.structure ? null : figureOfEntity(e);
    const out: Array<{ x: number; y: number; z: number; d0: number }> = [];
    if (fig && anchors.length) {
      const g = restGeometry(fig);
      for (const a of anchors.slice(0, 8)) {
        const at = thingAnchorWorld(e, fig, a, (id) => w.get(id)).at;
        const b = a.on ? g.world.get(a.on) : undefined;
        const s = b ? boxSize(b) : [0, 0, 0];
        const d0 = Math.min(FLAME_D0_MAX, Math.max(FLAME_D0_MIN, 0.5 * Math.max(s[0], s[1], s[2]) * e.scale));
        out.push({ x: p[0] + at[0], y: p[1] + at[1], z: p[2] + at[2], d0 });
      }
      return out;
    }
    const g = this.geo(e);
    return [{ x: g.x, y: g.y1, z: g.z, d0: Math.min(FLAME_D0_MAX, Math.max(FLAME_D0_MIN, 0.25 * this.size(e))) }];
  }

  /** Whether a thing's flame (a light mover on a flame part: a candle's, a torch's, a lighter's) shows; null when it
   *  has no such flame. */
  private flameLight(e: Entity): boolean | null {
    const fig = e.structure ? null : figureOfEntity(e);
    if (!fig) return null;
    const a = anchorsOf(fig).list.find((x) => x.type === 'light' && x.kind === 'flame');
    return a ? moverOn(e, moverOf(e, fig, a)) : null;
  }

  /** A thing that makes a flame (its props emit flame heat): whether it is lit now; null for anything else. */
  private flameState(e: Entity, p: Props | null): 'lit' | 'out' | null {
    const em = p?.emits?.find((x) => x.event === 'heat' && (x.temp ?? FLAME_C) >= FLAME_MIN_C && x.at !== '@slot');
    if (!em) return null;
    return this.holds(e, em.when) ? 'lit' : 'out';
  }

  /** What a thing is held, carried or stood in by (its parent chain, short of a building): a flame does not heat its
   *  holder (the hand, the person, the candlestick, the table it stands on, the lantern's box). */
  private holders(id: string): string[] {
    const w = this.engine.world;
    const out: string[] = [];
    let e = w.get(id);
    for (let depth = 0; depth < 6 && e?.parent; depth++) {
      const p = w.get(e.parent);
      if (!p) break;
      // (a building is heated from inside by distance to its walls instead: flameTo)
      if (!p.structure) out.push(p.id);
      e = p;
    }
    return out;
  }

  /** A flame's heat on one thing: by the distance from the flame to its nearest surface (its footprint circle and
   *  height; from inside a building, to its walls), through flameFalloff. Too weak to count, nothing. */
  private flameTo(s: Source, e: Entity, x: number, z: number, y0: number, y1: number, r: number, take: (id: string) => Take): void {
    const pt = s.point!;
    const dx = x - pt.x, dz = z - pt.z;
    const c = Math.sqrt(dx * dx + dz * dz);
    // a flame inside a building's footprint heats its nearest wall; inside anything else's, it is in it
    const flat = c >= r ? c - r : e.structure ? r - c : 0;
    const dy = Math.max(0, y0 - pt.y, pt.y - y1);
    const d = Math.sqrt(flat * flat + dy * dy);
    const f = flameFalloff(d, pt.d0);
    if (f < FLAME_WEAK) return;
    const p = this.props(e);
    const k = FLAME_RATE[p?.size ?? 'medium'] * s.power * f;
    const T = AMBIENT_C + (s.temp - AMBIENT_C) * f;
    const t = take(e.id);
    t.rate += k;
    t.rateT += k * T;
    t.cause ??= s.cause;
    // in the flame itself: it touches it (a slice held in it browns, a chair leg smoulders)
    if (f >= 0.5 && (t.contact === null || T > t.contact)) {
      t.contact = T;
      t.cause = s.cause;
    }
    if (T - AMBIENT_C > t.hotHeat) {
      t.hotHeat = T - AMBIENT_C;
      t.hot = s.id;
    }
  }

  private tick(): void {
    const engine = this.engine;
    const world = engine.world;
    if (world.rules.kernel === false) return;
    this.ticks++;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const now = engine.time;
    this.syncLoad();
    for (let i = this.water.length - 1; i >= 0; i--) if (this.water[i].until < now) this.water.splice(i, 1);
    for (const [id, sw] of this.swapping) {
      if (now - sw.since <= SWAP_S) continue;
      const e = world.get(id);
      const res = !sw.again && e && e.word === sw.from ? engine.resolveWord(sw.word) : null;
      if (!res) {
        this.swapping.delete(id);
        continue;
      }
      this.swapping.set(id, { ...sw, since: now, again: true });
      engine.run([{ op: 'set', id, word: sw.word, res }], `rule_become_${engine.nextKey()}`, this.fireCause.get(id) ?? { actor: id, verb: 'heat' });
    }

    // 1. sources, and the things already active, in sorted id order (the world keeps them in the order they came,
    // which differs between a client that saw them spawn and one that loaded them: sort, so both agree)
    const all = world.list().filter((e) => !e.local && !e.hidden);
    all.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const kids = new Map<string, Entity[]>();
    for (const e of all) {
      if (!e.parent) continue;
      const list = kids.get(e.parent);
      if (list) list.push(e);
      else kids.set(e.parent, [e]);
    }
    const childrenOf = (id: string) => kids.get(id) ?? NONE;
    this.liveSlots(all);
    const sources: Source[] = [];
    const active = new Set<string>();
    const spread = world.rules.fireSpread !== false;
    let burning = 0;
    const houses: Array<{ id: string; g: Geo }> = [];
    for (const e of all) {
      const p = this.props(e);
      const m = e.sim;
      // a candle or a lantern is lit when its flame shows, and out when it does not: one notion of lit
      if (contained(e, p)) {
        const fl = this.flameLight(e);
        if (fl !== null) {
          if (fl && e.state.on_fire !== true && e.state.spent !== true && (m?.wet ?? 0) < 0.5) this.setState(e, 'on_fire', true);
          else if (!fl && e.state.on_fire === true) this.setState(e, 'on_fire', false);
        }
      }
      if (m && (m.temp !== undefined || m.wet !== undefined || m.dose !== undefined || m.chill !== undefined)) active.add(e.id);
      if (e.state.on_fire === true) {
        active.add(e.id);
        burning++;
      }
      if (p?.emits)
        for (const em of p.emits) {
          if (em.event !== 'heat' && em.event !== 'cold' && em.event !== 'wet' && em.event !== 'radiate') continue;
          if (!this.holds(e, em.when)) continue;
          const anchors = this.anchorsAt(e, em.at);
          if (em.event === 'radiate') {
            // waves reach only what is inside
            sources.push({ id: e.id, kind: 'radiate', temp: AMBIENT_C, power: em.power ?? 1, contact: this.at(childrenOf(e.id), anchors), reach: 0, at: { ...this.geo(e), r: 0 }, flat: false, directed: false, cause: this.fireCause.get(e.id) ?? { actor: e.id, verb: 'radiate' } });
            continue;
          }
          const wet = em.event === 'wet';
          const temp = em.temp ?? (em.event === 'cold' ? 0 : FLAME_C);
          if (em.event === 'heat' && temp >= FLAME_MIN_C && !anchors.some((x) => x.type === 'slot')) {
            // a flame heats from the flame itself, wherever the thing is (in a hand, on a table, carried)
            for (const pt of this.flamePoints(e, anchors))
              sources.push({ id: e.id, kind: 'heat', temp, power: em.power ?? 1, contact: NONE, reach: pt.d0 * FLAME_SEARCH, at: { x: pt.x, z: pt.z, y0: pt.y, y1: pt.y, r: 0 }, flat: false, directed: false, point: pt, cause: this.fireCause.get(e.id) ?? { actor: e.id, verb: em.event } });
            continue;
          }
          sources.push({
            id: e.id,
            kind: wet ? 'wet' : 'heat',
            temp: em.temp ?? (em.event === 'cold' ? 0 : FLAME_C),
            power: em.power ?? 1,
            contact: this.at(childrenOf(e.id), anchors),
            reach: wet ? Math.max(0.3, this.reachOf(e, em, anchors)) : this.reachOf(e, em, anchors),
            // an emitter's air reaches from its middle, not its edge: a toaster warms what is in its slots, not
            // the bench around it
            at: { ...this.geo(e), r: 0 },
            flat: wet,
            ...(wet ? { low: true } : {}),
            directed: em.event === 'heat' && anchors.some((x) => x.type === 'slot'),
            cause: this.fireCause.get(e.id) ?? { actor: e.id, verb: em.event },
          });
        }
      if (e.state.on_fire === true && e.structure) houses.push({ id: e.id, g: this.geo(e) });
      if (e.state.on_fire === true && spread && !contained(e, p)) {
        sources.push({
          id: e.id,
          kind: 'heat',
          temp: FLAME_C,
          power: 1,
          contact: childrenOf(e.id),
          reach: 0.5 + 0.5 * this.size(e),
          at: this.geo(e),
          flat: false,
          directed: false,
          cause: this.fireCause.get(e.id) ?? { actor: e.id, verb: 'burn' },
        });
      }
      // persistent rain on a thing (a rain cloud) waters what is under it
      if (e.effects.length && e.effects.includes('rain')) sources.push({ id: e.id, kind: 'wet', temp: 0, power: 1, contact: NONE, reach: RAIN_M, at: this.geo(e), flat: true, directed: false, cause: { actor: e.id, verb: 'rain' } });
    }
    for (const rec of engine.emitters) {
      const e = world.get(rec.id);
      if (!e || rec.until < now || (rec.event !== 'heat' && rec.event !== 'cold' && rec.event !== 'wet' && rec.event !== 'radiate')) continue;
      const fig = rec.at ? figureOfEntity(e) : null;
      const one = fig ? anchorsOf(fig).list.find((x) => x.name === rec.at) : undefined;
      if (rec.event === 'radiate') {
        sources.push({ id: e.id, kind: 'radiate', temp: AMBIENT_C, power: rec.power ?? 1, contact: this.at(childrenOf(e.id), one ? [one] : this.anchorsAt(e, '@inside')), reach: 0, at: { ...this.geo(e), r: 0 }, flat: false, directed: false, cause: rec.cause });
        continue;
      }
      sources.push({
        id: e.id,
        kind: rec.event === 'wet' ? 'wet' : 'heat',
        temp: rec.temp ?? (rec.event === 'cold' ? 0 : FLAME_C),
        power: rec.power ?? 1,
        contact: this.at(childrenOf(e.id), one ? [one] : []),
        reach: 0.5 + 0.5 * this.size(e),
        at: this.geo(e),
        flat: rec.event === 'wet',
        directed: false,
        cause: rec.cause,
      });
    }
    for (const w of this.water) {
      const e = w.id ? world.get(w.id) : undefined;
      const at: Geo | null = e ? this.geo(e) : w.pos ? { x: w.pos[0], z: w.pos[2], y0: w.pos[1], y1: w.pos[1], r: 0 } : null;
      if (!at) continue;
      sources.push({ id: e?.id ?? '', kind: 'wet', temp: 0, power: 1, contact: NONE, reach: w.reach, at, flat: true, directed: false, self: true, cause: w.cause });
    }

    this.burning = burning;
    // 2. exchange
    const takes = new Map<string, Take>();
    const take = (id: string): Take => {
      let t = takes.get(id);
      if (!t) {
        t = { rate: 0, rateT: 0, contact: null, wet: 0, cause: null, directed: null, hot: null, hotHeat: 0, wetCause: null, rad: 0 };
        takes.set(id, t);
      }
      return t;
    };
    // the spatial hash, built at most once a tick and only when some source reaches through the air: cells keyed
    // by number, things by their index in `all`, and a stamp per thing so each source meets each thing once
    const N = all.length;
    let hash: Map<number, number[]> | null = null;
    let gx: Float64Array, gz: Float64Array, gy0: Float64Array, gy1: Float64Array, gr: Float64Array;
    const stamp = new Int32Array(N);
    const index = new Map<string, number>();
    const buildHash = () => {
      gx = new Float64Array(N);
      gz = new Float64Array(N);
      gy0 = new Float64Array(N);
      gy1 = new Float64Array(N);
      gr = new Float64Array(N);
      const h = new Map<number, number[]>();
      for (let i = 0; i < N; i++) {
        const e = all[i];
        index.set(e.id, i);
        const g = this.geo(e);
        gx[i] = g.x;
        gz[i] = g.z;
        gy0[i] = g.y0;
        gy1[i] = g.y1;
        gr[i] = g.r;
        const r = Math.min(g.r, 20);
        const x1 = Math.floor((g.x + r) / CELL), z1 = Math.floor((g.z + r) / CELL);
        for (let ix = Math.floor((g.x - r) / CELL); ix <= x1; ix++)
          for (let iz = Math.floor((g.z - r) / CELL); iz <= z1; iz++) {
            const k = cellKey(ix, iz);
            const list = h.get(k);
            if (list) list.push(i);
            else h.set(k, [i]);
          }
      }
      return h;
    };
    let pairs = 0;
    const n = sources.length;
    const start = n ? this.rr % n : 0;
    let done = 0;
    for (; done < n; done++) {
      const s = sources[(start + done) % n];
      if (pairs >= (this.dt > KERNEL_S ? PAIR_BUDGET / 2 : PAIR_BUDGET)) break;
      const mark = done + 1;
      for (const c of s.contact) {
        if (c.id === s.id) continue;
        pairs++;
        const t = take(c.id);
        active.add(c.id);
        if (s.kind === 'wet') {
          t.wet += s.power;
          t.wetCause ??= s.cause;
        } else if (s.kind === 'radiate') {
          // the waves work on it by what it is (appliances.ts); what holds water heats through
          t.rad += s.power;
          t.cause ??= s.cause;
          const heat = treatment('radiate', this.props(c))?.heat;
          if (heat !== undefined) {
            t.rate += CONTACT_RATE * s.power;
            t.rateT += CONTACT_RATE * s.power * heat;
            if (t.contact === null || heat > t.contact) t.contact = heat;
          }
        } else {
          t.rate += CONTACT_RATE * s.power;
          t.rateT += CONTACT_RATE * s.power * s.temp;
          if (t.contact === null || s.temp > t.contact) {
            t.contact = s.temp;
            t.cause = s.cause;
          }
          if (s.temp - AMBIENT_C > t.hotHeat) {
            t.hotHeat = s.temp - AMBIENT_C;
            t.hot = s.id;
          }
          if (s.directed) t.directed = s;
        }
      }
      if (s.reach <= 0) continue;
      hash ??= buildHash();
      for (const c of s.contact) {
        const i = index.get(c.id);
        if (i !== undefined) stamp[i] = mark;
      }
      if (!s.self) {
        const i = index.get(s.id);
        if (i !== undefined) stamp[i] = mark;
      }
      // what holds a flame (a hand, a person, a horse carrying it) is not heated by it
      if (s.point) for (const h of this.holders(s.id)) {
        const i = index.get(h);
        if (i !== undefined) stamp[i] = mark;
      }
      const R = s.reach + s.at.r;
      const x1 = Math.floor((s.at.x + R) / CELL), z1 = Math.floor((s.at.z + R) / CELL);
      for (let ix = Math.floor((s.at.x - R) / CELL); ix <= x1; ix++)
        for (let iz = Math.floor((s.at.z - R) / CELL); iz <= z1; iz++) {
          const list = hash.get(cellKey(ix, iz));
          if (!list) continue;
          for (const i of list) {
            if (stamp[i] === mark) continue;
            stamp[i] = mark;
            pairs++;
            if (s.low && all[i].structure) continue;
            if (s.point) {
              this.flameTo(s, all[i], gx![i], gz![i], gy0![i], gy1![i], gr![i], take);
              active.add(all[i].id);
              continue;
            }
            const dx = gx![i] - s.at.x, dz = gz![i] - s.at.z;
            const flat = Math.max(0, Math.sqrt(dx * dx + dz * dz) - s.at.r - gr![i]);
            const dy = s.flat ? 0 : Math.max(0, gy0![i] - s.at.y1, s.at.y0 - gy1![i]);
            const d = Math.sqrt(flat * flat + dy * dy);
            if (d > s.reach) continue;
            const id = all[i].id;
            const t = take(id);
            active.add(id);
            if (s.kind === 'wet') {
              t.wet += s.power;
              t.wetCause ??= s.cause;
              continue;
            }
            // air heat pulls toward a temperature that falls off with distance, so a thing at the edge of a
            // fire's reach warms a little and one beside it catches
            const f = 1 - d / s.reach;
            const k = AIR_RATE * s.power * f;
            t.rate += k;
            t.rateT += k * (AMBIENT_C + (s.temp - AMBIENT_C) * f);
            t.cause ??= s.cause;
            if ((s.temp - AMBIENT_C) * f > t.hotHeat && s.id) {
              t.hotHeat = (s.temp - AMBIENT_C) * f;
              t.hot = s.id;
            }
          }
        }
    }
    if (done < n) {
      engine.warn('BUDGET_REACTIONS', `kernel: ${n - done} of ${n} sources wait for the next tick (${pairs} pair checks)`);
      this.rr = (start + done) % n;
    } else this.rr = 0;

    // 3. meters and reactions, in sorted id order
    const ids = [...active].sort();
    const live = new Set<string>();
    let transitions = 0;
    let deferred = 0;
    const outcomes = this.outcomes();
    for (const id of ids) {
      const e = world.get(id);
      if (!e || e.local) continue;
      if (this.swapping.get(id)?.word === e.word) this.swapping.delete(id);
      const p = this.props(e);
      const rest = restTemp(p);
      const m: SimMeters = { ...(e.sim ?? {}) };
      const t = takes.get(id);
      let temp = m.temp ?? rest;
      const body = has(p, 'alive') ? ALIVE_HEAT_K : 1;
      if (t && t.rate > 0) {
        const k = Math.min(1, t.rate * body * this.dt);
        temp += k * (t.rateT / t.rate - temp);
      } else {
        const size = p?.size ?? 'medium';
        // (a body out of the heat sheds it at its size's rate: only taking heat in is slowed; food and drink between
        // freezing and the boil hold their heat, so a microwaved mug stays hot and a drink from the fridge cold for a
        // while)
        const hold = temp > 0 && temp <= 100 && watery(p) ? WATER_HOLD : 1;
        temp += Math.min(1, COOL_RATE[size] * hold * this.dt) * (rest - temp);
      }
      m.temp = temp;
      if (t && t.wet > 0) m.wet = Math.min(1, (m.wet ?? 0) + t.wet * this.dt);
      else if (m.wet !== undefined) m.wet = Math.max(0, m.wet - DRY_RATE * this.dt);
      // a slot heating something nothing reacts to: it hops back out, once an episode
      if (t?.directed) {
        const key = `${id}|${t.directed.id}`;
        live.add(key);
        if (!this.episodes.has(key)) {
          // a living thing never stays in to be cooked: it climbs straight back out (appliances.ts)
          const alive = contentClass(p) === 'alive';
          const reacts = !alive && reactsToHeat(p, t.directed.temp);
          this.episodes.set(key, reacts);
          if (alive) {
            const b = PROCESS_TABLE.heat.alive?.onset;
            engine.withCause(t.directed.cause, () => {
              engine.run(beatSteps(e.id, b) as unknown as Parameters<Engine['run']>[0], `rule_beat_${engine.nextKey()}`, engine.cause());
              this.hopOut(e, t.directed!.id);
            });
          } else if (!reacts && e.state.stuck !== true) engine.withCause(t.directed.cause, () => this.hopOut(e, t.directed!.id));
        }
      }

      const ctx: RowCtx = {
        e,
        p,
        m,
        temp,
        contact: t?.contact ?? null,
        dt: this.dt,
        burnS: this.burnS(e, p),
        host: e.parent ? (world.get(e.parent) ?? null) : null,
        hotFrom: t?.hot ?? null,
        inside: houses.length && has(p, 'alive') ? this.insideOf(e, houses) : null,
        flame: this.flameState(e, p),
        busy: () => {
          const by = engine.scheduler.claimant(id, 'xz');
          return by !== undefined && !by.startsWith('idle_');
        },
        rad: t?.rad ?? 0,
      };
      const cause = (e.state.on_fire === true ? this.fireCause.get(id) : undefined) ?? t?.cause ?? { actor: id, verb: 'heat' };
      for (const row of ROWS) {
        if (!row.requires(ctx)) continue;
        row.accrue?.(ctx);
        ctx.temp = ctx.m.temp ?? ctx.temp;
        if (!row.crossed(ctx)) continue;
        const key = `${id}:${row.id}`;
        if ((this.cooldown.get(key) ?? -1) > now) continue;
        if (this.swapping.has(id)) continue;
        if (transitions >= TRANSITION_BUDGET) {
          deferred++;
          continue;
        }
        transitions++;
        this.cooldown.set(key, now + ROW_COOLDOWN_S);
        engine.withCause(row.id === 'douse' ? (t?.wetCause ?? cause) : cause, () => row.fire(ctx, outcomes));
        if (row.id === 'ignite') this.fireCause.set(id, cause);
        ctx.temp = ctx.m.temp ?? ctx.temp;
        if (!world.has(id)) break;
      }
      if (!world.has(id)) continue;
      this.store(e, m, rest, !!t && t.rate > 0);
    }
    for (const k of [...this.episodes.keys()]) if (!live.has(k)) this.episodes.delete(k);
    if (deferred) engine.warn('BUDGET_REACTIONS', `kernel: ${deferred} reactions wait for the next tick (${TRANSITION_BUDGET} a tick)`);
    for (const [k, until] of this.cooldown) if (until <= now) this.cooldown.delete(k);
    this.lastActive = ids.length;
    this.lastMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
  }

  /** Write the meters back, quantised; drop the ones at rest. Outcome meters (brown, char, melt, frost, dmg) stay. */
  private store(e: Entity, m: SimMeters, rest: number, heated: boolean): void {
    const out: SimMeters = {};
    for (const k of METERS as readonly Meter[]) {
      const v = m[k];
      if (v === undefined) continue;
      // fuel and char creep up by a few ten-thousandths a tick (a slow candle, a big fire): they keep a finer grid,
      // or the rounding would eat the step
      const v2 = k === 'used' || k === 'char' ? Math.round(v * 1048576) / 1048576 : q(v);
      if (k === 'temp') {
        if (!heated && e.state.on_fire !== true && Math.abs(v2 - rest) < 0.5) continue;
      } else if (v2 <= 0) continue;
      out[k] = v2;
    }
    if (Object.keys(out).length) e.sim = out;
    else delete e.sim;
  }

  private setState(e: Entity, key: string, value: boolean): void {
    if (e.state[key] === value || (!value && e.state[key] === undefined)) return;
    e.state[key] = value;
    this.engine.emit({ type: 'stateChange', id: e.id, key, value });
  }

  private outcomes(): Outcomes {
    const engine = this.engine;
    return {
      state: (e, key, value) => this.setState(e, key, value),
      become: (e, word) => {
        if (e.word === word || this.swapping.get(e.id)?.word === word) return;
        const res = engine.resolveWord(word);
        if (!res) return;
        this.swapping.set(e.id, { word, from: e.word, since: engine.time });
        engine.run([{ op: 'set', id: e.id, word, res }], `rule_become_${engine.nextKey()}`, engine.cause());
      },
      effect: (e, name, dur) => engine.emit({ type: 'effect', key: `${name}:${e.id}:${engine.nextKey()}`, name, id: e.id, dur }),
      run: (e, steps) => {
        if (steps.length) engine.run(steps as unknown as Parameters<Engine['run']>[0], `rule_beat_${engine.nextKey()}`, engine.cause());
      },
      hopOut: (e) => {
        if (e.parent) this.hopOut(e, e.parent);
      },
      call: (e, verb) => {
        const prog = engine.programs.choose(engine, verb, { self: e.id });
        if (prog) engine.runProgram(prog, { self: e.id }, { cause: engine.cause() });
      },
      anim: (e, name) => engine.run([{ op: 'anim', id: e.id, name: name as 'fall_over' }], `rule_anim_${engine.nextKey()}`, engine.cause()),
      say: (e, text) => engine.run([{ op: 'say', id: e.id, text }], `rule_say_${engine.nextKey()}`, engine.cause()),
      face: (e, x) => engine.run([{ op: 'set', id: e.id, expression: x }], `rule_face_${engine.nextKey()}`, engine.cause()),
      flee: (e, from) =>
        engine.run(
          [{ op: 'move', id: e.id, to: { rel: 'away', of: from, from: e.id, dist: 'far', height: 'ground' }, speed: 'run' }],
          `rule_flee_${engine.nextKey()}`,
          engine.cause(),
        ),
      burnOut: (e) => this.burnOut(e),
      lightsOff: (e) => {
        const fig = e.structure ? null : figureOfEntity(e);
        for (const part of fig?.parts ?? []) if (part.mover?.kind === 'light') this.setState(e, `op_${part.name}`, false);
      },
      flameOn: (e) => {
        const fig = e.structure ? null : figureOfEntity(e);
        const a = fig ? anchorsOf(fig).list.find((x) => x.type === 'light' && x.kind === 'flame') : undefined;
        if (fig && a) this.setState(e, `op_${moverOf(e, fig, a).part}`, true);
        if (contained(e, this.props(e))) this.setState(e, 'on_fire', true);
      },
    };
  }

  /** A thing burnt through: what its props say it becomes (paper → ash, toast → burnt toast), else it fades away
   *  and leaves ash; a structure stays standing, charred black, and never burns again. */
  private burnOut(e: Entity): void {
    const engine = this.engine;
    const p = this.props(e);
    this.setState(e, 'burnt', true);
    this.setState(e, 'on_fire', false);
    this.fireCause.delete(e.id);
    const sim = (e.sim ??= {});
    sim.char = 1;
    sim.temp = Math.min(sim.temp ?? FLAME_C, 60);
    if (e.structure) {
      this.setState(e, 'burnt_out', true);
      return;
    }
    const to = p?.becomes?.burn;
    const res = to ? engine.resolveWord(to) : null;
    if (to && res) {
      engine.run([{ op: 'set', id: e.id, word: to, res }], `rule_become_${engine.nextKey()}`, engine.cause());
      this.swapping.set(e.id, { word: to, from: e.word, since: engine.time });
      return;
    }
    const ash = engine.resolveWord('ash');
    const steps = [{ op: 'remove' as const, id: e.id, how: 'fade' as const }];
    engine.run(
      ash && !e.parent ? [{ op: 'spawn', ref: 'ash', id: `${e.id}_ash`, word: 'ash', res: ash, at: { rel: 'near', of: e.id, dist: 'touch', height: 'ground' } }, ...steps] : steps,
      `rule_burnout_${engine.nextKey()}`,
      engine.cause(),
    );
  }

  /**
   * A live slot (process `shock`, appliances.ts): metal pushed into an electric thing's slot (a fork in a toaster)
   * zaps whoever is nearest, once per time it goes in: the person jolts, yelps and their hair stands on end, the
   * slot sparks and the metal comes out scorched. Out of the slot again, it can zap again.
   */
  private liveSlots(all: readonly Entity[]): void {
    const world = this.engine.world;
    for (let i = 0; i < this.zaps.length; i++) {
      const z = this.zaps[i];
      if (z.at > this.engine.time) continue;
      this.zaps.splice(i--, 1);
      const engine = this.engine;
      engine.withCause({ actor: z.id, verb: 'shock' }, () => {
        // the player has no body to jolt: they yelp (the narration line), and their first-person hands jolt (the
        // shake, played on them: engine/viewmodel.ts joltOf)
        if (z.id === 'player') {
          engine.emit({ type: 'say', text: 'BZZZT! Yeowch!', dur: 1.8 });
          engine.emit({ type: 'anim', id: 'player', name: 'shake', times: 3 });
        }
        else if (world.has(z.id)) engine.run(zapSteps(z.id, z.person) as unknown as Parameters<Engine['run']>[0], `rule_zap_${engine.nextKey()}`, engine.cause());
      });
    }
    for (const e of all) {
      const zapped = e.state.zapped === true;
      if (!e.parent && !zapped) continue;
      const host = e.parent ? world.get(e.parent) : undefined;
      const t = host && electronic(this.props(host)) && contentClass(this.props(e)) === 'metal' && e.anchor && host.state.broken !== true ? PROCESS_TABLE.shock.metal : undefined;
      const live = !!t && this.anchorsAt(host!, '@slot').some((a) => `@${a.name}` === e.anchor);
      if (live === zapped) continue;
      this.setState(e, 'zapped', live);
      if (!live || !t || !host) continue;
      const engine = this.engine;
      const victim = this.nearestBody(host, 1.6);
      // (the victim's jolt waits a tick: whoever pushed it in is still finishing doing so)
      if (victim) this.zaps.push({ ...victim, at: engine.time + KERNEL_S });
      engine.withCause({ actor: host.id, verb: 'shock' }, () => {
        engine.run(beatSteps(host.id, t.onset) as unknown as Parameters<Engine['run']>[0], `rule_zap_${engine.nextKey()}`, engine.cause());
        for (const [k, v] of Object.entries(t.result?.states ?? {})) this.setState(e, k, v);
        if (t.result?.char) (e.sim ??= {}).char = Math.max(e.sim?.char ?? 0, t.result.char);
        engine.run(beatSteps(e.id, t.result?.beat) as unknown as Parameters<Engine['run']>[0], `rule_zap_${engine.nextKey()}`, engine.cause());
      });
    }
  }

  /** The nearest person or animal (or the player) within `r` metres of a thing, and whether it has a face to pull. */
  private nearestBody(of: Entity, r: number): { id: string; person: boolean } | null {
    const world = this.engine.world;
    const at = world.worldPos(of);
    let best: { id: string; person: boolean } | null = null;
    let bd = r;
    const body = world.get(PLAYER_BODY);
    if (!body) {
      const p = world.player.pos;
      const d = Math.hypot(p[0] - at[0], p[2] - at[2]);
      if (d <= bd) {
        bd = d;
        best = { id: 'player', person: false };
      }
    }
    const list = world.list().filter((x) => !x.local && !x.hidden && x.id !== of.id && x.state.dead !== true && (x.kind === 'human' || x.kind === 'humanoid' || x.kind === 'animal' || x.id === PLAYER_BODY));
    list.sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const x of list) {
      const q = world.worldPos(x);
      const d = Math.hypot(q[0] - at[0], q[2] - at[2]);
      if (d < bd) {
        bd = d;
        // (the player's body, while a command gives them one, is the player)
        best = x.id === PLAYER_BODY ? { id: 'player', person: false } : { id: x.id, person: true };
      }
    }
    return best;
  }

  /** The burning building a thing stands inside, if any: within its footprint and below its roof. */
  private insideOf(e: Entity, houses: ReadonlyArray<{ id: string; g: Geo }>): string | null {
    const g = this.geo(e);
    for (const h of houses) if (Math.hypot(g.x - h.g.x, g.z - h.g.z) < h.g.r * 0.9 && g.y0 < h.g.y1) return h.id;
    return null;
  }

  /** `inert` (§2.4): a slot heated something no row reacts to, so it hops back out in front of its host. */
  private hopOut(e: Entity, host: string): void {
    const engine = this.engine;
    engine.run([{ op: 'move', id: e.id, to: { rel: 'front', of: host, dist: 'touch', height: 'ground' }, style: 'hop' }], `rule_inert_${engine.nextKey()}`, engine.cause());
  }
}
