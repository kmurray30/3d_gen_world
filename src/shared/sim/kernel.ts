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
import { structureAnchors } from '../structure/anchors';
import { figureOfEntity } from '../engine/transform';
import { footprintRadius, renderHeight, renderWidth } from '../engine/sizing';
import { moverOf, moverOn } from '../engine/offers';
import { AMBIENT_C, COOL_RATE, FLAME_C, heatOf, restTemp } from './materials';
import { ROWS, containedFlame, reactsToHeat, type Outcomes, type RowCtx } from './reactions';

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
export const TRANSITION_BUDGET = 24;
const ROW_COOLDOWN_S = 0.5;
/** Water reaches this far from a spray or rain (horizontally: rain falls from a cloud above). */
const SPRAY_M = 2.5;
const RAIN_M = 5;
const Q = 4096;
const q = (v: number) => Math.round(v * Q) / Q;

/** A source of heat, cold or water this tick. */
interface Source {
  id: string;
  kind: 'heat' | 'wet';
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
  /** Word swaps under way (a `set` takes a moment to pop), so a row does not ask twice. */
  private readonly swapping = new Map<string, string>();
  private readonly water: Water[] = [];
  /** What set each burning thing alight: its fire's transitions carry it. */
  private readonly fireCause = new Map<string, Cause>();
  private readonly propsByWord = new Map<string, Props | null>();
  /** The last tick's cost, for the phone check: milliseconds, and how many things it touched. */
  lastMs = 0;
  lastActive = 0;
  /** Ticks run. */
  ticks = 0;

  constructor(private readonly engine: Engine) {
    engine.on((ev) => this.onEvent(ev));
    // every thing's props are read each tick (who emits, who burns): work them out now, while the world loads,
    // rather than in the first tick (about 0.1 s for the demo world's hundred things, cold)
    for (const e of engine.world.list()) this.props(e);
  }

  private onEvent(ev: EngineEvent): void {
    if (ev.type === 'effect' && (ev.name === 'water_spray' || ev.name === 'rain')) {
      this.water.push({ ...(ev.id ? { id: ev.id } : {}), ...(ev.pos ? { pos: [...ev.pos] as Vec3 } : {}), reach: ev.name === 'rain' ? RAIN_M : SPRAY_M, until: this.engine.time + (ev.dur ?? 2), cause: ev.cause });
    }
    if (ev.type === 'morph' && this.swapping.get(ev.id) === ev.word) this.swapping.delete(ev.id);
    if (ev.type === 'remove') {
      this.fireCause.delete(ev.id);
      this.swapping.delete(ev.id);
    }
  }

