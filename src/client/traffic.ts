/**
 * Everytown's traffic: cars full of people driving the streets. Client-side only and never saved. The road graph
 * (shared/city/roads) is built from the town's streets; each car follows its lanes, slows for turns and for
 * whatever is ahead of it (another car, you, your car, someone crossing), takes a junction only when no car on a
 * crossing path is in it, and picks its turns at random. Parked things that stick into a lane are driven round.
 *
 * The cars stay round the player: one that falls far behind (well out of sight) is moved to a lane ahead of you,
 * also out of sight, so the streets near you are always busy. Headless (no DOM): tests step it directly.
 *
 * Cars and their riders are one client's own (`local`): they live in the engine's world so commands and clicks can
 * reach them here, but they stay out of the world digest, placement, idle life's shared turns and the log.
 */
import type { Engine } from '../shared/engine/index';
import type { Entity, Kind, SpriteRef, Vec3 } from '../shared/types';
import type { PathSpec } from '../shared/terrain/field';
import type { FigPart, Figure } from '../shared/figure/types';
import { buildRoadGraph, distToPolyline, pathAt, type Lane, type P2, type RoadGraph, type RoadPath, type Turn } from '../shared/city/roads';
import { figureFor } from '../shared/figure/items';
import { restFacing } from '../shared/figure/pose';
import { anchorRest, anchorsOf, authorSocket } from '../shared/figure/anchors';
import { figureOfEntity, isSolidFigure } from '../shared/engine/transform';
import { makeEntity } from '../shared/engine/make-entity';
import { defaultSprite, footprintRadius, renderHeight } from '../shared/engine/sizing';
import { structureRadius } from '../shared/structure/collide';
import { resolveOverlap, supportAt, walkSurfaceAt } from '../shared/engine/place';
import { makeRng } from '../shared/engine/math';

/** Vehicle words and how often each turns up. */
export const TRAFFIC_WORDS: Array<[string, number]> = [
  ['car', 6],
  ['cab', 3],
  ['suv', 3],
  ['minivan', 2],
  ['station wagon', 2],
  ['sports car', 1.5],
  ['police car', 1],
  ['van', 2],
  ['vintage car', 0.7],
  ['limo', 0.6],
  ['motorcycle', 1],
  ['ambulance', 0.7],
  ['ice cream truck', 0.6],
  ['bus', 1],
  ['school bus', 0.8],
  ['truck', 1],
  ['moving truck', 0.6],
  ['tow truck', 0.6],
  ['fire engine', 0.4],
];
/** People who ride: everyday folk, and the crew some vehicles come with. */
export const RIDERS = ['man', 'woman', 'boy', 'girl', 'teenager', 'tourist', 'businessman', 'student', 'grandmother', 'grandfather', 'mother'];
const CREW: Record<string, string> = {
  'police car': 'police officer',
  ambulance: 'paramedic',
  'tow truck': 'mechanic',
};
const PASSENGERS: Record<string, string[]> = {
  'school bus': ['student', 'boy', 'girl'],
};

/** Something cars keep clear of: centre, half width and half length, and the way it points (radians). */
export interface Body {
  x: number;
  z: number;
  hw: number;
  hl: number;
  heading: number;
}

export interface Rider {
  id: string;
  /** The seat socket it is attached to, and where it sits relative to it (figure space; zero in a real seat). */
  socket: string;
  delta: Vec3;
}

export interface TrafficCar {
  id: string;
  uid: number;
  e: Entity;
  fig: Figure;
  hw: number;
  hl: number;
  /** From the rear axle (at `s` along the route) to the front one. */
  wb: number;
  /** Paths from here on: the current one first, then the turns and lanes it has picked. */
  route: RoadPath[];
  s: number;
  v: number;
  /** How keen a driver this is (times the speed limit). */
  factor: number;
  /** Sideways shift from the lane's middle (round parked things), metres to the right. */
  offset: number;
  x: number;
  z: number;
  heading: number;
  /** The junctions it is allowed through (or is in), and the turns it takes there. */
  holds: Hold[];
  /** The turns it is waiting to take (cars that have waited longer go first). */
  wants: { group: number; turns: Turn[] } | null;
  waited: number;
  stuck: number;
  ghost: number;
  /** The car it may squeeze past (while ghost lasts): they got stuck in each other's way. */
  ghostOf: TrafficCar | null;
  /** The whole ring of cars it may squeeze past, when it is stuck in one. */
  ghostRing: Set<TrafficCar> | null;
  /** Squeezing past something parked that it could not get round (while ghost lasts). */
  ghostParked: boolean;
  /** What it stopped for last (a car that is waiting for it in turn: they are stuck in each other's way). */
  blocker: TrafficCar | null;
  /** What kind of thing that was. */
  why: 'car' | 'player' | 'ped' | 'parked' | null;
  /** A command is moving it (it rejoins its lane, or parks, when that ends). */
  claimed: boolean;
  honk: number;
  /** Waiting for the other lane to clear before swinging out round something parked. */
  yielding: boolean;
  /** Seconds left pulling out round something parked without waiting any more (the other lane never cleared). */
  pushIn: number;
  /** How long it has been waiting for the other lane to clear. */
  yieldWait: number;
  riders: Rider[];
  wheels: boolean;
  spinning: boolean;
  /** Seconds owed while far away (far cars move in coarse steps). */
  owed: number;
}

/** Where a car's way swings out round something parked (see Traffic.swingAhead). */
interface Swing {
  zone: number;
  at: number;
  x: number;
  z: number;
  dx: number;
  dz: number;
  width: number;
}

/** A car's leave to go through a junction: the turns it takes there, and how far it has gone since (-1: not yet). */
interface Hold {
  group: number;
  turns: Turn[];
  past: number;
}

const BRAKE = 4;
/** Cars waiting at a junction stop this far back from it, leaving room for long ones turning in. */
const STOP = 1.8;
/** Most points looked at along a car's way ahead (a metre apart). */
const SWEEP = 48;
const ACCEL = 2.6;
/** The car's body plus a little air, for driving round parked things. */
const CLEAR = 1.25;
const isTurn = (p: RoadPath): p is Turn => 'node' in p;
const isLane = (p: RoadPath): p is Lane => 'turns' in p;

export interface TrafficOptions {
  count?: number;
  seed?: number;
  /** How far away a thing is still drawn: cars only appear and vanish beyond it. */
  viewDistance?: (e: Entity) => number;
  /** A word's picture (for the sprites look); the town's own things know theirs. */
  sprite?: (word: string, kind: Kind) => SpriteRef | null;
}

export class Traffic {
  readonly graph: RoadGraph;
  readonly cars: TrafficCar[] = [];
  /** How many cars to keep on the streets. */
  count: number;
  /** What the cars keep clear of besides each other: you, or the car you drive. Set every frame. */
  player: Body | null = null;
  /** Cars out of traffic (the player drove and left them, or a command took them): obstacles like anything parked. */
  readonly parked = new Set<string>();
  /** The car the player drives now (set by the drive controller), or null. */
  driving: string | null = null;
  /** Things that fell and landed since the last update (people out of a car a command removed). */
  private landed: string[] = [];
  /** The riders of cars out of traffic (parked, or being driven), so they keep turning with the car next time. */
  readonly seated = new Map<string, Rider[]>();
  viewDistance: (e: Entity) => number;
  private readonly sprite: (word: string, kind: Kind) => SpriteRef | null;
  private readonly rng: () => number;
  private readonly profiles: Array<Float32Array | null | undefined>;
  /** Each lane's box (min x, max x, min z, max z), for finding the lanes near a point quickly. */
  private readonly laneBox: Float64Array;
  private readonly samples: Array<{
    lane: Lane;
    s: number;
    x: number;
    z: number;
  }> = [];
  /** Cars holding each junction: junctions only a few metres apart (a staggered crossroads) count as one. */
  private readonly holds = new Map<number, Set<TrafficCar>>();
  private readonly waiting = new Map<number, Set<TrafficCar>>();
  private readonly group: number[];
  /** Lanes inside a junction (between two of its nodes). */
  private readonly inside: boolean[];
  private readonly conflicts = new Map<string, number>();
  /** People and animals on foot (not riding), by 16 m cell: cars stop for them. */
  private readonly peds = new Map<number, Entity[]>();
  private pedsAt = -1;
  /** Where things came, went or moved (commands): lanes near them look again for what to swing round. */
  private dirty: Array<[number, number]> = [];
  private refreshAt = 0;
  private sweepIn = 0;
  private loads: number;
  private readonly off: () => void;
  private clock = 0;
  private recycleIn = 0;
  private serial = 0;
  private uids = 0;
  private focus: Vec3 = [0, 0, 0];
  private readonly sweep = new Float64Array(SWEEP * 4);
  private readonly pr = { x: 0, z: 0, dx: 0, dz: 1 };
  private readonly pf = { x: 0, z: 0, dx: 0, dz: 1 };

