/**
 * The contract test (design §9), shared by scripts/check-contract.ts and its vitest suite
 * (tests/unit/contract.test.ts): clip coverage per rig on the MVP set, then every program fixture bound and
 * simulated headless, with its verb's postconditions (§4.4), on the stock figures and five variants of them
 * (re-proportioned, mirrored, renamed, scale 0.25 and scale 3). The lock and the class contracts come from
 * scripts/lib/set-anchors.ts, as gen-anchors checks them.
 *
 * Postconditions are checked against geometry, not just against anchors (§4.4): a sitter's hips on the seat, a
 * palm on its target, a slice inside its slot, wheels turned by the distance rolled, a door swung through its
 * range. Every case fails on §4.4's `any` codes, and on any outcome (an UNREACHABLE reach, a NO_SLOT attach) it
 * does not expect; a re-proportioned body may fall back where the stock one reaches. A case's `todo` names the
 * variants it is known to fail on, and why.
 */
import '../../src/shared/figure/catalog/index';
import { getFigure, withFigures } from '../../src/shared/figure/items';
import { withProgram } from '../../src/shared/figure/act';
import { anchorsOf, type FigAnchor } from '../../src/shared/figure/anchors';
import { anchorWorld } from '../../src/shared/figure/pose';
import { kindOf, restGeometry } from '../../src/shared/figure/kinds';
import { clipForGesture, clipsOf, reactionsFor, samplePose, strideOf } from '../../src/shared/figure/anim';
import { gaitOf } from '../../src/shared/figure/gaits';
import { solve } from '../../src/shared/figure/math';
import { mirroredFigure, renamedFigure, renameProgram, reproportioned } from '../../src/shared/figure/variants';
import type { Figure, FigAct } from '../../src/shared/figure/types';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { wheelsOf } from '../../src/shared/engine/wheels';
import { needsMissing } from '../../src/shared/program/bind';
import { extentsOf, type Extents } from '../../src/shared/program/rel';
import { ANIM } from '../../src/shared/schema';
import type { Engine, EngineEvent } from '../../src/shared/engine/index';
import type { WarnCode } from '../../src/shared/engine/codes';
import type { Need, Program, Step2 } from '../../src/shared/program/schema';
import type { Entity, Vec3 } from '../../src/shared/types';
import { STEP_S } from '../../src/shared/engine/index';
import { thing, world } from '../../tests/unit/program-helpers';
import * as FIXTURES from '../../tests/unit/programs.fixtures';
import { SET } from './set-anchors';

const { EXAMPLES, TOASTER_V2, LIGHT_SWITCH_V2, DOOR_V2 } = FIXTURES;

/* ----- variants ----- */

export const CONTRACT_VARIANTS = ['stock', 'reproportioned', 'mirrored', 'renamed', 'scale 0.25', 'scale 3'] as const;
export type ContractVariant = (typeof CONTRACT_VARIANTS)[number];

/** The entity scale a variant gives its things. */
const SCALE: Record<ContractVariant, number> = { stock: 1, reproportioned: 1, mirrored: 1, renamed: 1, 'scale 0.25': 0.25, 'scale 3': 3 };

type ProgramAct = NonNullable<FigAct['v2']>;

/** The variant's figures for `words`, with their v2 acts (renamed through the variant's map), and the rename map
 *  for a `thing` program run on one of them. */
function variantFigures(v: ContractVariant, words: readonly string[], acts: Record<string, ProgramAct>): { figs: Figure[]; renames: Map<string, Record<string, string>> } {
  const renames = new Map<string, Record<string, string>>();
  const figs: Figure[] = [];
  for (const w of words) {
    const stock = getFigure(w);
    if (!stock) throw new Error(`${w}: no catalog figure`);
    let f = stock;
    let map: Record<string, string> = {};
    if (v === 'reproportioned') f = reproportioned(stock, 7);
    else if (v === 'mirrored') f = mirroredFigure(stock);
    else if (v === 'renamed') ({ fig: f, map } = renamedFigure(stock));
    renames.set(w, map);
    // the case's act, else the word's own (the set's click programs, design §8.2), renamed with the figure
    const act = acts[w] ?? stock.act?.v2;
    if (act) f = withProgram(f, { ...(act.setup ? { setup: renameProgram(act.setup, map) } : {}), click: act.click.map((p) => renameProgram(p, map)) });
    if (f !== stock) figs.push({ ...f, key: w });
  }
  return { figs, renames };
}

/* ----- a scene: one case on one variant ----- */

export class Scene {
  readonly failures: string[] = [];
  readonly warns: Array<{ code: WarnCode; msg: string }> = [];
  readonly events: EngineEvent[] = [];
  /** Seconds the scene has run. */
  t = 0;
  constructor(
    readonly e: Engine,
    readonly v: ContractVariant,
    readonly k: number,
    private readonly renames: Map<string, Record<string, string>>,
  ) {
    e.on((ev) => {
      this.events.push(ev);
      if (ev.type === 'warn') this.warns.push({ code: ev.code, msg: ev.msg });
    });
  }

  check(ok: boolean, msg: string): boolean {
    if (!ok) this.failures.push(msg);
    return ok;
  }

  ent(id: string): Entity {
    const x = this.e.world.get(id);
    if (!x) throw new Error(`no entity ${id}`);
    return x;
  }

  fig(id: string): Figure {
    const f = figureOfEntity(this.ent(id));
    if (!f) throw new Error(`${id} has no figure`);
    return f;
  }

  /** An anchor of a thing, by canonical name. */
  anchor(id: string, name: string): FigAnchor {
    const a = anchorsOf(this.fig(id)).list.find((x) => x.name === name);
    if (!a) throw new Error(`${id} has no anchor ${name}`);
    return a;
  }

  /** Anchors of a type. */
  anchors(id: string, type: string): FigAnchor[] {
    return anchorsOf(this.fig(id)).list.filter((a) => a.type === type);
  }

  /** Where an anchor of a thing is in the world now, posed. */
  at(id: string, name: string | FigAnchor): Vec3 {
    const ent = this.ent(id);
    const a = typeof name === 'string' ? this.anchor(id, name) : name;
    const base = this.e.world.worldPos(ent);
    const p = anchorWorld(ent, this.fig(id), a).at;
    return [base[0] + p[0], base[1] + p[1], base[2] + p[2]];
  }

  /** A point on a part's box (u in fractions of it, as anchors store theirs) in the world now, posed. */
  point(id: string, on: string, u: Vec3): Vec3 {
    return this.at(id, { name: `${on}~`, type: 'top', on, u, side: 'c', src: 'derived' } as FigAnchor);
  }