  /** Logic time passes: run every whole kernel tick it makes room for. */
  update(dt: number): void {
    this.acc += dt;
    while (this.acc >= KERNEL_S - 1e-9) {
      this.acc -= KERNEL_S;
      this.tick();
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

  /** The children of a thing sitting at these anchors (slot contents, things inside). */
  private at(e: Entity, anchors: FigAnchor[]): Entity[] {
    const names = new Set(anchors.map((a) => `@${a.name}`));
    return this.engine.world.children(e.id).filter((c) => !!c.anchor && names.has(c.anchor) && !c.local);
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

  private tick(): void {
    const engine = this.engine;
    const world = engine.world;
    if (world.rules.kernel === false) return;
    this.ticks++;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const now = engine.time;
    for (let i = this.water.length - 1; i >= 0; i--) if (this.water[i].until < now) this.water.splice(i, 1);

    // 1. sources, and the things already active, in sorted id order (the world keeps its things in id order)
    const all = world.list().filter((e) => !e.local && !e.hidden);
    const sources: Source[] = [];
    const active = new Set<string>();
    const spread = world.rules.fireSpread !== false;
    for (const e of all) {
      const p = this.props(e);
      const m = e.sim;
      if (m && (m.temp !== undefined || m.wet !== undefined)) active.add(e.id);
      if (e.state.on_fire === true) active.add(e.id);
      for (const em of p?.emits ?? []) {
        if (em.event !== 'heat' && em.event !== 'cold' && em.event !== 'wet') continue;
        if (!this.holds(e, em.when)) continue;
        const anchors = this.anchorsAt(e, em.at);
        const wet = em.event === 'wet';
        sources.push({
          id: e.id,
          kind: wet ? 'wet' : 'heat',
          temp: em.temp ?? (em.event === 'cold' ? 0 : FLAME_C),
          power: em.power ?? 1,
          contact: this.at(e, anchors),
          reach: wet ? Math.max(0.3, this.reachOf(e, em, anchors)) : this.reachOf(e, em, anchors),
          // an emitter's air reaches from its middle, not its edge: a toaster warms what is in its slots, not
          // the bench around it
          at: { ...this.geo(e), r: 0 },
          flat: wet,
          directed: em.event === 'heat' && anchors.some((a) => a.type === 'slot'),
          cause: this.fireCause.get(e.id) ?? { actor: e.id, verb: em.event },
        });
      }
      if (e.state.on_fire === true && !containedFlame(p) && spread) {
        sources.push({
          id: e.id,
          kind: 'heat',
          temp: FLAME_C,
          power: 1,
          contact: world.children(e.id).filter((c) => !c.local),
          reach: 0.5 + 0.5 * this.size(e),
          at: this.geo(e),
          flat: false,
          directed: false,
          cause: this.fireCause.get(e.id) ?? { actor: e.id, verb: 'burn' },
        });
      }
    }
    for (const rec of engine.emitters) {
      const e = world.get(rec.id);
      if (!e || rec.until < now || (rec.event !== 'heat' && rec.event !== 'cold' && rec.event !== 'wet')) continue;
      const anchors = rec.at ? (() => {
        const fig = figureOfEntity(e);
        const a = fig ? anchorsOf(fig).list.find((x) => x.name === rec.at) : undefined;
        return a ? [a] : [];
      })() : [];
      sources.push({
        id: e.id,
        kind: rec.event === 'wet' ? 'wet' : 'heat',
        temp: rec.temp ?? (rec.event === 'cold' ? 0 : FLAME_C),
        power: rec.power ?? 1,
        contact: this.at(e, anchors),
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
      sources.push({ id: e?.id ?? '', kind: 'wet', temp: 0, power: 1, contact: [], reach: w.reach, at, flat: true, directed: false, self: true, cause: w.cause });
    }
    // persistent rain on a thing (a rain cloud) waters what is under it
    for (const e of all) if (e.effects.includes('rain')) sources.push({ id: e.id, kind: 'wet', temp: 0, power: 1, contact: [], reach: RAIN_M, at: this.geo(e), flat: true, directed: false, cause: { actor: e.id, verb: 'rain' } });

    // 2. exchange
    const takes = new Map<string, Take>();
    const take = (id: string): Take => {
      let t = takes.get(id);
      if (!t) {
        t = { rate: 0, rateT: 0, contact: null, wet: 0, cause: null, directed: null };
        takes.set(id, t);
      }
      return t;
    };
    let hash: Map<string, Entity[]> | null = null;
    const geos = new Map<string, Geo>();
    const geoOf = (e: Entity) => {
      let g = geos.get(e.id);
      if (!g) geos.set(e.id, (g = this.geo(e)));
      return g;
    };
    const buildHash = () => {
      const h = new Map<string, Entity[]>();
      for (const e of all) {
        const g = geoOf(e);
        const r = Math.min(g.r, 20);
        for (let ix = Math.floor((g.x - r) / CELL); ix <= Math.floor((g.x + r) / CELL); ix++)
          for (let iz = Math.floor((g.z - r) / CELL); iz <= Math.floor((g.z + r) / CELL); iz++) {
            const k = `${ix},${iz}`;
            const list = h.get(k);
            if (list) list.push(e);
            else h.set(k, [e]);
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
      if (pairs >= PAIR_BUDGET) break;
      for (const c of s.contact) {
        if (c.id === s.id) continue;
        pairs++;
        const t = take(c.id);
        active.add(c.id);
        if (s.kind === 'wet') t.wet += s.power;
        else {
          t.rate += CONTACT_RATE * s.power;
          t.rateT += CONTACT_RATE * s.power * s.temp;
          if (t.contact === null || s.temp > t.contact) {
            t.contact = s.temp;
            t.cause = s.cause;
          }
          if (s.directed) t.directed = s;
        }
      }
      if (s.reach <= 0) continue;
      hash ??= buildHash();
      const R = s.reach + s.at.r;
      const seen = new Set<string>(s.contact.map((c) => c.id));
      if (!s.self) seen.add(s.id);
      for (let ix = Math.floor((s.at.x - R) / CELL); ix <= Math.floor((s.at.x + R) / CELL); ix++)
        for (let iz = Math.floor((s.at.z - R) / CELL); iz <= Math.floor((s.at.z + R) / CELL); iz++) {
          const list = hash.get(`${ix},${iz}`);
          if (!list) continue;
          for (const e of list) {
            if (seen.has(e.id)) continue;
            seen.add(e.id);
            pairs++;
            const g = geoOf(e);
            const dx = g.x - s.at.x, dz = g.z - s.at.z;
            const flat = Math.max(0, Math.sqrt(dx * dx + dz * dz) - s.at.r - g.r);
            const dy = s.flat ? 0 : Math.max(0, g.y0 - s.at.y1, s.at.y0 - g.y1);
            const d = Math.sqrt(flat * flat + dy * dy);
            if (d > s.reach) continue;
            const t = take(e.id);
            active.add(e.id);
            if (s.kind === 'wet') {
              t.wet += s.power;
              continue;
            }
            // air heat pulls toward a temperature that falls off with distance, so a thing at the edge of a
            // fire's reach warms a little and one beside it catches
            const f = 1 - d / s.reach;
            const k = AIR_RATE * s.power * f;
            t.rate += k;
            t.rateT += k * (AMBIENT_C + (s.temp - AMBIENT_C) * f);
            t.cause ??= s.cause;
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
      if (this.swapping.get(id) === e.word) this.swapping.delete(id);
      const p = this.props(e);
      const rest = restTemp(p);
      const m: SimMeters = { ...(e.sim ?? {}) };
      const t = takes.get(id);
      let temp = m.temp ?? rest;
      if (t && t.rate > 0) {
        const k = Math.min(1, t.rate * KERNEL_S);
        temp += k * (t.rateT / t.rate - temp);
      } else {
        const size = p?.size ?? 'medium';
        temp += Math.min(1, COOL_RATE[size] * KERNEL_S) * (rest - temp);
      }
      m.temp = temp;
      if (t && t.wet > 0) m.wet = Math.min(1, (m.wet ?? 0) + t.wet * KERNEL_S);
      else if (m.wet !== undefined) m.wet = Math.max(0, m.wet - DRY_RATE * KERNEL_S);
      // a slot heating something nothing reacts to: it hops back out, once an episode
      if (t?.directed) {
        const key = `${id}|${t.directed.id}`;
        live.add(key);
        if (!this.episodes.has(key)) {
          const reacts = reactsToHeat(p, t.directed.temp);
          this.episodes.set(key, reacts);
          if (!reacts) engine.withCause(t.directed.cause, () => this.hopOut(e, t.directed!.id));
        }
      }

      const ctx: RowCtx = { e, p, m, temp, contact: t?.contact ?? null, dt: KERNEL_S, burnS: this.burnS(e, p) };
      const cause = (e.state.on_fire === true ? this.fireCause.get(id) : undefined) ?? t?.cause ?? { actor: id, verb: 'heat' };
      for (const row of ROWS) {
        if (!row.requires(ctx)) continue;
        row.accrue?.(ctx);
        ctx.temp = ctx.m.temp ?? ctx.temp;
        if (!row.crossed(ctx)) continue;
        const key = `${id}:${row.id}`;
        if ((this.cooldown.get(key) ?? -1) > now) continue;
        if (this.swapping.has(id) && this.swapping.get(id) !== e.word) continue;
        if (transitions >= TRANSITION_BUDGET) {
          deferred++;
          continue;
        }
        transitions++;
        this.cooldown.set(key, now + ROW_COOLDOWN_S);
        engine.withCause(cause, () => row.fire(ctx, outcomes));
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
      const v2 = q(v);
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
        if (e.word === word || this.swapping.get(e.id) === word) return;
        const res = engine.resolveWord(word);
        if (!res) return;
        this.swapping.set(e.id, word);
        engine.run([{ op: 'set', id: e.id, word, res }], `rule_become_${engine.nextKey()}`, engine.cause());
      },
      effect: (e, name, dur) => engine.emit({ type: 'effect', key: `${name}:${e.id}:${engine.nextKey()}`, name, id: e.id, dur }),
      call: (e, verb) => {
        const prog = engine.programs.choose(engine, verb, { self: e.id });
        if (prog) engine.runProgram(prog, { self: e.id }, { cause: engine.cause() });
      },
      anim: (e, name) => engine.run([{ op: 'anim', id: e.id, name: name as 'fall_over' }], `rule_anim_${engine.nextKey()}`, engine.cause()),
      burnOut: (e) => this.burnOut(e),
      lightsOff: (e) => {
        const fig = e.structure ? null : figureOfEntity(e);
        for (const part of fig?.parts ?? []) if (part.mover?.kind === 'light') this.setState(e, `op_${part.name}`, false);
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
      this.swapping.set(e.id, to);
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

  /** `inert` (§2.4): a slot heated something no row reacts to, so it hops back out in front of its host. */
  private hopOut(e: Entity, host: string): void {
    const engine = this.engine;
    engine.run([{ op: 'move', id: e.id, to: { rel: 'front', of: host, dist: 'touch', height: 'ground' }, style: 'hop' }], `rule_inert_${engine.nextKey()}`, engine.cause());
  }
}