  constructor(
    readonly engine: Engine,
    readonly streets: ReadonlyArray<PathSpec>,
    opts: TrafficOptions = {},
  ) {
    this.graph = buildRoadGraph(streets);
    this.count = opts.count ?? 24;
    this.rng = makeRng(opts.seed ?? 7);
    this.viewDistance = opts.viewDistance ?? (() => 80);
    this.sprite = opts.sprite ?? (() => null);
    for (const lane of this.graph.lanes)
      for (let s = 3; s < lane.len - 3; s += 6) {
        const p = pathAt(lane, s);
        this.samples.push({ lane, s, x: p.x, z: p.z });
      }
    this.profiles = this.graph.lanes.map(() => undefined);
    this.laneBox = new Float64Array(this.graph.lanes.length * 4);
    this.graph.lanes.forEach((l, i) => {
      const xs = l.pts.map((p) => p[0]),
        zs = l.pts.map((p) => p[1]);
      this.laneBox.set([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], i * 4);
    });
    const g = this.graph;
    const up = g.nodes.map((n) => n.id);
    const find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])));
    const widest = (n: number) => Math.max(0, ...g.nodes[n].edges.map((id) => g.edges[id].width));
    const close = g.edges.map((e) => g.nodes[e.a].edges.length > 1 && g.nodes[e.b].edges.length > 1 && e.len < Math.max(widest(e.a), widest(e.b)) + 8);
    g.edges.forEach((e, i) => close[i] && (up[find(e.a)] = find(e.b)));
    this.group = g.nodes.map((n) => find(n.id));
    this.inside = g.lanes.map((l) => close[l.edge]);
    this.loads = engine.world.loads;
    this.off = engine.on((ev) => {
      if (ev.type === 'spawn' || ev.type === 'arrive' || ev.type === 'land' || ev.type === 'morph' || ev.type === 'attach' || ev.type === 'remove') this.touched(ev.id);
      if (ev.type === 'land') this.landed.push(ev.id);
    });
  }

  /** Stop listening to the engine (the town is left). */
  dispose(): void {
    this.off();
  }

  /** Something came, went or moved: cars look again round where it was and where it is now. */
  private touched(id: string): void {
    const e = this.engine.world.get(id);
    if (e && !e.parent && onFoot(e) && this.grounded(e)) {
      // someone new on foot: into the list of people cars stop for at once
      this.pedsAt = -1;
      return;
    }
    const was = this.thingAt.get(id);
    if (was) this.dirty.push(was);
    if (e && !e.parent && !(e.state.traffic === true && e.state.parked !== true)) this.dirty.push([e.pos[0], e.pos[2]]);
  }

  /** Fill the streets round `focus` (the player) with cars. */
  spawnAll(focus: Vec3): void {
    this.focus = [...focus];
    for (let i = this.cars.length; i < this.count; i++) this.spawn(true);
  }

  get(id: string): TrafficCar | undefined {
    return this.cars.find((c) => c.id === id);
  }

  /**
   * Advance every car by dt seconds. `focus` is where the player is (cars stay round it). Far cars move in coarse
   * steps; cars stay continuous wherever they are drawn.
   */
  update(dt: number, focus: Vec3): void {
    if (dt <= 0) return;
    this.focus = focus;
    this.clock += dt;
    const world = this.engine.world;
    if (world.loads !== this.loads) {
      this.loads = world.loads;
      this.reloaded();
    }
    // the people of a car a command removed fall out: one that lands on something (the roof of the next car) gets
    // down, and they all walk off
    if (this.landed.length) {
      for (const id of this.landed) {
        const e = world.get(id);
        if (!e || e.state.traffic !== true || !onFoot(e) || (e.anchor?.startsWith('@') && e.anchor !== '@top')) continue;
        const on = e.parent ? world.get(e.parent) : undefined;
        // on a deck, a roof, a pier: they stay up there, as anyone landing on one does (one of the townsfolk now)
        if (on?.structure) {
          this.walker(e);
          continue;
        }
        if (on) {
          world.detach(id);
          // down to its side, clear of what it holds up (under it they would only land on it again): the way it
          // really points and its real width, whatever the look draws
          const fig = figureFor(on.word);
          const hd = fig ? (restFacing(on, fig) * Math.PI) / 180 : (this.get(on.id)?.heading ?? 0);
          const hw = Math.max(fig ? fig.halfW * on.scale : 0, footprintRadius(on));
          const hl = fig ? fig.halfD * on.scale : 0;
          const hx = Math.sin(hd),
            hz = Math.cos(hd);
          const dx = e.pos[0] - on.pos[0],
            dz = e.pos[2] - on.pos[2];
          const al = Math.max(-hl, Math.min(hl, dx * hx + dz * hz));
          const sd = (-dx * hz + dz * hx >= 0 ? 1 : -1) * (hw + footprintRadius(e) + 0.15);
          e.pos = [on.pos[0] + hx * al - hz * sd, e.pos[1], on.pos[2] + hz * al + hx * sd];
        }
        this.walkOff(e);
        // (and clear of whatever else stands there)
        if (on) resolveOverlap(world, e, this.rng);
      }
      this.landed = [];
    }
    if (this.clock - this.pedsAt > 1 || this.pedsAt < 0) {
      this.pedsAt = this.clock;
      this.peds.clear();
      for (const e of world.entities.values()) {
        if (e.parent || e.hidden || !onFoot(e) || !this.grounded(e)) continue;
        const k = cellKey(Math.floor(e.pos[0] / CELL), Math.floor(e.pos[2] / CELL));
        const list = this.peds.get(k);
        if (list) list.push(e);
        else this.peds.set(k, [e]);
      }
    }
    if (this.dirty.length && this.clock >= this.refreshAt) {
      this.refreshAt = this.clock + 0.5;
      const pts = this.dirty;
      this.dirty = [];
      this.indexThings();
      for (const [x, z] of pts) this.forget(x, z, 20);
    }
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      const cur = world.get(c.id);
      // put back by an undo (the world reloads a snapshot, with a fresh copy of every car): carry on with the copy
      if (cur && cur !== c.e && cur.state.traffic === true && cur.state.parked !== true && cur.state.driven !== true) c.e = cur;
      // gone (removed by a command, a reset)
      if (world.get(c.id) !== c.e) {
        this.unhold(c);
        this.cars.splice(i, 1);
        continue;
      }
      // hung on something by a command: out of traffic, where it is
      if (c.e.parent) {
        this.drop(c, i);
        continue;
      }
      // a command moves it (make the car fly): it waits, then rejoins its lane, or stays where it was put
      if (this.engine.scheduler.isClaimed(c.id, 'xz')) {
        c.claimed = true;
        // (the command turns it: the people in the back row turn with it)
        placeRiders(this.engine, c.e, c.fig, c.riders);
      } else if (c.claimed) {
        c.claimed = false;
        if (!this.rejoin(c)) this.drop(c, i);
      }
    }
    this.sweepIn -= dt;
    if (this.sweepIn <= 0) {
      this.sweepIn = 2;
      this.sweepStrays();
    }
    for (const c of this.cars) {
      const far = Math.hypot(c.x - focus[0], c.z - focus[2]) > this.viewDistance(c.e) + 30;
      let step = dt;
      if (far) {
        c.owed += dt;
        if (c.owed < 0.25) continue;
        step = Math.min(0.5, c.owed);
      }
      c.owed = 0;
      this.step(c, step);
    }
    this.recycleIn -= dt;
    if (this.recycleIn <= 0) {
      this.recycleIn = 0.5;
      this.recycle();
    }
  }

  /** Take a car out of traffic (the player is getting in). It keeps its riders. */
  release(id: string): TrafficCar | null {
    const i = this.cars.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const c = this.cars[i];
    this.unhold(c);
    this.cars.splice(i, 1);
    if (c.spinning) this.engine.operate(c.id, 'wheels', 'off');
    return c;
  }

  /** A car the player left (or took away): cars drive round it where it stands now. */
  park(id: string, from?: Vec3): void {
    const e = this.engine.world.get(id);
    if (!e) return;
    this.parked.add(id);
    e.state.parked = true;
    delete e.state.driven;
    this.refreshProfiles(e.pos[0], e.pos[2], 20);
    if (from) this.refreshProfiles(from[0], from[2], 20);
  }

  /** Out of traffic for good (a command took it): it stays where it is, parked, its riders still in it. */
  private drop(c: TrafficCar, i: number): void {
    this.unhold(c);
    this.cars.splice(i, 1);
    if (c.spinning) this.engine.operate(c.id, 'wheels', 'off');
    if (c.riders.length) this.seated.set(c.id, c.riders);
    this.park(c.id);
  }

  /**
   * A command moved the car and let it go: back on its route if it is still on it (nudged along or a little aside,
   * in a junction or swung out round something parked), else on whatever lane it ends on going its way (backed up,
   * or pushed onto another street). False when there is none (it was put somewhere else, or up in the air).
   */
  private rejoin(c: TrafficCar): boolean {
    const e = c.e;
    const dx = e.pos[0] - c.x,
      dz = e.pos[2] - c.z;
    if (Math.hypot(dx, dz) < 0.3) return true;
    if (e.pos[1] - this.engine.world.ground(e.pos[0], e.pos[2]) > 1) return false;
    // on its own route still: it drives on from there, as swung out as it was, through the junction it was in
    const hx = Math.sin(c.heading),
      hz = Math.cos(c.heading);
    const along = dx * hx + dz * hz;
    const aside = Math.abs(-dx * hz + dz * hx);
    // (measured along the route, not straight on: pushed across a junction, it is not on the turn it meant to take)
    const ns = Math.max(0, c.s + along);
    const P = this.at(c, ns + c.wb / 2);
    const keep = aside <= 1.5 && along >= -2 && along <= 15 && Math.hypot(P.x - P.dz * c.offset - e.pos[0], P.z + P.dx * c.offset - e.pos[2]) <= 1.5;
    if (keep) {
      c.s = ns;
      c.v = 0;
      while (c.route.length > 1 && c.s >= c.route[0].len) {
        c.s -= c.route[0].len;
        c.route.shift();
        this.extend(c);
      }
      return true;
    }
    // the way it points: as it was going, or the way the command turned it (a solid model faces where it went; a
    // paper cutout or a picture turns to the viewer, so only its old heading counts)
    const ways = [c.heading];
    const fig = isSolidFigure(e) ? figureOfEntity(e) : null;
    if (fig) ways.push((restFacing(e, fig) * Math.PI) / 180);
    const [x, z] = [e.pos[0], e.pos[2]];
    let spot = this.spotAt(c, x, z, ways, 1.5);
    // left on the road all the same (pushed through a junction it meant to turn at, across the oncoming lane): rather
    // than stand in the way for good, it carries on along the nearest lane, its own way if one is near
    if (!spot && this.onAsphalt(x, z)) {
      const h = c.heading;
      spot = this.spotAt(c, x, z, [h], 3.5) ?? this.spotAt(c, x, z, [h, h + Math.PI / 2, h + Math.PI, h - Math.PI / 2], 3.5);
    }
    if (!spot) return false;
    this.putOn(c, spot.path, spot.s, spot.off);
    c.v = 0;
    return true;
  }

  /** Whether (x, z) is on a street's asphalt (or in a junction), not on the pavement or in a lot. */
  private onAsphalt(x: number, z: number): boolean {
    return this.streets.some((st) => distToPolyline(x, z, st.pts) <= st.width / 2);
  }

  /**
   * The nearest lane or turn a car fits, going one of the `ways` (headings), whose middle is within `tol` of (x, z):
   * how far along it, and how far right of its middle. Null when there is none.
   */
  private spotAt(c: TrafficCar, x: number, z: number, ways: number[], tol: number): { path: RoadPath; s: number; off: number } | null {
    let best: { path: RoadPath; s: number; off: number } | null = null;
    let bd = tol;
    const P = { x: 0, z: 0, dx: 0, dz: 1 };
    const L = this.laneBox;
    const look = (path: RoadPath) => {
      const pr = project(path, x, z);
      if (pr.d >= bd) return;
      pathAt(path, pr.s, P);
      if (!ways.some((a) => P.dx * Math.sin(a) + P.dz * Math.cos(a) >= 0.7)) return;
      bd = pr.d;
      best = { path, s: pr.s, off: -(x - P.x) * P.dz + (z - P.z) * P.dx };
    };
    for (const lane of this.graph.lanes) {
      const k = lane.id * 4;
      if (x < L[k] - tol || x > L[k + 1] + tol || z < L[k + 2] - tol || z > L[k + 3] + tol) continue;
      if (this.fits(c, lane)) look(lane);
    }
    // in a junction (the car went in with it, so it may go on through: it holds it as one already in it)
    for (const t of this.graph.turns) if (this.fits(c, this.graph.lanes[t.to])) look(t);
    return best;
  }

  /**
   * A traffic car that is a plain one again: an undo brought back its copy from before it left traffic (before a
   * command took it, or you got in). Back in traffic where it stands, with whoever sits in it, or false when it is
   * not on a lane (then it stays parked where it is).
   */
  adopt(e: Entity): boolean {
    const world = this.engine.world;
    if (e.parent || e.state.traffic !== true || world.get(e.id) !== e || this.cars.some((c) => c.id === e.id)) return false;
    const fig = figureFor(e.word);
    if (!fig || e.pos[1] - world.ground(e.pos[0], e.pos[2]) > 1) return false;
    const c = this.newCar(e, fig);
    c.heading = (restFacing(e, fig) * Math.PI) / 180;
    // (swung out round something parked when the copy was made: up to a lane's width off its middle). The copy may
    // be from partway through a command that turned it: then the nearest lane, whichever way it goes
    const h = c.heading;
    const spot = this.spotAt(c, e.pos[0], e.pos[2], [h], 3) ?? this.spotAt(c, e.pos[0], e.pos[2], [h, h + Math.PI / 2, h + Math.PI, h - Math.PI / 2], 3);
    if (!spot) return false;
    for (const k of world.children(e.id)) if (k.state.you === true) this.engine.removeEntity(k.id);
    c.riders = ridersOf(e, fig, world.children(e.id));
    delete e.state.parked;
    delete e.state.driven;
    this.parked.delete(e.id);
    this.seated.delete(e.id);
    this.cars.push(c);
    this.putOn(c, spot.path, spot.s, spot.off);
    c.v = 0;
    this.refreshProfiles(e.pos[0], e.pos[2], 20);
    return true;
  }

  /**
   * An undo replaced every entity with its copy from before: look again at everything (what stands by the lanes,
   * who is on foot), and square the cars out of traffic with how they were then.
   */
  private reloaded(): void {
    const world = this.engine.world;
    for (const id of [...this.parked]) {
      const e = world.get(id);
      if (e && e.state.parked !== true && e.state.driven !== true && e.state.traffic === true && !e.parent) {
        // a traffic car from before it left traffic: it drives on from where it was then, or (off the road) is parked there
        if (this.adopt(e)) continue;
        e.state.parked = true;
        this.seated.set(id, ridersOf(e, figureFor(e.word), world.children(id)));
        continue;
      }
      if (!e || (e.state.parked !== true && e.state.driven !== true)) {
        // gone, or a town vehicle from before you took it (at its kerb again): no longer one of these
        this.parked.delete(id);
        this.seated.delete(id);
        continue;
      }
      // left while you drove it (the copy is from then): parked, without the stand-in of you at the wheel
      e.state.parked = true;
      delete e.state.driven;
      for (const k of world.children(id)) if (k.state.you === true) this.engine.removeEntity(k.id);
    }
    // driven when the copy was made, and taken away since (a command removed it): parked where you were, its riders in
    // their seats for next time, without the stand-in of you
    for (const e of world.entities.values()) {
      if (e.parent || e.state.driven !== true || e.state.parked === true || e.id === this.driving) continue;
      for (const k of world.children(e.id)) if (k.state.you === true) this.engine.removeEntity(k.id);
      e.state.parked = true;
      delete e.state.driven;
      this.parked.add(e.id);
      const riders = ridersOf(e, figureFor(e.word), world.children(e.id));
      if (riders.length) this.seated.set(e.id, riders);
    }
    this.refreshProfiles();
    this.dirty = [];
    this.pedsAt = -1;
    this.sweepIn = 0;
  }

  /** Someone out of a traffic car for good: their own size, wandering the town like anyone. */
  private walker(e: Entity): void {
    standUp(e);
    // hidden in the seat in the pictures look: out, they show
    e.hidden = false;
    delete e.state.traffic;
    e.state.wander = true;
    e.state.stay = true;
  }

  /** Out of a traffic car for good, and down on the ground (or the deck or patio they stand on). */
  private walkOff(e: Entity): void {
    this.walker(e);
    e.pos = [e.pos[0], walkSurfaceAt(this.engine.world, e.pos[0], e.pos[2], e.pos[1] + 0.5), e.pos[2]];
  }

  /** On the ground (or a step or two up), not flying over the street. */
  private grounded(e: Entity): boolean {
    return e.pos[1] - this.engine.world.ground(e.pos[0], e.pos[2]) < 1.5;
  }

  /**
   * Traffic things no car owns any more: an undo brings back cars as they were (one a command removed since drives
   * on), and the people from a car a command removed are left standing in the road. Cars off the road go; people
   * walk off.
   */
  private sweepStrays(): void {
    const world = this.engine.world;
    const mine = new Set(this.cars.map((c) => c.id));
    const stray: Entity[] = [];
    for (const e of [...world.entities.values()]) {
      if (e.state.traffic !== true || e.parent || mine.has(e.id)) continue;
      if (this.parked.has(e.id) || e.state.parked === true) {
        this.parked.add(e.id);
        e.state.parked = true;
        continue;
      }
      if (e.state.driven === true) continue;
      if (onFoot(e)) {
        // (falling out of a car a command removed, or about to: they walk off once they land)
        const falling = this.engine.scheduler.isClaimed(e.id, 'y') || e.pos[1] > supportAt(world, e.pos[0], e.pos[2], new Set([e.id])).y + 0.3;
        if (!falling) this.walkOff(e);
      } else if (!this.adopt(e)) stray.push(e);
    }
    for (const e of stray) {
      for (const k of world.children(e.id)) if (k.state.traffic === true || k.state.you === true) this.engine.removeEntity(k.id);
      this.engine.removeEntity(e.id);
    }
  }

  /* ---------------- one car ---------------- */

  private step(c: TrafficCar, dt: number): void {
    const eng = this.engine;
    // a command is moving it (make the car fly): leave it be
    if (eng.scheduler.isClaimed(c.id, 'xz')) return;
    this.extend(c);
    const front = c.wb / 2 + c.hl;
    // the speed limit here and, braking in time, at every slower path ahead
    let vt = c.route[0].speed * (isTurn(c.route[0]) ? 1 : c.factor);
    let d = c.route[0].len - c.s;
    for (let i = 1; i < c.route.length && d < 90; i++) {
      const p = c.route[i];
      const vp = p.speed * (isTurn(p) ? 1 : c.factor);
      vt = Math.min(vt, Math.sqrt(vp * vp + 2 * BRAKE * Math.max(0, d - c.wb)));
      d += p.len;
    }
    // swinging out round something parked: first let the cars coming the other way go by
    const sw = this.swingAhead(c);
    c.yielding = sw !== null && this.oncoming(c, sw);
    // waited long for a lane that never clears (a queue in it, waiting in turn for this one): it pulls out anyway, and
    // the cars coming see it and stop
    // (and one squeezing out of a jam does not stop to wait in the middle of it)
    c.yieldWait = c.yielding && c.v < 0.5 ? c.yieldWait + dt : 0;
    if (c.pushIn > 0 || c.ghost > 0) {
      c.pushIn = Math.max(0, c.pushIn - dt);
      c.yielding = false;
    } else if (c.yieldWait > 20) {
      c.pushIn = 6;
      c.yieldWait = 0;
      c.yielding = false;
    }
    // (in a junction already, or past the line, it is too late to wait: the others wait for it instead)
    if (c.yielding && c.route.slice(0, sw!.at + 1).some((p) => isTurn(p) && c.holds.some((h) => h.turns.includes(p)))) c.yielding = false;
    let wait = c.yielding;
    // the next junction: through it only when nothing crossing is in it (and, when the car would swing out just
    // past it, waiting at the line rather than in it)
    let d0 = -c.s;
    for (let i = 0; i < c.route.length; i++) {
      const p = c.route[i];
      if (isTurn(p) && !c.holds.some((h) => h.turns.includes(p))) {
        const line = d0 - front;
        if (c.yielding && sw!.at > i && line > -0.5) {
          vt = Math.min(vt, Math.sqrt(2 * BRAKE * Math.max(0, line - STOP)));
          wait = false;
        } else if (line < (c.v * c.v) / (2 * BRAKE) + 6) {
          // all its turns through this junction at once (two, at a staggered crossroads)
          const turns = [p];
          for (let j = i + 1; j + 1 < c.route.length; j += 2) {
            const l = c.route[j],
              t = c.route[j + 1];
            if (!isLane(l) || !this.inside[l.id] || !isTurn(t)) break;
            turns.push(t);
          }
          if (this.reserve(c, turns, line < -0.5)) c.waited = 0;
          else {
            c.waited += dt;
            vt = Math.min(vt, Math.sqrt(2 * BRAKE * Math.max(0, line - STOP)));
          }
        }
        break;
      }
      d0 += p.len;
    }
    if (wait) vt = Math.min(vt, Math.sqrt(2 * BRAKE * Math.max(0, sw!.zone - 1)));
    // whatever is ahead
    const ob = this.ahead(c);
    c.blocker = ob.car ?? null;
    c.why = ob.who;
    if (ob.gap < Infinity) vt = Math.min(vt, ob.gap < 1 ? 0 : Math.sqrt(2 * BRAKE * Math.max(0, ob.gap - 1)));
    if (c.v < vt) c.v = Math.min(vt, c.v + ACCEL * dt);
    else c.v = Math.max(vt, c.v - (vt < 0.5 && ob.gap < 2 ? 12 : 7) * dt);
    // stuck behind something: honk at people, and (rarely) squeeze past a jam
    if (c.v < 0.2 && vt < 0.3) c.stuck += dt;
    else c.stuck = 0;
    c.honk -= dt;
    c.ghost = Math.max(0, c.ghost - dt);
    if (ob.who === 'player' && c.stuck > 2.5 && c.honk <= 0) {
      c.honk = 5;
      this.say(c, 'Beep beep!');
    } else if (ob.who === 'ped' && ob.ped && c.stuck > 1.5 && c.honk <= 0) {
      c.honk = 4;
      this.say(c, 'Beep!');
      this.stepAside(c, ob.ped);
    } else if (ob.car && ((ob.car.blocker === c && c.uid < ob.car.uid && c.stuck > 6) || (c.stuck > 30 && (c.ghostRing = this.ring(c))))) {
      // jammed nose to nose (or in a ring of cars, for a long time): squeeze by that one, and any other that waits
      // for this one. A queue behind you or someone in the road waits: squeezing through would only leave two cars
      // inside each other
      c.ghost = 4;
      c.ghostOf = ob.car;
      if (ob.car.blocker === c) c.ghostRing = null;
      c.ghostParked = false;
      c.stuck = 0;
    } else if (ob.who === 'parked' && c.stuck > 40) {
      // something parked it cannot get round (a car you left across the road): rather than a queue that backs up into
      // the junctions and stops the town, it squeezes by
      c.ghost = 4;
      c.ghostOf = null;
      c.ghostRing = null;
      c.ghostParked = true;
      c.stuck = 0;
    }
    // along the route
    c.s += c.v * dt;
    while (c.route.length > 1 && c.s >= c.route[0].len) {
      c.s -= c.route[0].len;
      c.route.shift();
      this.extend(c);
    }
    // out of a junction once the tail is: a long bus still sweeps it after its front has left
    for (const h of [...c.holds]) {
      if (h.turns.some((t) => c.route.includes(t))) continue;
      h.past = h.past < 0 ? c.s : h.past + c.v * dt;
      if (h.past > c.hl - c.wb / 2 + 1) this.letGo(c, h);
    }
    this.place(c, dt);
    if (c.wheels && c.v > 0.3 !== c.spinning) {
      c.spinning = c.v > 0.3;
      eng.operate(c.id, 'wheels', c.spinning ? 'on' : 'off');
    }
  }

  /** The ring of cars this one is in, each stopped for the next (nothing else will ever move first), or null. */
  private ring(c: TrafficCar): Set<TrafficCar> | null {
    const seen = new Set<TrafficCar>();
    let o = c.blocker;
    for (let k = 0; o && k < 40; k++) {
      if (o === c) return seen;
      if (o.why !== 'car') return null;
      seen.add(o);
      o = o.blocker;
    }
    return null;
  }

  /** Put the car's entity (and its riders) where its route says. */
  private place(c: TrafficCar, dt: number): void {
    const rear = this.at(c, c.s);
    const fr = this.at(c, c.s + c.wb);
    let dx = fr.x - rear.x;
    let dz = fr.z - rear.z;
    const l = Math.hypot(dx, dz);
    if (l > 1e-3) {
      dx /= l;
      dz /= l;
    } else {
      dx = Math.sin(c.heading);
      dz = Math.cos(c.heading);
    }
    // round parked things: the lane's own sideways shift where the middle of the car is
    const want = this.wantFor(c, c.s + c.wb / 2);
    const rate = (0.5 + 0.35 * c.v) * dt;
    c.offset += Math.max(-rate, Math.min(rate, want - c.offset));
    c.heading = Math.atan2(dx, dz);
    c.x = (rear.x + fr.x) / 2 - dz * c.offset;
    c.z = (rear.z + fr.z) / 2 + dx * c.offset;
    const e = c.e;
    e.pos = [c.x, this.engine.world.ground(c.x, c.z), c.z];
    e.yaw = (c.heading * 180) / Math.PI + (c.fig.view === 'side' ? 90 : 0);
    e.flip = false;
    placeRiders(this.engine, e, c.fig, c.riders);
  }

  /** The point at distance d along the car's route. */
  private at(c: TrafficCar, d: number, out?: { x: number; z: number; dx: number; dz: number }) {
    let i = 0;
    while (i < c.route.length - 1 && d > c.route[i].len) {
      d -= c.route[i].len;
      i++;
    }
    return pathAt(c.route[i], d, out);
  }

  /** The lane's sideways shift (round parked things) at distance m along the car's route. */
  private wantAt(c: TrafficCar, m: number): number {
    for (const p of c.route) {
      if (m <= p.len) {
        if (!isLane(p)) return 0;
        const prof = this.profileOf(p);
        return prof ? prof[Math.max(0, Math.min(prof.length - 1, Math.round(m)))] : 0;
      }
      m -= p.len;
    }
    return 0;
  }

  /** The car's own sideways shift there: the lane's (made for a car), a wider van or bus swinging that much wider. */
  private wantFor(c: TrafficCar, m: number): number {
    // the lane's shift is for a car about 5 m long: a longer one is out round the thing from its nose to its tail
    const extra = Math.max(0, c.hl - 2.4);
    let w = this.wantAt(c, m);
    const n = Math.min(3, Math.ceil(extra));
    for (let i = -n; i <= n && n > 0; i++) {
      const v = this.wantAt(c, m + (i / n) * extra);
      if (Math.abs(v) > Math.abs(w)) w = v;
    }
    if (w >= 0) return w;
    // swinging out (left): a wider one further, but its far side stays on the road
    const lane = c.route.find(isLane);
    const cap = lane ? Math.max(-w, (3 * lane.width) / 4 - c.hw - 0.2) : -w;
    return Math.max(w * (1 + Math.max(0, c.hw - 0.95) / CLEAR), -cap);
  }

  /** Pick turns and lanes ahead until the route reaches far enough. */
  private extend(c: TrafficCar): void {
    let left = -c.s;
    for (const p of c.route) left += p.len;
    while (left < 90 && c.route.length < 10) {
      const last = c.route[c.route.length - 1];
      const next = isLane(last) ? this.pickTurn(c, last) : this.graph.lanes[(last as Turn).to];
      if (!next) break;
      c.route.push(next);
      left += next.len;
    }
  }

  /** Whether a lane is wide enough for the car (buses keep to the avenues). */
  private fits(c: Pick<TrafficCar, 'hw'>, lane: Lane): boolean {
    return 2 * c.hw <= lane.width / 2 + 0.1;
  }

  private pickTurn(c: TrafficCar, lane: Lane): Turn | null {
    const all = lane.turns;
    if (!all.length) return null;
    let options = all.filter((t) => this.fits(c, this.graph.lanes[t.to]));
    if (!options.length) options = all;
    const weight = (t: Turn) => (Math.abs(t.angle) < 30 ? 2 : Math.abs(t.angle) > 150 ? 0.15 : 1);
    let r = this.rng() * options.reduce((s, t) => s + weight(t), 0);
    for (const t of options) {
      r -= weight(t);
      if (r <= 0) return t;
    }
    return options[options.length - 1];
  }

  /* ---------------- junctions ---------------- */

  private reserve(c: TrafficCar, turns: Turn[], force: boolean): boolean {
    const gid = this.group[turns[0].node];
    let set = this.holds.get(gid);
    if (!set) this.holds.set(gid, (set = new Set()));
    // a long vehicle's corners sweep wide of its path as it turns
    const sweep = (car: TrafficCar, t: Turn) => (Math.abs(t.angle) > 25 ? 0.15 * Math.max(0, car.hl - 2.5) : 0);
    const room = (o: TrafficCar, t: Turn, ot: Turn) => c.hw + o.hw + 0.3 + sweep(c, t) + sweep(o, ot);
    const clash = (o: TrafficCar) => o.holds.some((h) => h.group === gid && h.turns.some((ot) => turns.some((t) => this.conflict(ot, t, room(o, t, ot)))));
    if (!force && c.waited <= 30) {
      // whoever has waited longer for a turn that crosses this one goes first
      const first = (o: TrafficCar) =>
        o !== c && o.waited > c.waited + 0.5 && !!o.wants && o.wants.turns.some((ot) => turns.some((t) => this.conflict(ot, t, room(o, t, ot))));
      if ([...set].some((o) => o !== c && clash(o)) || [...(this.waiting.get(gid) ?? [])].some(first)) {
        if (c.wants?.group !== gid) {
          this.unwant(c);
          let q = this.waiting.get(gid);
          if (!q) this.waiting.set(gid, (q = new Set()));
          q.add(c);
        }
        c.wants = { group: gid, turns };
        return false;
      }
      const lanes = this.graph.lanes;
      const out = turns[turns.length - 1].to;
      const front = (o: TrafficCar) => o.s + o.wb / 2 + o.hl;
      for (const o of this.cars) {
        if (o === c || !isLane(o.route[0])) continue;
        const l = o.route[0];
        // into the junction only when there is room on the far side of it
        if (l.id === out && o.v < 1 && front(o) - 2 * o.hl < 2 * c.hl + 1.5) return false;
        // a long one turns wide: only when nobody waits at the line beside where it turns in
        if (c.hl > 3 && turns.some((t) => Math.abs(t.angle) > 25 && lanes[t.to].opposite === l.id) && l.len - front(o) < c.hl - 1.5) return false;
      }
    }
    this.unwant(c);
    set.add(c);
    const have = c.holds.find((h) => h.group === gid);
    if (have) {
      have.turns.push(...turns);
      have.past = -1;
    } else c.holds.push({ group: gid, turns, past: -1 });
    return true;
  }

  private letGo(c: TrafficCar, h: Hold): void {
    c.holds.splice(c.holds.indexOf(h), 1);
    this.holds.get(h.group)?.delete(c);
  }

  private unhold(c: TrafficCar): void {
    for (const h of c.holds) this.holds.get(h.group)?.delete(c);
    c.holds = [];
    this.unwant(c);
  }

  private unwant(c: TrafficCar): void {
    if (c.wants) this.waiting.get(c.wants.group)?.delete(c);
    c.wants = null;
  }

  /** Two turns through one junction cross, end in the same lane or pass closer than `room`: cars on them would meet. */
  private conflict(a: Turn, b: Turn, room: number): boolean {
    if (a === b || a.from === b.from) return false;
    if (a.to === b.to) return true;
    const key = a.id < b.id ? `${a.id}_${b.id}` : `${b.id}_${a.id}`;
    let near = this.conflicts.get(key);
    if (near === undefined) {
      near = Infinity;
      for (const p of a.pts) near = Math.min(near, distToPolyline(p[0], p[1], b.pts));
      for (const p of b.pts) near = Math.min(near, distToPolyline(p[0], p[1], a.pts));
      this.conflicts.set(key, near);
    }
    return near < room;
  }

  /* ---------------- what is ahead ---------------- */

  /**
   * The nearest thing in the car's way: how far it can go along its route (its body swept along it, a little longer
   * and wider than it is) before touching it, and what it is. Things beside the route (a car waiting at the
   * junction, one coming the other way in its own lane) do not count.
   */
  private ahead(c: TrafficCar): {
    gap: number;
    who: 'car' | 'player' | 'ped' | 'parked' | null;
    ped?: Entity;
    car?: TrafficCar;
  } {
    const look = Math.max(12, (c.v * c.v) / (2 * BRAKE) + 10);
    // where the car's middle will be a metre at a time, the way it will point, and its sideways shift there
    const n = Math.min(SWEEP, Math.ceil(look) + 1);
    const P = this.sweep;
    const r = this.pr,
      f = this.pf;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (let k = 0; k < n; k++) {
      this.at(c, c.s + k, r);
      this.at(c, c.s + c.wb + k, f);
      let dx = f.x - r.x,
        dz = f.z - r.z;
      const l = Math.hypot(dx, dz);
      if (l > 1e-3) {
        dx /= l;
        dz /= l;
      } else {
        dx = Math.sin(c.heading);
        dz = Math.cos(c.heading);
      }
      const off = k === 0 ? c.offset : c.offset + Math.max(-0.35 * k, Math.min(0.35 * k, this.wantFor(c, c.s + c.wb / 2 + k) - c.offset));
      const x = (r.x + f.x) / 2 - dz * off,
        z = (r.z + f.z) / 2 + dx * off;
      P[k * 4] = x;
      P[k * 4 + 1] = z;
      P[k * 4 + 2] = dx;
      P[k * 4 + 3] = dz;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const hw = c.hw + 0.1,
      hl = c.hl + 0.3;
    const pad = hl + hw + 0.5;
    let gap = Infinity;
    let who: 'car' | 'player' | 'ped' | 'parked' | null = null;
    let ped: Entity | undefined;
    let other: TrafficCar | undefined;
    const test = (b: Body): number => {
      const reach = pad + b.hl + b.hw;
      if (b.x < minX - reach || b.x > maxX + reach || b.z < minZ - reach || b.z > maxZ + reach) return Infinity;
      const bfx = Math.sin(b.heading),
        bfz = Math.cos(b.heading);
      for (let k = 0; k < n && k < gap; k++) {
        const x = P[k * 4],
          z = P[k * 4 + 1];
        if (Math.abs(b.x - x) > reach || Math.abs(b.z - z) > reach) continue;
        const fx = P[k * 4 + 2],
          fz = P[k * 4 + 3];
        if (!boxesMeet(x, z, fx, fz, hw, hl, b.x, b.z, bfx, bfz, b.hw, b.hl)) continue;
        // touching already: only what is in front counts (driving on gets away from the rest)
        if (k === 0 && (b.x - x) * fx + (b.z - z) * fz <= 0) return Infinity;
        return k;
      }
      return Infinity;
    };
    for (const o of this.cars) {
      if (o === c || (c.ghost > 0 && (o === c.ghostOf || o.blocker === c || c.ghostRing?.has(o)))) continue;
      // one coming the other way while swinging out round something: keep clear of the whole stretch it swings over
      const swing = Math.cos(o.heading - c.heading) < -0.5 && o.offset < -0.3 ? this.swingLeft(o) : 0;
      const g = swing ? test({ x: o.x + Math.sin(o.heading) * swing * 0.5, z: o.z + Math.cos(o.heading) * swing * 0.5, hw: o.hw, hl: o.hl + swing * 0.5, heading: o.heading }) : test(o);
      if (g < gap) {
        gap = g;
        who = 'car';
        other = o;
      }
    }
    if (this.player) {
      const g = test(this.player);
      if (g < gap) {
        gap = g;
        who = 'player';
        other = undefined;
      }
    }
    // people move a few metres between lookups of who is where: look a cell further
    for (let i = Math.floor((minX - pad - 6) / CELL); i <= Math.floor((maxX + pad + 6) / CELL); i++)
      for (let j = Math.floor((minZ - pad - 6) / CELL); j <= Math.floor((maxZ + pad + 6) / CELL); j++)
        for (const p of this.peds.get(cellKey(i, j)) ?? []) {
          if (p.hidden || p.parent) continue;
          const g = test({
            x: p.pos[0],
            z: p.pos[2],
            hw: 0.35,
            hl: 0.35,
            heading: 0,
          });
          if (g < gap) {
            gap = g;
            who = 'ped';
            ped = p;
            other = undefined;
          }
        }
    for (const id of this.parked) {
      if (c.ghost > 0 && c.ghostParked) break;
      const e = this.engine.world.get(id);
      // overhead (a car a command left flying over the street) it passes under
      if (!e || e.parent || e.pos[1] - this.engine.world.ground(e.pos[0], e.pos[2]) > 1.2) continue;
      const b = bodyOf(e);
      if (!b) continue;
      // the lane already steers round it where it can: only what is still in the way counts
      const g = test(b);
      if (g < gap) {
        gap = g;
        who = 'parked';
        other = undefined;
      }
    }
    return { gap, who, ped, car: other };
  }

  /**
   * Where the car's way next swings out of its lane (round something parked), within braking distance and a bit:
   * how far its front is from there, which path of its route that is, and the lane's point, way and width there.
   * Null when it does not soon, or the car is swinging out already.
   */
  private swingAhead(c: TrafficCar): Swing | null {
    const mid = c.s + c.wb / 2;
    // braking distance and a bit, and always past the next junction (it waits before that, not in it)
    let look = Math.max(16, (c.v * c.v) / (2 * BRAKE) + 10);
    let base = 0;
    for (let i = 0; i < c.route.length && base - mid < look; i++) {
      const p = c.route[i];
      if (isTurn(p) && !c.holds.some((h) => h.turns.includes(p))) look = Math.max(look, base + p.len - mid + 12);
      if (isLane(p)) {
        const prof = this.profileOf(p);
        if (prof) {
          const thr = Math.max(0, p.width / 4 - c.hw - 0.15);
          const i0 = Math.max(0, Math.round(mid - base));
          if (mid >= base && i0 < prof.length && -prof[i0] > thr) return null;
          for (let k = i0 + 1; k < prof.length && base + k - mid < look; k++)
            if (-prof[k] > thr) {
              const q = pathAt(p, k);
              return {
                zone: base + k - mid - c.hl,
                at: i,
                x: q.x,
                z: q.z,
                dx: q.dx,
                dz: q.dz,
                width: p.width,
              };
            }
        }
      }
      base += p.len;
    }
    return null;
  }

  /** How much further a car that is swinging out keeps out of its lane (metres, up to 20). */
  private swingLeft(c: TrafficCar): number {
    const mid = c.s + c.wb / 2;
    let k = 0;
    while (k < 20 && this.wantAt(c, mid + k + 1) < -0.3) k++;
    return k;
  }

  /** A car coming the other way past where this one would swing out (one that is waiting too, and older, goes first). */
  private oncoming(c: TrafficCar, sw: Swing): boolean {
    for (const o of this.cars) {
      if (o === c || Math.sin(o.heading) * sw.dx + Math.cos(o.heading) * sw.dz > -0.5) continue;
      const rx = o.x - sw.x,
        rz = o.z - sw.z;
      const f = rx * sw.dx + rz * sw.dz;
      const lat = -rx * sw.dz + rz * sw.dx;
      if (f < -(c.hl + o.hl + 4) || f > 25 + 2 * o.v + o.hl || lat > 0.5 || lat < -(sw.width / 2 + 2)) continue;
      if (o.yielding && c.uid < o.uid) continue;
      return true;
    }
    return false;
  }

  private say(c: TrafficCar, text: string): void {
    this.engine.run([{ op: 'say', id: c.id, text, dur: 1.2 }], `traffic_say_${this.engine.nextKey()}`);
  }

  /** Someone of traffic's own standing in the road steps off it, to the kerb on the car's right. The world's own
   *  people and animals are not moved by a client's traffic (that would make worlds differ by client): the car
   *  honks and waits for them. */
  private stepAside(c: TrafficCar, p: Entity): void {
    if (!p.local || this.engine.scheduler.isClaimed(p.id, 'xz') || !this.grounded(p)) return;
    const hx = Math.sin(c.heading),
      hz = Math.cos(c.heading);
    const lane = c.route.find(isLane);
    const half = (lane?.width ?? 6) / 2;
    const f = (p.pos[0] - c.x) * hx + (p.pos[2] - c.z) * hz;
    // the lane is a quarter of the width right of the middle: the kerb is a quarter further
    const side = half / 2 + 1.2;
    const x = c.x + hx * f - hz * (side - c.offset);
    const z = c.z + hz * f + hx * (side - c.offset);
    this.engine.run(
      [
        {
          op: 'move',
          id: p.id,
          to: { rel: 'near', of: 'player', height: 'ground' },
          speed: 'run',
          style: 'walk',
          dest: [x, this.engine.world.ground(x, z), z],
        },
      ],
      `traffic_aside_${this.engine.nextKey()}`,
    );
  }

  /* ---------------- spawning ---------------- */

  /** Cars far out of sight come back round the player (out of sight too); missing ones are made again. */
  private recycle(): void {
    const f = this.focus;
    for (const c of [...this.cars]) {
      const vd = this.viewDistance(c.e);
      if (Math.hypot(c.x - f[0], c.z - f[2]) > vd + 160) {
        const spot = this.findSpot(c, vd + 10, vd + 110);
        if (spot) this.putOn(c, spot.lane, spot.s);
      }
    }
    if (this.cars.length < this.count) this.spawn(false);
  }

  /** A free spot on a lane the car fits, between r0 and r1 from the player. */
  private findSpot(c: Pick<TrafficCar, 'hw' | 'id'>, r0: number, r1: number): { lane: Lane; s: number } | null {
    const f = this.focus;
    const ok = this.samples.filter((p) => {
      const d = Math.hypot(p.x - f[0], p.z - f[2]);
      return d >= r0 && d <= r1 && this.fits(c, p.lane);
    });
    for (let tries = 0; tries < 40 && ok.length; tries++) {
      const p = ok[Math.floor(this.rng() * ok.length)];
      if (this.cars.some((o) => o.id !== c.id && Math.hypot(o.x - p.x, o.z - p.z) < 18)) continue;
      if (this.player && Math.hypot(this.player.x - p.x, this.player.z - p.z) < 12) continue;
      return { lane: p.lane, s: p.s };
    }
    return null;
  }

  /** On a lane (or a turn) with its middle `s` along it, `offset` right of the lane's middle (it eases back in). */
  private putOn(c: TrafficCar, lane: RoadPath, s: number, offset = 0): void {
    this.unhold(c);
    c.route = [lane];
    c.s = Math.max(0, s - c.wb / 2);
    c.v = lane.speed * c.factor * 0.6;
    // (on a lane, on the asphalt: no further right than the kerb, no further left than the far side of the street. In a
    // junction the asphalt runs on both ways, and it eases in before it is out)
    c.offset = isLane(lane) ? Math.max(-((3 * lane.width) / 4 - c.hw - 0.2), Math.min(Math.max(0, lane.width / 4 - c.hw - 0.1), offset)) : offset;
    c.waited = 0;
    c.stuck = 0;
    this.extend(c);
    this.place(c, 0);
  }

  private pickWord(): string {
    const list = TRAFFIC_WORDS.filter(([w]) => figureFor(w)?.sockets?.some((s) => s.kind === 'seat'));
    let r = this.rng() * list.reduce((s, [, k]) => s + k, 0);
    for (const [w, k] of list) {
      r -= k;
      if (r <= 0) return w;
    }
    return list[0]?.[0] ?? 'car';
  }

  /** A new car with its riders, on a lane round the player: anywhere near at the start, out of sight later. */
  private spawn(start: boolean): TrafficCar | null {
    const eng = this.engine;
    const word = this.pickWord();
    const fig = figureFor(word);
    if (!fig) return null;
    const id = eng.uniqueId(`traffic_${this.serial++}`);
    const e = makeEntity({ id, word, kind: 'object', heightM: fig.heightM, pos: [0, 0, 0] }, (w, k) => this.sprite(w, k) ?? defaultSprite(k), eng.time);
    e.state = { traffic: true, stay: true };
    e.local = true;
    const c = this.newCar(e, fig);
    const vd = this.viewDistance(e);
    const spot = start ? (this.findSpot(c, 8, vd + 100) ?? this.findSpot(c, 0, Infinity)) : this.findSpot(c, vd + 10, vd + 110);
    if (!spot || !eng.world.add(e)) return null;
    this.cars.push(c);
    this.putOn(c, spot.lane, spot.s);
    this.seatRiders(c);
    this.place(c, 0);
    return c;
  }

  /** A car for an entity (made new, or brought back by an undo), not on any lane yet. */
  private newCar(e: Entity, fig: Figure): TrafficCar {
    return {
      id: e.id,
      uid: ++this.uids,
      e,
      fig,
      hw: fig.halfW * e.scale,
      hl: fig.halfD * e.scale,
      wb: Math.max(1.2, fig.halfD * e.scale * 1.15),
      route: [],
      s: 0,
      v: 0,
      factor: 0.85 + this.rng() * 0.35,
      offset: 0,
      x: e.pos[0],
      z: e.pos[2],
      heading: 0,
      holds: [],
      wants: null,
      waited: 0,
      stuck: 0,
      ghost: 0,
      ghostOf: null,
      ghostRing: null,
      ghostParked: false,
      blocker: null,
      why: null,
      claimed: false,
      honk: 0,
      yielding: false,
      pushIn: 0,
      yieldWait: 0,
      riders: [],
      wheels: fig.parts.some((p) => p.mover?.kind === 'spin' && /^wheel/i.test(p.name)),
      spinning: false,
      owed: 0,
    };
  }

  /** One to four people in its seats, the driver first. */
  private seatRiders(c: TrafficCar): void {
    const eng = this.engine;
    const seats = seatSpots(c.fig);
    if (!seats.length) return;
    const roll = this.rng();
    const want = Math.min(seats.length, roll < 0.35 ? 1 : roll < 0.7 ? 2 : roll < 0.9 ? 3 : 4);
    const crew = CREW[c.e.word];
    const pool = (PASSENGERS[c.e.word] ?? RIDERS).filter((w) => figureFor(w));
    for (let k = 0; k < want; k++) {
      const word = k === 0 && crew && figureFor(crew) ? crew : pool[Math.floor(this.rng() * pool.length)];
      const f = word ? figureFor(word) : null;
      if (!f) continue;
      const rid = eng.uniqueId(`${c.id}_p${k}`);
      // sitting, a person (hat or hair included) is a bit under three quarters of their height: in a low car they are made
      // a bit smaller so their head stays under the roof (the windows are see-through, so they still show)
      const seatY = seats[k].at[1];
      const fit = Math.max(0.6, Math.min(1, (c.fig.heightM - seatY - 0.06) / (0.72 * f.heightM)));
      const re = makeEntity({ id: rid, word, kind: 'human', heightM: f.heightM * fit, pos: [0, 0, 0] }, (w, kd) => this.sprite(w, kd) ?? defaultSprite(kd), eng.time);
      re.scale = Math.round(fit * 100) / 100;
      re.state = { traffic: true, stay: true };
      re.local = true;
      if (!eng.world.add(re)) break;
      eng.world.attach(rid, c.id, `@${seats[k].socket}`);
      c.riders.push({
        id: rid,
        socket: seats[k].socket,
        delta: seats[k].delta,
      });
    }
  }

  /* ---------------- driving round parked things ---------------- */

  /** Things on the ground by 16 m cell (no figures looked up yet), for finding what stands by a lane. */
  private things = new Map<number, Entity[]>();
  /** Where each of those was when last looked at. */
  private readonly thingAt = new Map<string, [number, number]>();

  private indexThings(): void {
    this.things.clear();
    this.thingAt.clear();
    for (const e of this.engine.world.entities.values()) {
      if (e.parent || e.hidden || (e.state.traffic === true && e.state.parked !== true)) continue;
      // the car you are driving is kept clear of as you, not swung round where it stood
      if (e.state.driven === true && e.state.parked !== true) continue;
      if (onFoot(e) || e.state.afloat) continue;
      this.thingAt.set(e.id, [e.pos[0], e.pos[2]]);
      const k = cellKey(Math.floor(e.pos[0] / CELL), Math.floor(e.pos[2] / CELL));
      const list = this.things.get(k);
      if (list) list.push(e);
      else this.things.set(k, [e]);
    }
  }

  /**
   * Cars swing out round things parked or standing in their lane and back in after: each lane's sideways shift
   * along it, a value a metre, worked out the first time a car needs it. `refreshProfiles` forgets them (near a
   * point, or all) when things moved.
   */
  profileOf(lane: Lane): Float32Array | null {
    const have = this.profiles[lane.id];
    if (have !== undefined) return have;
    if (!this.things.size) this.indexThings();
    const world = this.engine.world;
    const seen = new Set<Entity>();
    const obstacles: Obstacle[] = [];
    for (let k = 0; k + 1 < lane.pts.length; k++) {
      const [ax, az] = lane.pts[k];
      const [bx, bz] = lane.pts[k + 1];
      for (let i = Math.floor((Math.min(ax, bx) - 10) / CELL); i <= Math.floor((Math.max(ax, bx) + 10) / CELL); i++)
        for (let j = Math.floor((Math.min(az, bz) - 10) / CELL); j <= Math.floor((Math.max(az, bz) + 10) / CELL); j++)
          for (const e of this.things.get(cellKey(i, j)) ?? []) {
            if (seen.has(e)) continue;
            seen.add(e);
            // overhead things (a blimp, a kite) do not block the road
            if (e.pos[1] - world.ground(e.pos[0], e.pos[2]) > 1.2) continue;
            const d = distToPolyline(e.pos[0], e.pos[2], lane.pts);
            let x0: number, x1: number, z0: number, z1: number, a: number;
            if (e.structure) {
              const r = structureRadius(e.structure, e.scale);
              if (r > 8 || d > r + CLEAR + 0.5) continue;
              x1 = (e.structure.bounds.w / 2) * e.scale;
              z1 = (e.structure.bounds.d / 2) * e.scale;
              x0 = -x1;
              z0 = -z1;
              a = ((e.yaw ?? 0) * Math.PI) / 180;
            } else {
              // only things standing within a few metres of the kerb can reach into the lane (and looking up a
              // thing's figure the first time costs, so the rest are never asked)
              if (d > lane.width / 4 + 3.5 || renderHeight(e) < 0.25) continue;
              const fig = figureOfEntity(e);
              if (fig) {
                // only what is low enough to hit: a tree's trunk, not its crown
                const box = lowBox(fig);
                if (!box) continue;
                [x0, x1, z0, z1] = box.map((v) => v * e.scale);
                a = (restFacing(e, fig) * Math.PI) / 180;
              } else {
                x1 = z1 = Math.min(2, renderHeight(e) * 0.3);
                x0 = z0 = -x1;
                a = 0;
              }
            }
            const corners: P2[] = [];
            let r = 0;
            for (const [lx, lz] of [
              [x0, z0],
              [x1, z0],
              [x1, z1],
              [x0, z1],
            ]) {
              corners.push([e.pos[0] + lx * Math.cos(a) + lz * Math.sin(a), e.pos[2] - lx * Math.sin(a) + lz * Math.cos(a)]);
              r = Math.max(r, Math.hypot(lx, lz));
            }
            obstacles.push({ corners, x: e.pos[0], z: e.pos[2], r });
          }
    }
    const prof = laneProfile(lane, obstacles);
    this.profiles[lane.id] = prof;
    return prof;
  }

  /** Things moved (a car parked, or taken away): lanes near (x, z) (all, without a point) look again. */
  refreshProfiles(x?: number, z?: number, r = 0): void {
    this.indexThings();
    if (x === undefined) this.profiles.fill(undefined);
    else this.forget(x, z!, r);
  }

  /** Lanes within r (and a lane's width) of a point work their shift out again. */
  private forget(x: number, z: number, r: number): void {
    const B = this.laneBox;
    this.graph.lanes.forEach((l, i) => {
      const m = r + l.width;
      if (this.profiles[l.id] === undefined || x < B[i * 4] - m || x > B[i * 4 + 1] + m || z < B[i * 4 + 2] - m || z > B[i * 4 + 3] + m) return;
      if (distToPolyline(x, z, l.pts) <= m) this.profiles[l.id] = undefined;
    });
  }
}