  /** Whether a world point is inside a part's solid, posed: its box for a box, else the round body its box holds
   *  (a horse's barrel, which a rider's thighs flank inside the corners of its box). */
  inside(id: string, on: string, P: Vec3): boolean {
    const C = this.point(id, on, [0, 0, 0]);
    const d: Vec3 = [P[0] - C[0], P[1] - C[1], P[2] - C[2]];
    // its coordinates along the box's axes, in half-extents
    const u = ([0, 1, 2] as const).map((i) => {
      const half: Vec3 = [0, 0, 0];
      half[i] = 0.5;
      const A = this.point(id, on, half);
      const ax: Vec3 = [A[0] - C[0], A[1] - C[1], A[2] - C[2]];
      const l2 = ax[0] ** 2 + ax[1] ** 2 + ax[2] ** 2;
      return l2 < 1e-12 ? Infinity : (d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]) / l2;
    });
    const round = this.fig(id).parts.find((q) => q.name === on)?.shape !== 'box';
    return round ? u.reduce((a, x) => a + x * x, 0) < 1 : u.every((x) => Math.abs(x) < 1);
  }

  /** A thing's box centre in the world (its feet plus half its height). */
  centre(id: string): Vec3 {
    const p = this.e.world.worldPos(this.ent(id));
    return [p[0], p[1] + this.ent(id).heightM / 2, p[2]];
  }

  /** The width of a thing's hand (its right palm's host part across), metres at its scale. */
  hand(id: string): number {
    const a = this.anchor(id, 'handR');
    const b = restGeometry(this.fig(id)).world.get(a.on)!;
    return (b.max[0] - b.min[0]) * this.ent(id).scale;
  }

  /** A thing's measures as a program reads them (§3.1): `h` its crown height, `leg` hip to sole, at its scale. */
  measures(id: string): Extents {
    return extentsOf(this.e, { k: 'ent', id })!;
  }

  leg(id: string): number {
    return this.measures(id).leg;
  }

  h(id: string): number {
    return this.measures(id).h;
  }

  /** Whether a thing played a clip (a reach's declared fallback, a gesture). */
  played(id: string, clip: string): boolean {
    return this.anims(id).includes(clip);
  }

  /** A part's name on a thing's figure, given its stock name (a renamed variant renames it). */
  part(id: string, stock: string): string {
    return this.renames.get(this.ent(id).word)?.[stock] ?? stock;
  }

  /** Run a program fixture with its roles bound; a `thing` program goes through the variant's rename map. */
  run(p: Program, roles: Record<string, string>): boolean {
    const word = this.ent(roles.self).word;
    const prog = p.class === 'thing' ? renameProgram(p, this.renames.get(word) ?? {}) : p;
    return this.check(this.e.runProgram(prog, roles) !== null, `${p.verb} did not bind (${JSON.stringify(roles)})`);
  }

  /** Step until no command is playing (at most `limit` seconds), calling `each` after every step. */
  settle(each?: () => void, limit = 30): void {
    let t = 0;
    while (this.e.busy && t < limit) {
      this.e.step();
      t += STEP_S;
      each?.();
    }
    this.t += t;
    this.check(!this.e.busy, `still running after ${limit} s`);
  }

  /** Step for `seconds`, calling `each` after every step. */
  step(seconds: number, each?: () => void): void {
    const n = Math.round(seconds / STEP_S);
    for (let i = 0; i < n; i++) {
      this.e.step();
      each?.();
    }
    this.t += n * STEP_S;
  }

  said(id?: string): string[] {
    return this.events.flatMap((ev) => (ev.type === 'say' && (id === undefined || ev.id === id) ? [ev.text] : []));
  }

  anims(id: string): string[] {
    return this.events.flatMap((ev) => (ev.type === 'anim' && ev.id === id ? [ev.name] : []));
  }
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** How far a world point is outside a round part (negative inside): along the ray from its middle, the part's
 *  box taken as the ellipsoid it holds. */
function gap(s: Scene, id: string, on: string, P: Vec3): number {
  const C = s.point(id, on, [0, 0, 0]);
  const d: Vec3 = [P[0] - C[0], P[1] - C[1], P[2] - C[2]];
  const r = Math.hypot(
    ...([0, 1, 2] as const).map((i) => {
      const half: Vec3 = [0, 0, 0];
      half[i] = 0.5;
      const A = s.point(id, on, half);
      const ax: Vec3 = [A[0] - C[0], A[1] - C[1], A[2] - C[2]];
      return (d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]) / (ax[0] ** 2 + ax[1] ** 2 + ax[2] ** 2);
    }),
  );
  return r < 1e-9 ? -Infinity : Math.hypot(...d) * (1 - 1 / r);
}

/** The least a distance got over a run: call `see` after each step, read `min`. */
function closest(f: () => number): { see: () => void; readonly min: number } {
  let min = Infinity;
  return {
    see: () => {
      min = Math.min(min, f());
    },
    get min() {
      return min;
    },
  };
}

/* ----- the cases ----- */

export interface ContractCase {
  name: string;
  /** The fixtures it binds and runs (EXAMPLES keys, or the thing acts' names). */
  covers: string[];
  /** The set words in the scene: their figures become the variant's. */
  words: string[];
  /** v2 acts the words get for the case (renamed through a renamed variant's map). */
  acts?: Record<string, ProgramAct>;
  /** The things, at entity scale k, placed with `p` (which scales positions by k). */
  scene: (p: (x: number, y: number, z: number) => Vec3, k: number) => Entity[];
  /** Set the engine up before anything runs (a props hook a case needs). */
  setup?: (e: Engine) => void;
  /** Start the programs, run them and check their postconditions. */
  play: (s: Scene) => void;
  /** Outcome warnings the case expects (an UNREACHABLE reach's declared fallback, a NO_SLOT attach), on every
   *  variant or by variant; §4.4's `any` codes fail it whatever it allows. */
  allow?: WarnCode[] | ((v: ContractVariant) => WarnCode[]);
  /** Variants the case is known to fail on, each with the reason: reported, not failed (vitest's `it.todo`). */
  todo?: Partial<Record<ContractVariant, string>>;
}

/** Run a slider-driven program and return the most its slider moved, in its travel (figure units). */
function sliderTravel(s: Scene, id: string): { see: () => void; readonly most: number; readonly travel: number; readonly now: number } {
  const a = s.anchors(id, 'slider')[0];
  let most = 0;
  const off = () => Math.hypot(...(s.ent(id).pose?.[a.on]?.t ?? [0, 0, 0]));
  return {
    see: () => {
      most = Math.max(most, off());
    },
    get most() {
      return most;
    },
    travel: Math.abs(a.m?.travel ?? 0),
    get now() {
      return off();
    },
  };
}

/** The largest turn a hinge's part made (degrees, about any axis). */
function hingeTurn(s: Scene, id: string, a: FigAnchor): number {
  const r = s.ent(id).pose?.[a.on]?.r ?? [0, 0, 0];
  return Math.max(...r.map(Math.abs));
}

/* ----- 1d verbs: body (stand_up, walk, run, float_up, wave, clap, salute, facepalm, tip_hat, handshake, hug, bow, dance) ----- */
const BODY_VERB_CASES: ContractCase[] = [];
/* ----- end 1d verbs: body ----- */

/* ----- 1d verbs: things (ride, mount, dismount, melt, operate, press, toggle, switch, pull, turn, put_down, drop, carry, give, throw, catch, fetch, drink, push, roll, extinguish) ----- */
const THING_VERB_CASES: ContractCase[] = [];
/* ----- end 1d verbs: things ----- */

export const CASES: ContractCase[] = [
  {
    name: 'insert: two slices into the toaster, a third finds it full',
    covers: ['INSERT'],
    words: ['toaster', 'slice of bread'],
    scene: (p, k) => [thing('t', 'toaster', p(0, 0, 0), { scale: k }), thing('b', 'slice of bread', p(0.6, 0, 0.3), { scale: k }), thing('c', 'slice of bread', p(-0.6, 0, 0.3), { scale: k }), thing('d', 'slice of bread', p(0, 0, 0.7), { scale: k })],
    play: (s) => {
      for (const id of ['b', 'c']) {
        s.run(EXAMPLES.INSERT, { self: 't', item: id });
        s.settle();
      }
      s.run(EXAMPLES.INSERT, { self: 't', item: 'd' });
      s.settle();
      const slots = s.anchors('t', 'slot');
      for (const id of ['b', 'c']) {
        const x = s.ent(id);
        const a = slots.find((q) => `@${q.name}` === x.anchor);
        if (!s.check(x.parent === 't' && !!a, `${id} is not in a slot (${x.parent}${x.anchor})`)) continue;
        // its principal box inside the opening: its middle on the slot across and along, sunk into it
        const here = s.at('t', a!);
        const c = s.centre(id);
        const ext = (a!.ext ?? [0, 0, 0]).map((v) => v * s.k);
        s.check(flat(here, c) <= Math.max(ext[0], ext[1]) / 2 + 1e-3, `${id} is ${flat(here, c).toFixed(3)} m off its slot's middle (opening ${ext[1].toFixed(3)} m)`);
        s.check(s.e.world.worldPos(x)[1] < here[1], `${id} does not go down into its slot`);
      }
      s.check(s.ent('b').anchor !== s.ent('c').anchor, 'both slices went into one slot');
      s.check(s.ent('d').parent === undefined, 'a third slice went in');
      s.check(s.said('t').join('|') === 'Full!', `the toaster said ${s.said('t').join('|')}`);
    },
  },
  {
    name: 'toast: the slider goes down its travel and up, the slices hop',
    covers: ['TOAST'],
    words: ['toaster', 'slice of bread'],
    scene: (p, k) => [thing('t', 'toaster', p(0, 0, 0), { scale: k }), thing('b', 'slice of bread', p(0, 0, 0), { scale: k, parent: 't', anchor: '@slot' }), thing('c', 'slice of bread', p(0, 0, 0), { scale: k, parent: 't', anchor: '@slot2' })],
    play: (s) => {
      const lever = sliderTravel(s, 't');
      s.run(EXAMPLES.TOAST, { self: 't' });
      s.settle(lever.see);
      s.check(lever.most >= 0.8 * lever.travel, `the slider moved ${lever.most.toFixed(3)} of its ${lever.travel.toFixed(3)} travel`);
      s.check(lever.now < 1e-6, 'the slider did not come back up');
      s.check(s.said('t').join('|') === 'Tick tick tick...|Ding!', `the toaster said ${s.said('t').join('|')}`);
      for (const id of ['b', 'c']) s.check(s.anims(id).includes('hop'), `${id} did not hop`);
    },
  },
  {
    name: 'sit: on a sofa, a horse, a rock and a chair, hips on the seat',
    covers: ['SIT'],
    todo: {
      reproportioned:
        "the seated pose rests the hip joint 0.8 thigh radii above the seat (seated.ts), which a re-proportioned sitter's thick thighs on short legs put past §4.4's 0.1 leg (the woman: 0.114)",
    },
    words: ['man', 'woman', 'fairy', 'sofa', 'chair', 'horse', 'rock'],
    scene: (p, k) => [
      thing('s', 'sofa', p(0, 0, 0), { scale: k }),
      thing('c', 'chair', p(4, 0, 0), { scale: k }),
      thing('h', 'horse', p(-4, 0, 0), { scale: k }),
      thing('r', 'rock', p(0, 0, -4), { scale: k }),
      thing('m1', 'man', p(0, 0, 3), { scale: k }),
      thing('m2', 'man', p(-4, 0, 3), { scale: k }),
      thing('m3', 'woman', p(2, 0, -3), { scale: k }),
      thing('f', 'fairy', p(4, 0, 3), { scale: k }),
    ],
    play: (s) => {
      const pairs: Array<[string, string]> = [['m1', 's'], ['m2', 'h'], ['m3', 'r'], ['f', 'c']];
      for (const [who, what] of pairs) s.run(EXAMPLES.SIT, { self: who, target: what });
      s.settle();
      for (const [who, what] of pairs) {
        const x = s.ent(who);
        const seat = s.anchors(what, 'seat').find((a) => `@${a.name}` === x.anchor);
        if (!s.check(x.parent === what && !!seat, `${who} is not on a seat of ${what} (${x.parent}${x.anchor})`)) continue;
        // the hip anchor within 0.1 leg above the seat, on its host part's top face, and the pelvis and thighs not in
        // that part (their middles: the seated pose lets a cushion give a little) (§4.4). The height is taken
        // from the seat anchor, where §7.3 puts the hip: an author seat sits a hair above its part (the chair's by
        // 1 mm, a tenth of the fairy's allowance)
        const face = s.point(what, seat!.on, [seat!.u[0], 0.5, seat!.u[2]])[1];
        s.check(Math.abs(s.at(what, seat!)[1] - face) <= 0.02 * s.leg(who), `${what}'s ${seat!.name} is off its part's top face`);
        const up = s.at(who, 'hip')[1] - s.at(what, seat!)[1];
        s.check(up >= -0.02 * s.leg(who) && up <= 0.1 * s.leg(who), `${who}'s hips are ${(up / s.leg(who)).toFixed(3)} legs above ${what}'s seat`);
        const f = s.fig(who);
        for (const q of f.parts.filter((q) => kindOf(f, q.name) === 'pelvis' || kindOf(f, q.name) === 'thigh')) {
          s.check(!s.inside(what, seat!.on, s.point(who, q.name, [0, 0, 0])), `${who}'s ${kindOf(f, q.name)} is in ${what}'s seat`);
        }
      }
      s.check(s.e.occupancy.entries().length === 0, `reservations left: ${s.e.occupancy.entries().join(' ')}`);
    },
  },
  {
    name: 'eat (quadruped): a dog, a cat and a horse eat bread off the floor',
    covers: ['EAT_QUAD'],
    words: ['dog', 'cat', 'horse', 'slice of bread'],
    scene: (p, k) => [
      thing('d', 'dog', p(0, 0, 0), { scale: k }),
      thing('b1', 'slice of bread', p(1.5, 0, 0.5), { scale: k }),
      thing('c', 'cat', p(-4, 0, 0), { scale: k }),
      thing('b2', 'slice of bread', p(-2.5, 0, 0.5), { scale: k }),
      thing('h', 'horse', p(0, 0, -5), { scale: k }),
      thing('b3', 'slice of bread', p(2, 0, -4), { scale: k }),
    ],
    play: (s) => {
      const pairs: Array<[string, string]> = [['d', 'b1'], ['c', 'b2'], ['h', 'b3']];
      const near = pairs.map(([who, item]) => closest(() => (s.e.world.has(item) ? dist(s.at(who, 'mouth'), s.e.world.worldPos(s.ent(item))) : Infinity)));
      for (const [who, item] of pairs) s.run(EXAMPLES.EAT_QUAD, { self: who, item });
      s.settle(() => near.forEach((n) => n.see()));
      pairs.forEach(([who, item], i) => {
        s.check(!s.e.world.has(item), `${who} did not eat ${item}`);
        // the mouth came down to the bread on the floor (a bow, §7.4)
        s.check(near[i].min < 0.1 * s.h(who), `${who}'s mouth came no closer than ${near[i].min.toFixed(3)} m to the bread`);
      });
    },
  },
  {
    name: 'eat: a boy and a man lift a watermelon in both arms and bite it; a baby, and a man at a melon too heavy for him, get down to bite its top; a man eats bread',
    covers: ['EAT', 'PICK_UP'],
    words: ['man', 'boy', 'baby', 'watermelon', 'slice of bread'],
    scene: (p, k) => [
      thing('y', 'boy', p(3, 0, -3), { scale: k }),
      thing('w1', 'watermelon', p(3, 0, -1), { scale: k }),
      thing('a', 'baby', p(-3, 0, -3), { scale: k }),
      thing('w2', 'watermelon', p(-3, 0, -1.5), { scale: k }),
      thing('m', 'man', p(-3, 0, 3), { scale: k }),
      thing('w3', 'watermelon', p(-3, 0, 5), { scale: k }),
      thing('g', 'man', p(-9, 0, 0), { scale: k }),
      thing('w4', 'watermelon', p(-9, 0, 2), { scale: 1.6 * k }),
      thing('n', 'man', p(3, 0, 3), { scale: k }),
      thing('b', 'slice of bread', p(3.6, 0, 3.6), { scale: k }),
    ],
    play: (s) => {
      const lift: Array<[string, string]> = [['y', 'w1'], ['m', 'w3']];
      const floor: Array<[string, string]> = [['a', 'w2'], ['g', 'w4']];
      const body = (w: string) => s.anchor(w, 'grip').on;
      const toMouth = lift.map(([who, w]) => closest(() => gap(s, w, body(w), s.at(who, 'mouth'))));
      const atMouth = lift.map(() => ({ seen: false }));
      const toTop = floor.map(([who, w]) => closest(() => dist(s.at(who, 'mouth'), s.at(w, 'top'))));
      for (const [who, item] of [...lift, ...floor, ['n', 'b']]) s.run(EXAMPLES.EAT, { self: who, item });
      s.settle(() => {
        toMouth.forEach((n) => n.see());
        toTop.forEach((n) => n.see());
        lift.forEach(([who, w], i) => (atMouth[i].seen ||= s.ent(w).parent === who && s.ent(w).anchor === '@mouth'));
      });
      for (const w of ['w1', 'w2', 'w3', 'w4']) s.check(s.ent(w).state.bitten === true, `${w} was not bitten`);
      // light enough for them (§2.1): picked up in both arms, raised to the mouth, and still held at the chest after
      lift.forEach(([who, w], i) => {
        const x = s.ent(w);
        s.check(atMouth[i].seen, `${who} never raised ${w} to the mouth`);
        s.check(toMouth[i].min <= 0.15 * s.hand(who), `${who}'s mouth came no closer than ${(toMouth[i].min / s.hand(who)).toFixed(2)} hands to ${w}`);
        if (!s.check(x.parent === who && x.anchor === '@chest', `${who} is not holding ${w} at the chest (${x.parent}${x.anchor})`)) return;
        for (const h of ['handL', 'handR']) {
          const d = gap(s, w, body(w), s.at(who, h));
          s.check(d <= 0.25 * s.hand(who), `${who}'s ${h} is ${(d / s.hand(who)).toFixed(2)} hands off ${w}`);
        }
      });
      // too heavy for them: left on the floor, and they get down to its top
      floor.forEach(([who, w], i) => {
        s.check(s.ent(w).parent === undefined, `${who} lifted ${w}, too heavy for them`);
        s.check(toTop[i].min <= 0.15 * s.hand(who), `${who}'s mouth came no closer than ${(toTop[i].min / s.hand(who)).toFixed(2)} hands to ${w}'s top`);
      });
      // bread is holdable: picked up, brought to the mouth and eaten
      s.check(!s.e.world.has('b'), 'the man did not eat the bread');
      s.check(s.said().filter((t) => t.startsWith('Nom')).length === 5, `said ${s.said().join('|')}`);
    },
  },
  {
    name: 'drink: a man drinks from a cup of tea',
    covers: ['DRINK'],
    words: ['man', 'cup'],
    scene: (p, k) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('c', 'cup', p(0.5, 0, 0.8), { scale: k })],
    // no set thing is drinkable: a cup with tea in it is
    setup: (e) => {
      const props = e.props;
      e.props = (x) => {
        const p = props(x);
        return p && x.word === 'cup' ? { ...p, flags: [...(p.flags ?? []), 'drinkable'] } : p;
      };
    },
    play: (s) => {
      s.run(EXAMPLES.DRINK, { self: 'm', item: 'c' });
      s.settle();
      s.check(s.ent('c').parent === 'm' && s.ent('c').anchor === '@handR', `the cup is at ${s.ent('c').parent}${s.ent('c').anchor}, not in his hand`);
      // a reach that brings a thing is not in the IK yet (engine/reach.ts): its declared fallback, the point clip
      s.check(s.played('m', 'point'), 'the cup was not brought up (no fallback played)');
      s.check(s.said('m').includes('Ahh!'), 'he did not drink');
    },
  },
  {
    name: 'open and close: a man opens a door, a refrigerator and a steel gate by their grips, and shuts the door and the refrigerator',
    covers: ['OPEN', 'CLOSE'],
    words: ['man', 'door', 'refrigerator', 'steel gate'],
    scene: (p, k) => [
      thing('d', 'door', p(0, 0, 0), { scale: k }),
      thing('m1', 'man', p(1, 0, 4), { scale: k }),
      thing('f', 'refrigerator', p(5, 0, 0), { scale: k }),
      thing('m2', 'man', p(6, 0, 4), { scale: k }),
      thing('l', 'steel gate', p(-5, 0, 0), { scale: k }),
      thing('m3', 'man', p(-4, 0, 3), { scale: k }),
    ],
    play: (s) => {
      const pairs: Array<[string, string]> = [['m1', 'd'], ['m2', 'f'], ['m3', 'l']];
      for (const [who, what] of pairs) s.run(EXAMPLES.OPEN, { self: who, target: what });
      s.settle();
      for (const [, what] of pairs) {
        const ops = Object.entries(s.ent(what).state).filter(([key, val]) => key.startsWith('op_') && val === true);
        s.check(ops.length > 0, `${what}: no mover reads open`);
        // the hinge the primary grip opens swung at least 80% of its range
        const swung = s.anchors(what, 'hinge').map((a) => hingeTurn(s, what, a) / Math.abs(a.m?.range ?? 100));
        s.check(Math.max(0, ...swung) >= 0.8, `${what}: swung ${Math.max(0, ...swung).toFixed(2)} of its range`);
      }
      // not the steel gate: of two leaves, `pick … primary` takes the nearer grip, which after the open is the shut
      // leaf's, so a close shuts nothing (the library's close wants the open one)
      const shut = pairs.slice(0, 2);
      for (const [who, what] of shut) s.run(FIXTURES.CLOSE, { self: who, target: what });
      s.settle();
      for (const [, what] of shut) {
        const open = Object.entries(s.ent(what).state).filter(([key, val]) => key.startsWith('op_') && val === true);
        s.check(open.length === 0, `${what}: ${open.map(([key]) => key).join(' ')} still read open`);
        const left = s.anchors(what, 'hinge').map((a) => hingeTurn(s, what, a) / Math.abs(a.m?.range ?? 100));
        s.check(Math.max(0, ...left) <= 0.2, `${what}: still ${Math.max(0, ...left).toFixed(2)} of its range open`);
      }
    },
  },
  {
    name: 'roll: a kick scooter rolls 1.5 lengths and back, its wheels turning by the distance',
    covers: ['ROLL'],
    words: ['kick scooter'],
    scene: (p, k) => [thing('k', 'kick scooter', p(0, 0, 0), { scale: k })],
    play: (s) => {
      let mid: { d: number; turns: Record<string, number> } | null = null;
      s.e.on((ev) => {
        if (ev.type === 'say' && ev.text === 'Whirr!') mid = { d: flat(s.ent('k').pos, [0, 0, 0]), turns: { ...(s.e.world.trans('k').wheels ?? {}) } };
      });
      s.run(EXAMPLES.ROLL, { self: 'k' });
      s.settle();
      if (!s.check(mid !== null, 'it never said Whirr!')) return;
      const { d, turns } = mid as unknown as { d: number; turns: Record<string, number> };
      s.check(d > 0.5 * s.k, `it rolled only ${d.toFixed(3)} m`);
      // each wheel's turn within 5% of distance ÷ (r × scale) (§4.4)
      for (const w of wheelsOf(s.fig('k'))) {
        const want = d / (w.r * s.k);
        s.check(Math.abs((turns[w.name] ?? 0) / want - 1) < 0.05, `${w.name} turned ${(turns[w.name] ?? 0).toFixed(2)} rad for ${want.toFixed(2)}`);
      }
      s.check(flat(s.ent('k').pos, [0, 0, 0]) < 1e-6, 'it did not roll back');
    },
  },
  {
    name: 'float up: the man, the fairy and the angel rise 0.4 of their height, flapping if they have wings',
    covers: ['FLOAT_UP'],
    words: ['man', 'fairy', 'angel'],
    scene: (p, k) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('f', 'fairy', p(3, 0, 0), { scale: k }), thing('a', 'angel', p(-3, 0, 0), { scale: k })],
    play: (s) => {
      const ids = ['m', 'f', 'a'];
      const peak: Record<string, number> = {};
      for (const id of ids) s.run(EXAMPLES.FLOAT_UP, { self: id });
      s.settle(() => ids.forEach((id) => (peak[id] = Math.max(peak[id] ?? 0, s.ent(id).pos[1]))));
      for (const id of ids) {
        s.check(Math.abs(peak[id] / (0.4 * s.h(id)) - 1) < 0.02, `${id} rose ${(peak[id] / s.h(id)).toFixed(3)} of its height`);
        s.check(Math.abs(s.ent(id).pos[1]) < 1e-6, `${id} did not come down`);
      }
      s.check(s.anims('m').includes('arms_up'), 'the man did not raise his arms');
      for (const id of ['f', 'a']) s.check(s.anims(id).includes('flap'), `${id} did not flap`);
    },
  },
  {
    name: 'pot: the cue ball rolls into the nearest pocket and comes back',
    covers: ['POT'],
    words: ['pool table'],
    todo: {
      reproportioned:
        "an opening's type follows its box's thinnest axis (anchors.ts openingDrafts), and the pool table's pockets (0.13 x 0.10 x 0.13) stretched per axis turn to `inside`: 3 of 6 pockets left",
    },
    scene: (p, k) => [thing('p', 'pool table', p(0, 0, 0), { scale: k })],
    play: (s) => {
      const f = s.fig('p');
      const ball = s.part('p', 'cueball');
      // the cue ball's middle at rest, figure units: the nearest pocket is where it must go
      const rest = solve(f).get(ball)!.T;
      const pockets = s.anchors('p', 'pocket');
      const g = restGeometry(f);
      const pocketAt = (a: FigAnchor): Vec3 => {
        const b = g.world.get(a.on)!;
        return [b.min[0] + (0.5 + a.u[0]) * (b.max[0] - b.min[0]), 0, b.min[2] + (0.5 + a.u[2]) * (b.max[2] - b.min[2])];
      };
      const nearest = Math.min(...pockets.map((a) => flat(pocketAt(a), rest)));
      let reached = Infinity;
      s.run(EXAMPLES.POT, { self: 'p' });
      s.settle(() => {
        const t = s.ent('p').pose?.[ball]?.t ?? [0, 0, 0];
        const at: Vec3 = [rest[0] + t[0], 0, rest[2] + t[2]];
        reached = Math.min(reached, ...pockets.map((a) => flat(pocketAt(a), at)));
      });
      s.check(pockets.length === 6, `${pockets.length} pockets`);
      s.check(reached < 0.05 * nearest + 1e-3, `the cue ball stopped ${reached.toFixed(3)} from a pocket (${nearest.toFixed(3)} away at rest)`);
      s.check(Math.hypot(...(s.ent('p').pose?.[ball]?.t ?? [0, 0, 0])) < 1e-6, 'the cue ball did not come back');
    },
  },
  {
    name: 'contact gestures: clap, salute and facepalm on the man, the boy, the baby and the fairy',
    covers: ['CLAP', 'SALUTE', 'FACEPALM'],
    words: ['man', 'boy', 'baby', 'fairy'],
    scene: (p, k) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('y', 'boy', p(2, 0, 0), { scale: k }), thing('a', 'baby', p(4, 0, 0), { scale: k }), thing('f', 'fairy', p(6, 0, 0), { scale: k })],
    play: (s) => {
      const ids = ['m', 'y', 'a', 'f'];
      for (const id of ids) s.run(EXAMPLES.CLAP, { self: id });
      s.settle();
      // a reach there and back three times is not in the IK yet (engine/reach.ts): its declared fallback, the clap
      // clip (the palms meeting on a direct reach is reach.test.ts's)
      for (const id of ids) s.check(s.played(id, 'clap'), `${id} did not clap`);
      const salute = ids.map((id) => closest(() => Math.min(dist(s.at(id, 'handR'), s.at(id, 'brow')), dist(s.at(id, 'handR'), s.at(id, 'templeR')))));
      for (const id of ids) s.run(EXAMPLES.SALUTE, { self: id });
      s.settle(() => salute.forEach((c) => c.see()));
      ids.forEach((id, i) => s.check(salute[i].min <= 0.15 * s.hand(id), `${id}'s salute stopped ${(salute[i].min / s.hand(id)).toFixed(2)} hands from the brow and temple`));
      const palm = ids.map((id) => closest(() => dist(s.at(id, 'handR'), s.at(id, 'face'))));
      for (const id of ids) s.run(EXAMPLES.FACEPALM, { self: id });
      s.settle(() => palm.forEach((c) => c.see()));
      ids.forEach((id, i) => s.check(palm[i].min <= 0.15 * s.hand(id), `${id}'s facepalm stopped ${(palm[i].min / s.hand(id)).toFixed(2)} hands from the face`));
    },
  },
  {
    name: "tip hat: the farmer brings his hat down to his hand, lifts and tips it",
    covers: ['TIP_HAT'],
    words: ['farmer'],
    scene: (p, k) => [thing('f', 'farmer', p(0, 0, 0), { scale: k })],
    play: (s) => {
      const hat = s.part('f', 'hat');
      const grip = s.anchors('f', 'grip').find((a) => a.on === hat || a.kind === 'hat')!;
      const near = closest(() => dist(s.at('f', 'handR'), s.at('f', grip)));
      let tip = 0;
      s.run(EXAMPLES.TIP_HAT, { self: 'f' });
      s.settle(() => {
        near.see();
        tip = Math.min(tip, s.ent('f').pose?.[hat]?.r?.[0] ?? 0);
      });
      // the brim's grip in the palm (the hat brought down to the hand, §7.4), then tipped 18 degrees
      s.check(near.min <= 0.15 * s.hand('f'), `the brim came no closer than ${(near.min / s.hand('f')).toFixed(2)} hands to his palm`);
      s.check(Math.abs(tip + 18) < 0.5, `the hat tipped ${tip.toFixed(1)} degrees`);
    },
  },
  {
    name: 'handshake: a man and a woman meet hand to hand',
    covers: ['HANDSHAKE'],
    words: ['man', 'woman'],
    scene: (p, k) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('w', 'woman', p(0, 0, 0.9), { scale: k, yaw: 180 })],
    play: (s) => {
      s.run(EXAMPLES.HANDSHAKE, { self: 'm', other: 'w' });
      s.settle();
      // a reach that meets another's hand is not in the IK yet (engine/reach.ts): its declared fallback, the wave
      s.check(s.played('m', 'wave'), 'no handshake (no fallback played)');
    },
  },
  {
    name: 'throw and catch: a hat thrown to a woman is caught; one thrown at a rock lands on it',
    covers: ['THROW', 'CATCH', 'PICK_UP'],
    words: ['man', 'woman', 'hat', 'rock'],
    scene: (p, k) => [
      thing('m', 'man', p(0, 0, 0), { scale: k }),
      thing('w', 'woman', p(0, 0, 4), { scale: k, yaw: 180 }),
      thing('h', 'hat', p(0.4, 0, 0.4), { scale: k }),
      thing('h2', 'hat', p(-0.4, 0, 0.4), { scale: k }),
      thing('r', 'rock', p(-4, 0, 0), { scale: k }),
    ],
    play: (s) => {
      s.run(EXAMPLES.THROW, { self: 'm', item: 'h', target: 'w' });
      s.settle();
      s.check(s.ent('h').parent === 'w' && s.ent('h').anchor === '@handR', `the hat is at ${s.ent('h').parent}${s.ent('h').anchor}, not in her hand`);
      s.check(s.said('w').includes('Got it!'), 'she did not catch it');
      s.run(EXAMPLES.THROW, { self: 'm', item: 'h2', target: 'r' });
      s.settle();
      // arrived within 0.5 × the target's width of its top (§4.4)
      const width = (s.fig('r').halfW * 2) * s.k;
      const off = flat(s.e.world.worldPos(s.ent('h2')), s.at('r', 'top'));
      s.check(off <= 0.5 * width, `the hat landed ${(off / width).toFixed(2)} rock widths from its top`);
      s.check(s.e.world.worldPos(s.ent('h2'))[1] > 0.5 * s.at('r', 'top')[1], 'the hat is not up on the rock');
      s.check(s.e.occupancy.entries().length === 0, `reservations left: ${s.e.occupancy.entries().join(' ')}`);
    },
  },
  {
    name: 'pick up: a sword by its grip in the right hand, a football to the chest',
    covers: ['PICK_UP'],
    words: ['man', 'sword', 'football'],
    scene: (p, k) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('s', 'sword', p(1.5, 0, 1.5), { scale: k }), thing('n', 'man', p(-3, 0, 0), { scale: k }), thing('b', 'football', p(-2.6, 0, 1.6), { scale: k })],
    play: (s) => {
      s.run(EXAMPLES.PICK_UP, { self: 'm', item: 's' });
      s.run(EXAMPLES.PICK_UP, { self: 'n', item: 'b' });
      s.settle();
      s.check(s.ent('s').parent === 'm' && s.ent('s').anchor === '@handR', `the sword is at ${s.ent('s').parent}${s.ent('s').anchor}`);
      s.check(s.ent('b').parent === 'n' && (s.ent('b').anchor === '@handR' || s.ent('b').anchor === '@chest'), `the football is at ${s.ent('b').parent}${s.ent('b').anchor}`);
    },
  },
  {
    name: 'rain dance: hops half a leg one way and a leg back, and it rains',
    covers: ['RAIN_DANCE'],
    words: ['man', 'girl'],
    scene: (p, k) => [thing('m', 'man', p(0, 0, 0), { scale: k }), thing('g', 'girl', p(3, 0, 0), { scale: k })],
    play: (s) => {
      const from = { m: [...s.ent('m').pos] as Vec3, g: [...s.ent('g').pos] as Vec3 };
      s.run(EXAMPLES.RAIN_DANCE, { self: 'm' });
      s.run(EXAMPLES.RAIN_DANCE, { self: 'g' });
      s.settle();
      for (const id of ['m', 'g'] as const) {
        const d = flat(s.ent(id).pos, from[id]);
        s.check(Math.abs(d / (0.5 * s.leg(id)) - 1) < 0.05, `${id} ended ${(d / s.leg(id)).toFixed(3)} legs from where it started`);
      }
      s.check(s.events.filter((ev) => ev.type === 'effect' && ev.name === 'rain').length === 2, 'it did not rain twice');
    },
  },
  {
    name: "the toaster's v2 clicks: toast, burnt toast, fresh bread",
    covers: ['TOASTER_V2'],
    words: ['toaster'],
    acts: { toaster: TOASTER_V2 },
    scene: (p, k) => [thing('t', 'toaster', p(0, 0, 0), { scale: k })],
    // the setup spawns full-size slices, which a quarter-size toaster's slots do not fit (§2.7): they stay empty, and
    // each click's steps on them find nobody there
    allow: (v) => (v === 'scale 0.25' ? ['NO_SLOT', 'EMPTY'] : []),
    play: (s) => {
      s.check(s.e.setupAct('t'), 'no setup');
      s.settle();
      const inSlots = () => s.e.world.children('t').map((c) => `${c.anchor}:${c.word}`).sort().join(' ');
      const seen = [inSlots()];
      for (let i = 0; i < 3; i++) {
        s.check(s.e.act('t'), `click ${i + 1} did not run`);
        s.settle();
        seen.push(inSlots());
      }
      const want = ['slice of bread', 'toast', 'burnt toast', 'slice of bread'].map((w) => (s.k < 1 ? '' : `@slot2:${w} @slot:${w}`));
      s.check(seen.join(' / ') === want.join(' / '), `the slots held ${seen.join(' / ')}`);
    },
  },
  {
    name: "the light switch's v2 click: its rocker and its pilot light toggle by anchor",
    covers: ['LIGHT_SWITCH_V2'],
    words: ['light switch'],
    acts: { 'light switch': LIGHT_SWITCH_V2 },
    scene: (p, k) => [thing('l', 'light switch', p(0, 0, 0), { scale: k })],
    play: (s) => {
      s.e.act('l');
      s.settle();
      const on = { ...s.ent('l').state };
      s.e.act('l');
      s.settle();
      const ops = Object.keys(on).filter((key) => key.startsWith('op_'));
      s.check(ops.length === 2, `${ops.length} movers switched`);
      for (const key of ops) s.check(on[key] === true && s.ent('l').state[key] === false, `${key} did not go on and off`);
    },
  },
  {
    name: "the door's v2 click: it swings open through its range by its grip, and shut",
    covers: ['DOOR_V2'],
    words: ['door'],
    acts: { door: DOOR_V2 },
    scene: (p, k) => [thing('d', 'door', p(0, 0, 0), { scale: k })],
    play: (s) => {
      const hinge = s.anchors('d', 'hinge')[0];
      let most = 0;
      s.e.act('d');
      s.settle(() => (most = Math.max(most, hingeTurn(s, 'd', hinge))));
      s.check(most >= 0.8 * Math.abs(hinge.m?.range ?? 100), `it swung ${most.toFixed(1)} of ${hinge.m?.range} degrees`);
      s.check(hingeTurn(s, 'd', hinge) < 1e-6, 'it did not swing shut');
    },
  },
  ...BODY_VERB_CASES,
  ...THING_VERB_CASES,
];