interface Obstacle {
  corners: P2[];
  x: number;
  z: number;
  r: number;
}
const CELL = 16;
const cellKey = (i: number, j: number) => i * 100003 + j;
/** The nearest point of a path to (x, z): how far along it, and how far off it. */
function project(p: RoadPath, x: number, z: number): { s: number; d: number } {
  let best = { s: 0, d: Infinity };
  for (let i = 0; i + 1 < p.pts.length; i++) {
    const [ax, az] = p.pts[i];
    const [bx, bz] = p.pts[i + 1];
    const dx = bx - ax,
      dz = bz - az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best.d) best = { s: p.cum[i] + t * (p.cum[i + 1] - p.cum[i]), d };
  }
  return best;
}

/** People and animals: cars stop for them rather than drive round them. */
const onFoot = (e: Entity) => e.kind === 'human' || e.kind === 'humanoid' || e.kind === 'animal';

/** A rider out of their seat is their own size again (they are made smaller to fit under a car's roof). */
export function standUp(e: Entity): void {
  const f = figureFor(e.word);
  if (f) e.heightM = f.heightM;
  e.scale = 1;
}

/**
 * Who sits in a traffic car, read back from its children (a copy an undo brought back): each in its seat, and where
 * in it (placeRiders turned a back-row rider's offset the way the car faces: turned back here).
 */