/* ----- running ----- */

export interface CaseResult {
  name: string;
  variant: ContractVariant;
  failures: string[];
  ms: number;
}

/** The coded warnings §4.4's `any` row fails on every subject. The rest are outcomes (§1.6), which fail a case
 *  only where it does not expect them. */
export const ALWAYS_FAILS: ReadonlySet<WarnCode> = new Set<WarnCode>(['ANCHOR_MISSING', 'ANCHOR_AMBIGUOUS', 'NAME_IN_SHARED', 'BIND_FAILED', 'STEP_SKIPPED', 'NO_CLIP', 'CLAMPED', 'BUDGET_STEPS', 'BUDGET_REACTIONS', 'BUDGET_DEPTH', 'BUDGET_BURNING']);

/** The outcomes a case expects on a variant. A re-proportioned body may be out of reach of what the stock one
 *  reaches (short arms on long legs, §1.7): its reach then plays the declared fallback, which §4.4 accepts. */
function allowed(c: ContractCase, v: ContractVariant): WarnCode[] {
  const own = typeof c.allow === 'function' ? c.allow(v) : (c.allow ?? []);
  return v === 'reproportioned' ? [...own, 'UNREACHABLE'] : own;
}

/** Run one case on one variant: its postconditions' failures, and any coded warning it does not allow. */
export function runCase(c: ContractCase, v: ContractVariant): CaseResult {
  const t0 = performance.now();
  const k = SCALE[v];
  const { figs, renames } = variantFigures(v, c.words, c.acts ?? {});
  const failures = withFigures(figs, () => {
    const e = world(...c.scene((x, y, z) => [x * k, y * k, z * k], k));
    c.setup?.(e);
    const s = new Scene(e, v, k, renames);
    try {
      c.play(s);
    } catch (err) {
      s.failures.push(`threw: ${(err as Error).message}`);
    }
    const ok = allowed(c, v);
    for (const w of s.warns) if (ALWAYS_FAILS.has(w.code) || !ok.includes(w.code)) s.failures.push(`warned ${w.code}: ${w.msg}`);
    return s.failures;
  });
  return { name: c.name, variant: v, failures, ms: performance.now() - t0 };
}

/* ----- programs every case leaves out ----- */

/** The fixtures no case covers: shared programs found in tests/unit/programs.fixtures.ts (the §10 examples and any
 *  verb library it re-exports) that no case names. Each gets the generic case below. */
export function uncovered(): Array<[string, Program]> {
  const named = new Set(CASES.flatMap((c) => c.covers));
  const out: Array<[string, Program]> = [];
  const seen = new Set<Program>();
  const add = (name: string, p: unknown) => {
    const prog = p as Program;
    if (!prog || typeof prog !== 'object' || (prog as { v?: number }).v !== 2 || !Array.isArray(prog.steps) || seen.has(prog)) return;
    seen.add(prog);
    if (!named.has(name)) out.push([name, prog]);
  };
  for (const [name, p] of Object.entries(EXAMPLES)) add(name, p);
  for (const [name, x] of Object.entries(FIXTURES)) {
    if (name === 'EXAMPLES') continue;
    add(name, x);
    // a verb library re-exported as a record of programs
    if (x && typeof x === 'object' && !Array.isArray(x) && !('v' in x) && !('click' in x)) for (const [n, p] of Object.entries(x as Record<string, unknown>)) add(n, p);
  }
  return out.filter(([, p]) => p.class === 'shared');
}

/** The set's words that can play a role, in set order (people first): the generic case's cast. */
const CAST = SET.filter((en) => !en.structure && getFigure(en.word)).map((en) => en.word);