export function ridersOf(e: Entity, fig: Figure | null, kids: Entity[]): Rider[] {
  const a = fig ? (restFacing(e, fig) * Math.PI) / 180 : 0;
  const k = e.scale || 1;
  const ca = Math.cos(a),
    sa = Math.sin(a);
  // each to the nearest seat still free (they sit in the car's own seats: a turn the copy caught them out of step
  // with puts them back)
  const seats = fig ? seatSpots(fig) : [];
  const used = new Set<number>();
  const out: Rider[] = [];
  for (const r of kids) {
    if (r.state.traffic !== true || !r.anchor?.startsWith('@') || r.anchor === '@top') continue;
    const socket = r.anchor.slice(1);
    const [px, py, pz] = r.pos;
    let delta: Vec3 = Math.hypot(px, py, pz) < 1e-6 ? [0, 0, 0] : [(px * ca - pz * sa) / k, py / k, (px * sa + pz * ca) / k];
    let best = -1;
    let bd = Infinity;
    seats.forEach((st, i) => {
      if (st.socket !== socket) return;
      const d = Math.hypot(st.delta[0] - delta[0], st.delta[1] - delta[1], st.delta[2] - delta[2]) + (used.has(i) ? 100 : 0);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    if (best >= 0) {
      used.add(best);
      delta = [...seats[best].delta];
    }
    out.push({ id: r.id, socket, delta });
  }
  return out;
}

/**
 * Whether two boxes on the ground meet: each a middle, the unit way it points (its length runs along it), and half
 * its width and length.
 */
function boxesMeet(
  ax: number,
  az: number,
  afx: number,
  afz: number,
  ahw: number,
  ahl: number,
  bx: number,
  bz: number,
  bfx: number,
  bfz: number,
  bhw: number,
  bhl: number,
): boolean {
  const dx = bx - ax,
    dz = bz - az;
  const ff = Math.abs(afx * bfx + afz * bfz);
  const fr = Math.abs(afx * -bfz + afz * bfx);
  // along a's length, then across it, then along b's length and across it
  if (Math.abs(dx * afx + dz * afz) > ahl + bhl * ff + bhw * fr) return false;
  if (Math.abs(-dx * afz + dz * afx) > ahw + bhl * fr + bhw * ff) return false;
  if (Math.abs(dx * bfx + dz * bfz) > bhl + ahl * ff + ahw * fr) return false;
  if (Math.abs(-dx * bfz + dz * bfx) > bhw + ahl * fr + ahw * ff) return false;
  return true;
}

const lowBoxes = new WeakMap<Figure, [number, number, number, number] | null>();
/**
 * The ground plan of a figure's parts that come down below a car's roof (figure space: x0, x1, z0, z1), or null when
 * nothing does. Rough: part turns are only allowed for by treating a turned solid as round.
 */
function lowBox(fig: Figure): [number, number, number, number] | null {
  let box = lowBoxes.get(fig);
  if (box !== undefined) return box;
  box = null;
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const joints = new Map<FigPart, Vec3>();
  const joint = (p: FigPart): Vec3 => {
    let j = joints.get(p);
    if (!j) {
      const up = p.parent ? byName.get(p.parent) : undefined;
      const b: Vec3 = up && up !== p ? joint(up) : [0, 0, 0];
      j = [b[0] + p.at[0], b[1] + p.at[1], b[2] + p.at[2]];
      joints.set(p, j);
    }
    return j;
  };
  const below = 1.6;
  for (const p of fig.parts) {
    const j = joint(p);
    const turned = [...(p.rot ?? []), ...(p.srot ?? [])].some((v) => Math.abs(v) > 1);
    const big = Math.max(...p.size) / 2;
    const [hx, hy, hz] = turned ? [big, big, big] : [p.size[0] / 2, p.size[1] / 2, p.size[2] / 2];
    const cx = j[0] + (p.off?.[0] ?? 0),
      cy = j[1] + (p.off?.[1] ?? 0),
      cz = j[2] + (p.off?.[2] ?? 0);
    if (cy - hy > below) continue;
    box ??= [Infinity, -Infinity, Infinity, -Infinity];
    box[0] = Math.min(box[0], cx - hx);
    box[1] = Math.max(box[1], cx + hx);
    box[2] = Math.min(box[2], cz - hz);
    box[3] = Math.max(box[3], cz + hz);
  }
  lowBoxes.set(fig, box);
  return box;
}

/** A lane's sideways shift a metre at a time (null when nothing is in the way). */
function laneProfile(lane: Lane, obstacles: Obstacle[]): Float32Array | null {
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const [x, z] of lane.pts) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const n = Math.max(1, Math.ceil(lane.len) + 1);
  let need: Float32Array | null = null;
  // as far as the middle of the oncoming lane (a wide van at the kerb): cars wait for that lane to clear first
  const maxLeft = lane.width / 4 + 0.9;
  const maxRight = 0.5;
  const P = { x: 0, z: 0, dx: 0, dz: 1 };
  for (const o of obstacles) {
    if (o.x + o.r < minX - CLEAR - 1 || o.x - o.r > maxX + CLEAR + 1 || o.z + o.r < minZ - CLEAR - 1 || o.z - o.r > maxZ + CLEAR + 1) continue;
    if (distToPolyline(o.x, o.z, lane.pts) > o.r + CLEAR + 0.5) continue;
    // the metres of lane beside it
    let best = 0,
      bd = Infinity;
    for (let i = 0; i < n; i += 2) {
      pathAt(lane, i, P);
      const d = Math.hypot(P.x - o.x, P.z - o.z);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    const span = Math.ceil(o.r + 3.5);
    for (let i = Math.max(0, best - span); i <= Math.min(n - 1, best + span); i++) {
      pathAt(lane, i, P);
      const rx = -P.dz,
        rz = P.dx;
      let amin = Infinity,
        amax = -Infinity,
        bmin = Infinity,
        bmax = -Infinity;
      for (const [cx, cz] of o.corners) {
        const a = (cx - P.x) * P.dx + (cz - P.z) * P.dz;
        const b = (cx - P.x) * rx + (cz - P.z) * rz;
        amin = Math.min(amin, a);
        amax = Math.max(amax, a);
        bmin = Math.min(bmin, b);
        bmax = Math.max(bmax, b);
      }
      // the car's body here is about 5 m long
      if (amax < -2.5 || amin > 2.5 || bmax < -CLEAR || bmin > CLEAR) continue;
      // on the kerb's side of the road's middle (the lane is a quarter of the width right of it): swing left, out
      // round it; else (something sticking out from the far side) right
      const want = (bmin + bmax) / 2 > -lane.width / 4 ? Math.max(-maxLeft, bmin - CLEAR) : Math.min(maxRight, bmax + CLEAR);
      need ??= new Float32Array(n);
      if (Math.abs(want) > Math.abs(need[i])) need[i] = want;
    }
  }
  if (!need) return null;
  // ease in and out: a metre sideways over about three along
  const out = new Float32Array(n);
  for (const sign of [1, -1]) {
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = Math.max(0, sign * need[i], i ? f[i - 1] - 0.3 : 0);
    for (let i = n - 2; i >= 0; i--) f[i] = Math.max(f[i], f[i + 1] - 0.3);
    for (let i = 0; i < n; i++) if (f[i] > Math.abs(out[i])) out[i] = sign * f[i];
  }
  return out;
}

/**
 * Where people sit in a vehicle: its seat anchors (the driver's first), then made-up seats beside and behind them.
 * `socket` is the anchor's canonical name (what an attachment stores), `at` the seat in figure space.
 */
export function seatSpots(fig: Figure): Array<{ socket: string; delta: Vec3; at: Vec3 }> {
  const real = anchorsOf(fig)
    .list.filter((a) => a.type === 'seat')
    .map((a) => ({ name: a.name, at: anchorRest(fig, a), sock: authorSocket(fig, a.name) }));
  if (!real.length) return [];
  real.sort((a, b) => (b.sock?.name === 'driver' ? 1 : 0) - (a.sock?.name === 'driver' ? 1 : 0));
  const out: Array<{ socket: string; delta: Vec3; at: Vec3 }> = real.map((s) => ({ socket: s.name, delta: [0, 0, 0] as Vec3, at: s.at }));
  // made-up seats go beside an author seat on the body (not one on a moving part)
  const base = real.find((s) => s.sock && !s.sock.part);
  if (base) {
    const taken = (p: Vec3) => out.some((o) => Math.hypot(o.at[0] - p[0], o.at[2] - p[2]) < 0.5);
    const add = (p: Vec3) => {
      if (out.length >= 4 || taken(p)) return;
      if (Math.abs(p[0]) > fig.halfW - 0.25 || Math.abs(p[2]) > fig.halfD - 0.5) return;
      out.push({
        socket: base.name,
        delta: [p[0] - base.at[0], p[1] - base.at[1], p[2] - base.at[2]],
        at: p,
      });
    };
    const [x, y, z] = base.at;
    // a bench seat beside the driver
    if (Math.abs(x) > 0.2 && fig.halfW > 0.6) add([-x, y, z]);
    if (fig.halfD > 4.5) {
      // a bus: rows down its length
      const sx = Math.max(Math.abs(x), 0.5);
      for (let zz = z - 1.4; zz > -fig.halfD + 1.2 && out.length < 4; zz -= 1.4) {
        add([sx, y, zz]);
        add([-sx, y, zz]);
      }
    } else if (fig.heightM >= 1.3 && fig.heightM <= 2.2 && fig.halfD >= 2) {
      // a car: the back row
      add([x, y, z - 0.95]);
      add([-x, y, z - 0.95]);
    }
  }
  return out;
}

/** Whether this client draws the pictures look, where a car's seats are not drawn. */
let picturesLook = false;
export function setTrafficLook(pictures: boolean): void {
  picturesLook = pictures;
}

/**
 * Riders in made-up seats (the back row) turn with their vehicle: their offset from the real seat is turned the way
 * it faces. In the pictures look a seat is not drawn (they would sit inside the car's picture), so traffic's own
 * riders hide.
 */
export function placeRiders(engine: Engine, e: Entity, fig: Figure, riders: Rider[]): void {
  const drawn = figureOfEntity(e) !== null && !picturesLook;
  const a = (restFacing(e, fig) * Math.PI) / 180;
  const k = e.scale;
  for (const r of riders) {
    const re = engine.world.get(r.id);
    if (!re || re.parent !== e.id) continue;
    if (re.local) re.hidden = !drawn;
    if (r.delta[0] || r.delta[1] || r.delta[2])
      re.pos = [(r.delta[0] * Math.cos(a) + r.delta[2] * Math.sin(a)) * k, r.delta[1] * k, (-r.delta[0] * Math.sin(a) + r.delta[2] * Math.cos(a)) * k];
  }
}

/** A thing's footprint as a body to keep clear of (null when it has no figure). */
export function bodyOf(e: Entity): Body | null {
  const fig = figureOfEntity(e);
  if (!fig) return null;
  return {
    x: e.pos[0],
    z: e.pos[2],
    hw: fig.halfW * e.scale,
    hl: fig.halfD * e.scale,
    heading: (restFacing(e, fig) * Math.PI) / 180,
  };
}