/**
 * The generic case for a program no case covers: each role bound to the first set word that meets its needs, the
 * things in a row, the program run to the end. Postcondition: the `any` row of §4.4 (it binds, it ends, no coded
 * warning).
 */
export function genericCase(name: string, prog: Program): ContractCase | { name: string; unbound: string } {
  const probe = world(...CAST.map((w, i) => thing(`c${i}`, w, [i * 4, 0, 0])));
  const cast: Record<string, string> = {};
  for (const [role, need] of Object.entries(prog.roles)) {
    const pick = CAST.findIndex((w, i) => !Object.values(cast).includes(w) && needsMissing(probe, probe.world.get(`c${i}`)!, need).length === 0);
    if (pick < 0) return { name, unbound: `no set thing can play ${role}` };
    cast[role] = CAST[pick];
  }
  const roles = Object.keys(cast);
  return {
    name: `${prog.verb} (generic): ${roles.map((r) => `${r} ${cast[r]}`).join(', ')}`,
    covers: [name],
    words: [...new Set(Object.values(cast))],
    scene: (p, k) => roles.map((r, i) => thing(r, cast[r], p(i * 2.5 - 2.5, 0, i % 2 ? 1.5 : 0), { scale: k })),
    play: (s) => {
      s.run(prog, Object.fromEntries(roles.map((r) => [r, r])));
      s.settle();
    },
  };
}

/* ----- clip coverage per rig ----- */

/** Whole-body moves the engine plays itself, on any rig, with no clip (§7.3). */
const WHOLE_BODY = new Set<string>(ANIM.slice(0, 7));

/** Whether a figure's anchors and parts meet a role's rig, anchor and kind needs (flags are the props' business). */
function meets(f: Figure, need: Need | undefined): boolean {
  if (!need) return true;
  if (need.rig && !need.rig.includes(f.rig as never)) return false;
  const list = anchorsOf(f).list;
  for (const sel of need.anchors ?? []) {
    const [type, side] = sel.split(':');
    if (!list.some((a) => a.type === type && (!side || a.side === side))) return false;
  }
  const kinds = new Set(f.parts.map((q) => kindOf(f, q.name)));
  return (need.kinds ?? []).every((k) => kinds.has(k));
}

/** The canned clip a reach falls back to (engine/reach.ts, §7.4): what the step declares will play when the IK does
 *  not do the reach or nothing brings it within reach. */
function reachFallback(st: Record<string, unknown>, quad: boolean): string {
  const limb = st.limb as string;
  const to = typeof st.to === 'string' ? st.to : '';
  const own = to.startsWith('self@') || to.startsWith('self.');
  if (limb === 'hands') return 'clap';
  if (limb === 'footL' || limb === 'footR') return 'stomp';
  if (limb === 'head') return 'look';
  if (limb === 'mouth') return quad ? 'graze' : 'nod';
  if (own && /^self[@.](face|chin)$/.test(to)) return 'facepalm';
  if (own && /^self@(brow|temple[LR]?)/.test(to)) return 'salute';
  if (!own && /@hand/.test(to)) return 'wave';
  return 'point';
}

/** Gestures the program fixtures play on a figure: their `anim` steps and their reaches' declared fallbacks, for
 *  the roles the figure can fill. */
function programGestures(f: Figure): Array<{ name: string; prog: string }> {
  const out: Array<{ name: string; prog: string }> = [];
  const walk = (steps: readonly Step2[], prog: Program, key: string) => {
    for (const st of steps) {
      const a = st as unknown as Record<string, unknown>;
      const role = String(a.id ?? 'self').split(/[@.%]/)[0];
      if ((a.op === 'anim' || (a.op === 'reach' && !a.back)) && meets(f, prog.roles[role])) {
        if (a.op === 'anim' && typeof a.name === 'string') out.push({ name: a.name, prog: key });
        if (a.op === 'reach') out.push({ name: reachFallback(a, f.rig === 'quad'), prog: `${key}'s reach` });
      }
      for (const k of ['do', 'then', 'else']) if (Array.isArray(a[k])) walk(a[k] as Step2[], prog, key);
    }
  };
  for (const [key, p] of Object.entries(EXAMPLES)) walk(p.steps, p, key);
  return out;
}

/**
 * Clip coverage on one figure: every reaction a click can play exists for it and moves it; its legs (if any) walk
 * and run with a stride sampled from the clip; wings (if any) flap, hover and fly; and every gesture a program
 * fixture plays on it, or falls back to from a reach, is a clip it has or a whole-body move.
 */
export function clipCoverage(word: string, f: Figure): string[] {
  const out: string[] = [];
  const clips = clipsOf(f);
  const rest = solve(f);
  /** Whether a clip moves anything over its length (a joint, the root or a part's offset). */
  const moves = (name: string): boolean => {
    const c = clips.get(name)!;
    // nine samples at times no clip's period divides (a peck's sines are zero at whole eighths)
    for (let i = 0; i < 9; i++) {
      const pose = samplePose(f, name, ((i + 0.37) / 9) * c.dur);
      if (Math.hypot(...(pose.root ?? [0, 0, 0])) > 1e-4 || Math.hypot(...(pose.rootRot ?? [0, 0, 0])) > 1e-3) return true;
      const fr = solve(f, pose);
      for (const [n, r] of rest) {
        const q = fr.get(n);
        if (q && Math.hypot(q.T[0] - r.T[0], q.T[1] - r.T[1], q.T[2] - r.T[2]) > 1e-4 * f.heightM) return true;
      }
    }
    return false;
  };
  for (const r of new Set(reactionsFor(f))) {
    if (!clips.has(r)) out.push(`${word}: reaction ${r} has no clip`);
    else if (!moves(r)) out.push(`${word}: reaction ${r} moves nothing`);
  }
  const g = gaitOf(f);
  if (g && g.legs.length >= 2) {
    for (const name of ['walk', 'run']) {
      if (!clips.has(name)) out.push(`${word}: no ${name} clip for its ${g.plan} legs`);
      else if (!(strideOf(f, name) > 0)) out.push(`${word}: its ${name} clip has no stride`);
    }
  }
  if (g && (g.plan === 'fish' || g.plan === 'snake') && !clips.has('walk')) out.push(`${word}: no ${g.plan === 'fish' ? 'swim' : 'slither'} clip`);
  if (g?.wings.length) for (const name of ['flap', 'hover', 'fly']) if (!clips.has(name) || !moves(name)) out.push(`${word}: its wings have no ${name} clip that moves them`);
  for (const ges of programGestures(f)) {
    if (WHOLE_BODY.has(ges.name)) continue;
    const clip = clipForGesture(f, ges.name);
    if (!clip) out.push(`${word}: ${ges.prog} plays ${ges.name}, which it has no clip for`);
    else if (!moves(clip)) out.push(`${word}: ${ges.prog}'s ${ges.name} (${clip}) moves nothing`);
  }
  return out;
}

/** Clip coverage over the MVP set's figures. */
export function setClipCoverage(): string[] {
  return SET.filter((en) => !en.structure).flatMap((en) => {
    const f = getFigure(en.word);
    return f ? clipCoverage(en.word, f) : [`${en.word}: no catalog figure`];
  });
}
