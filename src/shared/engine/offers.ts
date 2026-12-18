/**
 * Offers (design §2.6): what an actor can do to the things around it, as one query. Jev's console buttons, minds
 * (§5) and the LLM's world line (`does:`, §6.1) all read it.
 *
 * The work is split by what changes. Each verb's needs are compiled once, per figure (or structure, or picture
 * word), against its anchors and props into a static table: for every program of the verb, in the order the
 * library tries them (rig-restricted first, §3.6), whether the thing can play `self` and whether it can play the
 * verb's other role (`target` when the verb has one, else its first other role: `item` in `eat`). A query then
 * looks up which role the offered thing fills:
 *
 *  - when the actor can be `self` (a person and `sit`, `eat`, `open`), the thing fills that other role; a role
 *    left over (throw's `item`, extinguish's `tool`) takes what the actor holds, and with nothing fit held there is
 *    no such offer;
 *  - otherwise, for the verbs that allow it, the thing fills `self` (the toaster's `insert` and `toast`): the actor
 *    only starts the verb (with hands, but for nosing a ball along), and an `item` role takes what the actor holds.
 *    With nothing held, the offer stands only when the item needs nothing (anything can be put in a toaster; only
 *    food can be fed to a dog), and it is not ok (`state`): no program binds without an item;
 *
 * The verbs are every library verb with a role a thing can fill (OFFER_VERBS, §8.4 1f), and with `acts` the
 * thing's own click acts. A verb that means nothing out of a state (put out, put down, get off) is offered only in
 * it. Each actor and thing pair's static part (which programs their needs allow) is compiled once (`pairOf`).
 *
 * and checks only what changes: free slots (occupancy, §1.8), open or closed, on fire, held by someone else,
 * distance, and the actor's own state (carried off, knocked out, hands full). A failed check keeps the offer with
 * `ok: false` and a `why`; a static need that fails makes no offer at all. Beyond the verbs' needs, what the actor's
 * body and strength allow makes no offer either (`capability`): a push on what would not budge, a light lit by hand,
 * a horse on a chair, a baby working a trapdoor.
 *
 * Results sort by score (descending), then distance, then id. The player stands in as a person (a biped with
 * hands, holding what they carry), so the world line can say what a person could do with each thing, and the
 * player's action buttons what they can do with what they look at.
 */
import { ablaze } from '../sim/flame';
import { FILL } from '../sim/liquids';
import type { Props } from '../props/schema';
import type { Entity, Vec3 } from '../types';
import type { Engine } from './index';
import type { Figure } from '../figure/types';
import type { Structure } from '../structure/types';
import type { Need, Program } from '../program/schema';
import { anchorRest, fitsAnchor, type FigAnchor } from '../figure/anchors';
import { canonicalCompare, partKinds } from '../figure/kinds';
import { getFigure } from '../figure/items';
import { toWorldAxes } from '../figure/pose';
import { principalExtents } from '../props/units';
import { movers, stateKey } from '../structure/joints';
import { rigOf } from '../program/bind';
import { anchorSetOf, canLift, itemExtents, massOf, LIFT_SHARE } from '../program/rel';
import { figureOfEntity } from './transform';
import { slotsOf } from './occupancy';
import { crownHeight } from './sizing';
import { DEG, rotateY } from './math';
import { PRIMARY_KINDS } from './tasks';
import { PLAYER_BODY } from './body';

export type OfferClass = 'act' | 'interact' | 'evil';
export type OfferWhy = 'no_slot' | 'too_big' | 'too_heavy' | 'unreachable' | 'busy' | 'state';

export interface Offer {
  /** Stable: `${verb}:${target}:${anchor ?? ''}`. */
  id: string;
  target: string;
  verb: string;
  /** The anchor the verb would use on the target: the seat it would take, the grip it would pull, the slot. */
  anchor?: string;
  /** The slot of that anchor it would take (occupancy, §1.8). */
  slot?: number;
  /** A motion aimed at something (swing, stab, throw); open, use, sit, talk; harming or stealing. */
  class: OfferClass;
  ok: boolean;
  why?: OfferWhy;
  /** Metres from the actor, along the ground. */
  dist: number;
  /** The static value of the verb for this actor and target. */
  utility: number;
  /** Utility in context: distance, the target's state, what the actor holds, recent commands. */
  score: number;
  /** Who plays which role when the offer is taken (role -> entity id, `player` for the player): `call` or
   *  `runProgram` with these. An `item` the actor does not hold yet is left out. */
  roles: Record<string, string>;
}

export interface OfferQuery {
  /** One thing (the radius is ignored). */
  target?: string;
  /** Everything within this many metres of the actor (default 8). */
  radius?: number;
  verbs?: string[];
  classes?: OfferClass[];
  /** A mind's reflex: only offers that are ok, at most 8 unless `limit` says otherwise. */
  reflex?: boolean;
  limit?: number;
  /** Offer each thing's own click acts too, as verb `click` (default off: the world line and model checks want
   *  verbs a `call` can name). */
  acts?: boolean;
}

/** How an offered verb is valued and checked (§2.6). */
export interface OfferVerb {
  cls: OfferClass;
  /** The static value of the verb, 0 to 1. */
  utility: number;
  /** The thing may play `self` with the actor only starting it (the toaster's insert and toast, a dog fed what the
   *  actor holds, a ball rolled). Off for verbs whose self is the one who does it (a woman does not put down what
   *  the man holds). Starting it takes hands, unless `anyStarter` (a dog noses a ball along). */
  thingSelf?: boolean;
  anyStarter?: boolean;
  /** The dynamic check when the verb has none of its own: `reach` (the thing's foot within what the actor reaches
   *  up to, and not held by someone else), or `none`. Default `reach`. */
  check?: 'reach' | 'none';
  /** Extra needs on the role the thing fills, for the offer only: what the verb's own needs admit but no one
   *  would offer (pressing a door). The program's needs are unchanged. */
  offerNeed?: Need;
  /** Any thing at all fills its role, so it says nothing about the thing (walk up to it, push it): the world
   *  line's `does:` leaves it out. */
  generic?: boolean;
}

/**
 * Every library verb with a role a thing can fill, and what it is worth (§2.6, §8.4 1f). `act` is a motion aimed at
 * something (throw, push); `interact` is using a thing or being with someone (open, sit, ride, press, give, hug,
 * eat); `evil` is harming or stealing, which no offered verb does. Not offered: `catch` (a reaction: `throw`
 * calls it, with a `from` no thing can fill), `melt` (the kernel's, §2.4), and the verbs a body does alone
 * (stand_up, wave, dance...), which have no role a thing fills.
 */
export const OFFER_VERBS: Readonly<Record<string, OfferVerb>> = {
  insert: { cls: 'interact', utility: 0.8, thingSelf: true },
  toast: { cls: 'interact', utility: 0.7, thingSelf: true },
  sit: { cls: 'interact', utility: 0.6 },
  open: { cls: 'interact', utility: 0.6 },
  eat: { cls: 'interact', utility: 0.6, thingSelf: true },
  close: { cls: 'interact', utility: 0.4 },
  pick_up: { cls: 'interact', utility: 0.4 },
  // the 1d library (§8.4)
  ride: { cls: 'interact', utility: 0.7 },
  mount: { cls: 'interact', utility: 0.5 },
  dismount: { cls: 'interact', utility: 0.5 },
  drink: { cls: 'interact', utility: 0.6, thingSelf: true },
  switch: { cls: 'interact', utility: 0.6, offerNeed: { not: ['alive', 'wearable'] } },
  // a hinge alone is a door or a lid: those open and close, they are not pressed or toggled. Nobody works a person
  // or an animal's parts (a blacksmith's glowing hammer), nor a coat's zip, but to open it
  press: { cls: 'interact', utility: 0.45, offerNeed: { not: ['openable', 'alive', 'wearable'] } },
  toggle: { cls: 'interact', utility: 0.5, offerNeed: { not: ['openable', 'alive', 'wearable'] } },
  operate: { cls: 'interact', utility: 0.4, offerNeed: { not: ['alive', 'wearable'] } },
  pull: { cls: 'interact', utility: 0.4, offerNeed: { not: ['alive'] } },
  turn: { cls: 'interact', utility: 0.4, offerNeed: { not: ['alive', 'wearable'] } },
  give: { cls: 'interact', utility: 0.6 },
  // with someone alive, who shakes or hugs back (not a doll)
  handshake: { cls: 'interact', utility: 0.5, offerNeed: { flags: ['alive'] } },
  hug: { cls: 'interact', utility: 0.5, offerNeed: { flags: ['alive'] } },
  fetch: { cls: 'interact', utility: 0.5, check: 'none' },
  put_down: { cls: 'interact', utility: 0.4 },
  drop: { cls: 'interact', utility: 0.3 },
  carry: { cls: 'interact', utility: 0.35, check: 'none' },
  roll: { cls: 'interact', utility: 0.4, thingSelf: true, anyStarter: true },
  extinguish: { cls: 'interact', utility: 0.9, check: 'none' },
  walk: { cls: 'interact', utility: 0.15, check: 'none', generic: true },
  run: { cls: 'interact', utility: 0.1, check: 'none', generic: true },
  throw: { cls: 'act', utility: 0.5, check: 'none' },
  push: { cls: 'act', utility: 0.35, generic: true },
};

/** A thing's own click acts (§3.6, figure/set-acts.ts), offered with `acts: true` as verb `click`: the thing plays
 *  its next click program, the actor only starts it. Using a thing, so `interact`. */
export const CLICK_OFFER: Readonly<OfferVerb> = { cls: 'interact', utility: 0.5, thingSelf: true, check: 'none' };

/** Library verbs with a role a thing could fill that are deliberately not offered (see OFFER_VERBS): the reactions,
 *  and what a command asks for but nobody does unasked (whirling a thing over one's head, a blow with `strike`, the
 *  pranks: the evil button offers those itself, program/mischief.ts). Fire and water by hand (ignite, fill, pour,
 *  empty) have their own buttons, which know the flame is lit and the vessel full (engine/player-actions.ts). */
export const NOT_OFFERED: ReadonlySet<string> = new Set(['catch', 'melt', 'ignite', 'fill', 'pour', 'empty', 'whirl', 'strike', 'attract', 'phone', 'photograph', 'play_music', 'record', 'avoid', 'recoil', 'slap_back', 'smack_butt', 'fart_at', 'moon', 'wedgie', 'wet_willy', 'flip_off', 'swear_at', 'burp_at', 'noogie', 'spit_at', 'fake_sneeze', 'spitball', 'raspberry', 'spank', 'tickle', 'raspberry_tummy', 'steal_dummy', 'boop', 'pull_tail', 'belly_rub', 'fake_throw', 'stroke_backwards', 'flick', 'blow_away']);

/** Where a radius query looks when it is given none. */
export const DEFAULT_RADIUS = 8;
/** A thing a command touched this recently scores a little lower (minds don't redo what was just done). */
const RECENT_S = 10;
const HOLDING = new Set(['hand', 'chest', 'mouth']);

/* ----- the static table ----- */

/** What a thing has that needs ask for: anchor types (`slot`, and with side `hand:r`), flags, rig, part kinds. */
interface Caps {
  types: Set<string>;
  flags: Set<string>;
  rig: string;
  kinds: Set<string>;
}

function meets(c: Caps, need: Need | undefined): boolean {
  if (!need) return false;
  for (const sel of need.anchors ?? []) if (!c.types.has(sel)) return false;
  for (const f of need.flags ?? []) if (!c.flags.has(f)) return false;
  for (const f of need.not ?? []) if (c.flags.has(f)) return false;
  if (need.rig?.length && !(need.rig as string[]).includes(c.rig)) return false;
  for (const k of need.kinds ?? []) if (!c.kinds.has(k)) return false;
  return true;
}
const needsNothing = (n: Need | undefined) => !n || !(n.anchors?.length || n.flags?.length || n.not?.length || n.rig?.length || n.kinds?.length);

/** A mover an anchor works: a figure part's (`op_<part>`, its mover's `on` by default) or a structure's state key. */
export interface MoverRef {
  part: string;
  /** A structure's state key; absent for figures. */
  key?: string;
  on0: boolean;
}

/** A control on a thing: the anchor, the mover it works and the kind of part that moves (a door, a button). */
interface Control {
  a: FigAnchor;
  mover: MoverRef;
  kind?: string;
  /** A slider that moves down (a toaster's lever, a nail): pressed or pushed down, not pulled or turned. */
  down?: boolean;
}

interface GripInfo {
  a: FigAnchor;
  /** Where it ranks for `pick … primary`: by what it opens, door first (tasks.ts PRIMARY_KINDS). */
  rank: number;
  mover: MoverRef;
  /** Its rest point in the thing's own frame (figure space, or structure-local metres), at scale 1. */
  rest: Vec3;
}

/** A thing's compiled entry: its caps, which roles of each verb's programs it can play, and the anchors the
 *  dynamic checks read. */
interface ThingInfo {
  caps: Caps;
  /** Per offer verb, per program (in the library's order): can it be `self`, can it be the other role. */
  /** By the verb's index in the table. */
  verbs: Array<{ self: boolean[]; other: boolean[] }>;
  seats: FigAnchor[];
  /** Decks to stand on (a scooter's), which `mount` and `ride` take when there is no seat. */
  stands: FigAnchor[];
  slots: FigAnchor[];
  /** The room inside (a microwave's, a refrigerator's), and an open top's mouth (a bucket's) when it is a
   *  container that is not alive. */
  insides: FigAnchor[];
  mouths: FigAnchor[];
  grips: GripInfo[];
  sliders: Control[];
  hinges: Control[];
  spinners: Control[];
  lights: Control[];
  /** Its mouth's height at scale 1 (what a quadruped drinks at, what it drinks from), when it has one. */
  mouthY?: number;
  /** The first grip's name (what `pick_up` holds it by). */
  grip?: string;
  /** Crown height and arm reach at scale 1 (what it can reach up to). */
  crown: number;
  reach: number;
  /** Its unit's principal extents at scale 1 (§2.7), when it has one. */
  unit?: Vec3;
  /** How many click programs its own act has (§3.6). */
  clicks: number;
}

interface VerbEntry {
  /** Its index in the table (what a thing's entry is indexed by). */
  idx: number;
  verb: string;
  cls: OfferClass;
  utility: number;
  progs: Program[];
  /** The role the thing fills when the actor is `self`: `target`, else the first other role; null when the
   *  program has no other role. */
  other: Array<string | null>;
  /** The roles left when the actor is `self` and the thing `other`: what the actor holds fills them (an `item` to
   *  throw or give, a `tool` to put a fire out with); more than one, and the program is not offered that way. */
  rest: string[][];
  /** Whether the thing can be `self` with the actor only starting it: the verb allows it and every other role is
   *  `item`. */
  selfable: boolean[];
  anyStarter: boolean;
  check: 'reach' | 'none';
  offerNeed?: Need;
  generic: boolean;
}

interface Table {
  version: number;
  verbs: VerbEntry[];
  byFig: WeakMap<Figure, ThingInfo>;
  byStruct: WeakMap<Structure, ThingInfo>;
  byPic: Map<string, ThingInfo>;
  player: ThingInfo;
  /** Per actor entry, per thing entry: the verbs they could do together and in which programs (`pairOf`). */
  pairs: WeakMap<ThingInfo, WeakMap<ThingInfo, Pair[]>>;
}

/** A verb an actor and a thing could do together: the programs where the actor is self and the thing the other
 *  role (`as`), and those where the thing is self and the actor only starts it (`ts`), each in the library's order. */
interface Pair {
  v: VerbEntry;
  as: number[];
  ts: number[];
}

const tables = new WeakMap<Engine, Table>();

/** The engine's table, rebuilt when its verb library changes. */
function tableOf(engine: Engine): Table {
  const hit = tables.get(engine);
  if (hit && hit.version === engine.programs.version) return hit;
  const verbs: VerbEntry[] = [];
  for (const [verb, info] of Object.entries(OFFER_VERBS)) {
    const progs = engine.programs.candidates(verb);
    if (!progs.length) continue;
    const others = progs.map((p) => Object.keys(p.roles).filter((r) => r !== 'self'));
    const other = others.map((roles) => (roles.includes('target') ? 'target' : (roles[0] ?? null)));
    const rest = others.map((roles, i) => roles.filter((r) => r !== other[i]));
    const selfable = progs.map((p) => !!info.thingSelf && Object.keys(p.roles).every((r) => r === 'self' || r === 'item'));
    verbs.push({ idx: verbs.length, verb, cls: info.cls, utility: info.utility, progs, other, rest, selfable, check: info.check ?? 'reach', anyStarter: !!info.anyStarter, generic: !!info.generic, ...(info.offerNeed ? { offerNeed: info.offerNeed } : {}) });
  }
  const t: Table = { version: engine.programs.version, verbs, byFig: new WeakMap(), byStruct: new WeakMap(), byPic: new Map(), player: null as unknown as ThingInfo, pairs: new WeakMap() };
  t.player = compile(t, PLAYER_CAPS, [], null, null, 1.7, 0.7);
  tables.set(engine, t);
  return t;
}

/** The player, as offers see them: a person with hands, feet and a mouth, holding nothing. */
const PLAYER_CAPS: Caps = {
  types: new Set(['hand', 'hand:l', 'hand:r', 'foot', 'foot:l', 'foot:r', 'hip', 'chest', 'head', 'face', 'mouth', 'base', 'top']),
  flags: new Set(['alive']),
  rig: 'biped',
  kinds: new Set(['head', 'torso', 'pelvis', 'upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot']),
};

function compile(t: Table, caps: Caps, list: readonly FigAnchor[], e: Entity | null, fig: Figure | null, crown: number, reach: number): ThingInfo {
  const verbs = t.verbs.map((v) => ({
    self: v.progs.map((p) => meets(caps, p.roles.self)),
    other: v.progs.map((p, i) => (v.other[i] && v.rest[i].length <= 1 ? meets(caps, p.roles[v.other[i]!]) && (!v.offerNeed || meets(caps, v.offerNeed)) : false)),
  }));
  const grips: GripInfo[] = [];
  const controls: Record<'slider' | 'hinge' | 'spinner' | 'light', Control[]> = { slider: [], hinge: [], spinner: [], light: [] };
  let mouthY: number | undefined;
  if (e) {
    const kinds = fig ? partKinds(fig) : null;
    const kindOf = (m: MoverRef) => kinds?.get(m.part)?.kind;
    for (const a of list) {
      if (a.type === 'grip') grips.push({ a, rank: openerRank(e, fig, a), mover: moverOf(e, fig, a), rest: restOf(e, fig, a) });
      else if (a.type === 'slider' || a.type === 'hinge' || a.type === 'spinner' || a.type === 'light') {
        const mover = moverOf(e, fig, a);
        const m = fig?.parts.find((p) => p.name === mover.part)?.mover;
        const down = m?.kind === 'slide' && m.axis === 'y' && (m.amount ?? 0) < 0;
        controls[a.type].push({ a, mover, kind: kindOf(mover), ...(down ? { down } : {}) });
      } else if (a.type === 'mouth' && mouthY === undefined) mouthY = restOf(e, fig, a)[1];
    }
    // canonical order is the list's; the rank comes first, as `pick … primary` has it (ties: nearest, at query)
    grips.sort((x, y) => x.rank - y.rank);
  }
  return {
    caps,
    verbs,
    seats: list.filter((a) => a.type === 'seat'),
    stands: list.filter((a) => a.type === 'stand'),
    slots: list.filter((a) => a.type === 'slot'),
    insides: list.filter((a) => a.type === 'inside'),
    mouths: caps.flags.has('container') && !caps.flags.has('alive') ? list.filter((a) => a.type === 'mouth') : [],
    grips,
    sliders: controls.slider,
    hinges: controls.hinge,
    spinners: controls.spinner,
    lights: controls.light,
    ...(mouthY !== undefined ? { mouthY } : {}),
    grip: list.find((a) => a.type === 'grip')?.name,
    crown,
    reach,
    clicks: fig?.act?.v2?.click.length ?? 0,
  };
}

/** A thing's entry: by figure, by structure, else by word and kind (a picture). */
function infoOf(engine: Engine, t: Table, e: Entity): ThingInfo {
  if (e.structure) {
    let info = t.byStruct.get(e.structure);
    if (!info) t.byStruct.set(e.structure, (info = compileEntity(engine, t, e, null)));
    return info;
  }
  const fig = figureOfEntity(e);
  if (fig) {
    let info = t.byFig.get(fig);
    if (!info) t.byFig.set(fig, (info = compileEntity(engine, t, e, fig)));
    return info;
  }
  const key = `${e.kind}|${e.word}`;
  let info = t.byPic.get(key);
  if (!info) t.byPic.set(key, (info = compileEntity(engine, t, e, null)));
  return info;
}

function compileEntity(engine: Engine, t: Table, e: Entity, fig: Figure | null): ThingInfo {
  const list = anchorSetOf(e)?.set.list ?? [];
  const types = new Set<string>();
  for (const a of list) {
    types.add(a.type);
    if (a.side) types.add(`${a.type}:${a.side}`);
  }
  const kinds = new Set<string>();
  if (fig) for (const tag of partKinds(fig).values()) kinds.add(tag.kind);
  const props = engine.props(e);
  const caps: Caps = { types, flags: new Set(props?.flags ?? []), rig: rigOf(e), kinds };
  const crown = fig ? crownHeight(fig) : e.structure ? e.structure.bounds.h : e.heightM;
  const reachOf = list.find((a) => a.type === 'hand' && a.m?.reach !== undefined)?.m?.reach;
  const info = compile(t, caps, list, e, fig, crown, reachOf ?? crown * 0.3);
  if (fig && props?.unit) {
    const unit = getFigure(`${fig.key}#${props.unit}`);
    if (unit) info.unit = principalExtents(unit);
  }
  return info;
}

/** The kind of what a grip opens, ranked as `pick … primary` ranks it (tasks.ts PickTask). */
export function openerRank(e: Entity, fig: Figure | null, a: FigAnchor): number {
  let k: string | undefined;
  if (e.structure) k = /^door/.test(a.on) ? 'door' : /^window/.test(a.on) ? 'hatch' : /^gate/.test(a.on) ? 'gate' : undefined;
  else if (fig) {
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    const kinds = partKinds(fig);
    for (let p = byName.get(a.on); p; p = p.parent ? byName.get(p.parent) : undefined) {
      const pk = kinds.get(p.name)?.kind;
      if (pk && PRIMARY_KINDS.includes(pk)) {
        k = pk;
        break;
      }
      if (p.mover) {
        k = pk;
        break;
      }
    }
  }
  const i = k ? PRIMARY_KINDS.indexOf(k) : -1;
  return i < 0 ? PRIMARY_KINDS.length : i;
}

/** The mover an anchor works (§3.2): the first part up its host's tree with a mover, else its host (a derived
 *  mechanism); on a structure, the mover or joint its `on` names. */
export function moverOf(e: Entity, fig: Figure | null, a: FigAnchor): MoverRef {
  if (e.structure) {
    const s = e.structure;
    const j = s.joints?.find((x) => x.id === a.on);
    const m = movers(s).find((x) => x.name === a.on);
    return { part: a.on, key: j ? stateKey(j.follow ?? j.id) : (m?.key ?? stateKey(a.on)), on0: false };
  }
  if (fig) {
    const byName = new Map(fig.parts.map((p) => [p.name, p]));
    for (let p = byName.get(a.on); p; p = p.parent ? byName.get(p.parent) : undefined) if (p.mover) return { part: p.name, on0: !!p.mover.on };
  }
  return { part: a.on, on0: false };
}

/** Whether a mover is on (open, down, lit) now. */
export function moverOn(e: Entity, m: MoverRef): boolean {
  if (m.key) return e.state[m.key] === true;
  const v = e.state[`op_${m.part}`];
  return typeof v === 'boolean' ? v : m.on0;
}

function restOf(e: Entity, fig: Figure | null, a: FigAnchor): Vec3 {
  return fig ? anchorRest(fig, a) : [a.u[0], a.u[1], a.u[2]];
}

/** The verbs an actor and a thing could do together, compiled once per pair of entries: what the static needs
 *  allow, so a query only runs the dynamic checks. */
function pairOf(t: Table, a: ThingInfo, info: ThingInfo): Pair[] {
  let byThing = t.pairs.get(a);
  if (!byThing) t.pairs.set(a, (byThing = new WeakMap()));
  let list = byThing.get(info);
  if (list) return list;
  list = [];
  const hands = a.caps.types.has('hand');
  // a nudge or a tap with no hands is for a person or a four-legged animal: a goldfish does not set a car rolling
  const nudges = a.caps.rig === 'biped' || a.caps.rig === 'quad';
  for (const v of t.verbs) {
    const A = a.verbs[v.idx];
    const T = info.verbs[v.idx];
    const as: number[] = [];
    const ts: number[] = [];
    for (let i = 0; i < v.progs.length; i++) {
      if (A.self[i] && T.other[i]) as.push(i);
      if (T.self[i] && v.selfable[i] && (hands || (v.anyStarter && nudges))) ts.push(i);
    }
    if (as.length || ts.length) list.push({ v, as, ts });
  }
  byThing.set(info, list);
  return list;
}

/* ----- the query ----- */

interface Ctx {
  engine: Engine;
  table: Table;
  actor: Entity | null;
  ainfo: ThingInfo;
  apos: Vec3;
  /** What it can reach up to, metres above its ground: crown and arm reach for hands, crown for a mouth. */
  handTop: number;
  mouthTop: number;
  /** The actor's height (what is too big to pick up). */
  height: number;
  /** What the actor holds (in a hand, at the chest, in the mouth), in id order. */
  held: Entity[];
  /** The first held thing's caps (what roles it can fill), when it holds one. */
  heldCaps: Caps | null;
  /** Offer click acts too. */
  acts: boolean;
  /** The actor has hands (to start a thing's own verb: a toaster's lever, a click). */
  hands: boolean;
  /** The thing being looked at, and what the checks read of it, each found once (NaN, undefined: not yet). */
  cur: { id: string; lift: number; holder: Entity | null | undefined };
  /** The actor is carried off or knocked out: it can do nothing. */
  busy: boolean;
  /** The actor's mass in kg (the player's, a person's). */
  mass: number;
  /** A person small enough to be carried (a baby, a fairy): it does not work things, shove them or set them going. */
  carried: boolean;
  kids: Map<string, Entity[]>;
}

function rootOf(engine: Engine, e: Entity): Entity {
  let r = e;
  for (let i = 0; i < 16 && r.parent; i++) {
    const p = engine.world.get(r.parent);
    if (!p) break;
    r = p;
  }
  return r;
}

/** The holder a thing is held by (attached at a hand, chest or mouth anchor), if any. */
function holderOf(engine: Engine, e: Entity): Entity | null {
  if (!e.parent || !e.anchor?.startsWith('@')) return null;
  const p = engine.world.get(e.parent);
  if (!p) return null;
  const name = e.anchor.slice(1);
  const a = anchorSetOf(p)?.set.list.find((x) => x.name === name);
  return a && HOLDING.has(a.type) ? p : null;
}

/** Whether a thing of these extents is too big for a body of height `h` to hold: the arms go round its thinnest
 *  way (no more than half their height) and across its middle side (no more than 0.8 of it), and it may be longer
 *  than they are tall (a snake, a spear, a ladder), up to 1.6 of their height. */
export function tooBigToHold(ext: readonly number[], h: number): boolean {
  const s = [...ext].sort((a, b) => a - b);
  return s[0] > 0.5 * h || s[1] > 0.8 * h || s[2] > 1.6 * h;
}

/** How many hold an anchor's slots, and whether `who` is one of them (reservations, then attached things). */
function occupants(c: Ctx, id: string, name: string): { n: number; mine: boolean } {
  const r = c.engine.occupancy.reserved(id, name);
  const at = `@${name}`;
  let n = r.length;
  let mine = !!c.actor && r.includes(c.actor.id);
  for (const k of c.kids.get(id) ?? []) {
    if (k.anchor !== at || r.includes(k.id)) continue;
    n++;
    if (c.actor && k.id === c.actor.id) mine = true;
  }
  return { n, mine };
}

/** A free slot of an anchor for the actor: the slot index it would take, or null when they are all taken. */
function freeSlot(c: Ctx, id: string, a: FigAnchor): number | null {
  const slots = slotsOf(a);
  const o = occupants(c, id, a.name);
  if (o.mine) return 0;
  return o.n < slots ? o.n : null;
}

/** Height above the ground under it, of a thing's feet (attached things: where they ride). */
function liftOf(engine: Engine, e: Entity): number {
  const w = engine.world;
  const p = e.parent ? w.worldPos(e) : e.pos;
  return p[1] - w.ground(p[0], p[2]);
}

/** The thing's lift and holder, for the checks: found once per thing a query looks at. */
function liftOfCur(c: Ctx, e: Entity): number {
  if (c.cur.id !== e.id) c.cur = { id: e.id, lift: NaN, holder: undefined };
  if (Number.isNaN(c.cur.lift)) c.cur.lift = liftOf(c.engine, e);
  return c.cur.lift;
}
function holderOfCur(c: Ctx, e: Entity): Entity | null {
  if (c.cur.id !== e.id) c.cur = { id: e.id, lift: NaN, holder: undefined };
  if (c.cur.holder === undefined) c.cur.holder = holderOf(c.engine, e);
  return c.cur.holder;
}

/** Whether a held thing fits a free slot of the target, whole or one unit of it (§2.7): the slot, or null. */
function fitSlot(c: Ctx, target: Entity, slots: FigAnchor[], item: Entity): FigAnchor | null {
  const free = slots.filter((a) => freeSlot(c, target.id, a) !== null);
  const whole = itemExtents(item);
  for (const a of free) if (fitsAnchor(a, whole, target.scale)) return a;
  const unit = infoOf(c.engine, c.table, item).unit;
  if (unit) {
    const u: Vec3 = [unit[0] * item.scale, unit[1] * item.scale, unit[2] * item.scale];
    for (const a of free) if (fitsAnchor(a, u, target.scale)) return a;
  }
  return null;
}

interface Verdict {
  why?: OfferWhy;
  anchor?: string;
  slot?: number;
  /** Added to the utility for the score: what the actor holds, the thing's state. */
  bonus?: number;
  roles?: Record<string, string>;
  /** Not an offer at all in this state: the verb means nothing without it (putting out what does not burn,
   *  putting down what one does not hold, getting off what one is not on). */
  none?: boolean;
}

/** The checks for what changes, verb by verb, with the thing in `role`. */
function check(c: Ctx, v: VerbEntry, role: string, thing: Entity, info: ThingInfo): Verdict {
  const engine = c.engine;
  // what the actor holds is not walked to, pushed or thrown at
  if ((v.check === 'none' || v.generic) && role !== 'self' && role !== 'item' && c.actor && holderOfCur(c, thing)?.id === c.actor.id) return { none: true };
  // a baby or a fairy does not work a thing, shove it or set it going
  if (c.carried && WORKS.has(v.verb)) return { none: true };
  const capable = capability(c, v, role, thing, info);
  if (capable) return capable;
  switch (v.verb) {
    case 'sit': {
      if (c.actor?.parent === thing.id && info.seats.some((a) => c.actor!.anchor === `@${a.name}`)) return { why: 'state' };
      for (const a of info.seats) {
        const s = freeSlot(c, thing.id, a);
        if (s !== null) return { anchor: a.name, slot: s };
      }
      return { why: 'no_slot', ...(info.seats[0] ? { anchor: info.seats[0].name } : {}) };
    }
    case 'open':
    case 'close': {
      const g = primaryGrip(c, thing, info);
      if (!g) return { why: 'state' };
      const open = moverOn(thing, g.mover);
      if (open === (v.verb === 'open')) return { why: 'state', anchor: g.a.name };
      const y = liftOfCur(c, thing) + g.rest[1] * thing.scale;
      return y > c.handTop ? { why: 'unreachable', anchor: g.a.name } : { anchor: g.a.name };
    }
    case 'pick_up': {
      const at = { anchor: info.grip ?? 'top' };
      if ((thing.parent && c.actor && thing.parent === c.actor.id) || (!c.actor && thing.id === engine.world.player.held)) return { why: 'state', ...at };
      const holder = holderOfCur(c, thing);
      if (holder && holder.id !== c.actor?.id) return { why: 'busy', ...at };
      if (c.held.length) return { why: 'busy', ...at };
      // too big to get the arms round (a chair is not, for a boy), else too heavy for them (§2.1: 0.4 of their mass).
      // What the arms go round is its girth, not its length: a long thin thing (a snake, a spear, a broom) is held
      // by its middle or its handle, up to well over the lifter's height
      if (tooBigToHold(itemExtents(thing), c.height)) return { why: 'too_big', ...at };
      if (c.actor && !canLift(engine, c.actor, thing)) return { why: 'too_heavy', ...at };
      return liftOfCur(c, thing) > c.handTop ? { why: 'unreachable', ...at } : at;
    }
    case 'eat': {
      if (role === 'self') return { bonus: 0.2 };
      const holder = holderOfCur(c, thing);
      if (holder && holder.id !== c.actor?.id) return { why: 'busy' };
      const top = c.ainfo.caps.rig === 'quad' ? c.mouthTop : c.handTop;
      if (liftOfCur(c, thing) > top) return { why: 'unreachable' };
      return holder ? { bonus: 0.2 } : {};
    }
    case 'insert': {
      // slots first (a toaster's), else the room inside (a microwave's), else an open top (a bucket's)
      const openings = info.slots.length ? info.slots : info.insides;
      const item = c.held[0];
      if (!openings.length) {
        const m = info.mouths[0];
        if (!m) return { none: true };
        if (!item) return { anchor: m.name, bonus: -0.2 };
        // narrower than the container's mouth (its width and depth), and not a tall narrow neck (a bottle's)
        const a = itemExtents(item);
        const b = itemExtents(thing);
        const fits = Math.max(...a) <= Math.min(b[0], b[2]) && b[1] <= 2.5 * Math.max(b[0], b[2]);
        return fits ? { anchor: m.name, bonus: 0.3 } : { why: 'too_big', anchor: m.name };
      }
      const free = openings.filter((a) => freeSlot(c, thing.id, a) !== null);
      if (!free.length) return { why: 'no_slot', anchor: openings[0].name };
      if (!item) return { anchor: free[0].name, slot: freeSlot(c, thing.id, free[0])!, bonus: -0.2 };
      // the room inside takes it whole: no longer than its longest way
      const whole = itemExtents(item);
      const a = info.slots.length || openings.every((x) => !x.ext || Math.max(...whole) <= Math.max(...x.ext) * thing.scale) ? fitSlot(c, thing, openings, item) : null;
      return a ? { anchor: a.name, slot: freeSlot(c, thing.id, a)!, bonus: 0.3 } : { why: 'too_big', anchor: free[0].name };
    }
    case 'toast': {
      const anchor = info.sliders.length ? { anchor: info.sliders[0].a.name } : {};
      // the lever is down: it is toasting now
      if (info.sliders.some((x) => moverOn(thing, x.mover))) return { why: 'busy', ...anchor };
      const full = info.slots.some((a) => occupants(c, thing.id, a.name).n > 0);
      return { ...anchor, bonus: full ? 0.3 : -0.2 };
    }
    case 'mount':
    case 'ride': {
      // on it already; else a free seat, or a free deck to stand on
      if (c.actor && c.actor.parent === thing.id) return { why: 'state' };
      // people and four-legged animals ride; birds, bugs and fish do not
      if (c.actor && c.ainfo.caps.rig !== 'biped' && c.ainfo.caps.rig !== 'quad') return { none: true };
      // a rider much wider than the ride does not fit on it (a dragon on a hoverboard); a man on a horse does
      if (c.actor) {
        const a = itemExtents(c.actor);
        const t = itemExtents(thing);
        if (Math.max(a[0], a[2]) > 1.5 * Math.max(t[0], t[2])) return { why: 'too_big' };
      }
      const places = info.seats.length ? info.seats : info.stands;
      for (const a of places) {
        const s = freeSlot(c, thing.id, a);
        if (s !== null) return { anchor: a.name, slot: s };
      }
      return { why: 'no_slot', ...(places[0] ? { anchor: places[0].name } : {}) };
    }
    case 'dismount':
      return c.actor && c.actor.parent === thing.id ? {} : { none: true };
    case 'put_down':
    case 'drop':
      // only what the actor holds
      return c.actor && holderOfCur(c, thing)?.id === c.actor.id ? {} : { none: true };
    case 'drink': {
      if (role === 'self') return { bonus: 0.2 };
      // a vessel known to be empty (poured out, or a watering can not yet filled) has nothing to drink
      if (thing.state[FILL] === 0) return { none: true };
      const holder = holderOfCur(c, thing);
      if (holder && holder.id !== c.actor?.id) return { why: 'busy' };
      const top = c.ainfo.caps.rig === 'quad' ? c.mouthTop : c.handTop;
      if (liftOfCur(c, thing) > top) return { why: 'unreachable' };
      return holder ? { bonus: 0.2 } : {};
    }
    case 'extinguish':
      return ablaze(thing, c.engine.props(thing) as Props | null) ? {} : { none: true };
    case 'pull': {
      // pulled all the way already: every lever and handle it has is on
      const ms = [...info.hinges, ...info.sliders];
      if (ms.length && ms.every((x) => moverOn(thing, x.mover))) return { why: 'state', anchor: ms[0].a.name };
      break;
    }
    case 'push': {
      // a thing to shove along or lean on: not a person or an animal (that is a shove, not a push), nor anything
      // tiny or flat (a ladybug, a sheet of paper, a puddle)
      if (role !== 'target') break;
      if (rigOf(thing) !== 'prop') return { none: true };
      const e = itemExtents(thing);
      if (Math.max(e[0], e[1], e[2]) < 0.3 || e[1] < 0.05) return { none: true };
      break;
    }
    case 'hug': {
      // someone about one's own size: not a goldfish, not a giant three times as tall
      if (role !== 'other') break;
      const e = itemExtents(thing);
      const big = Math.max(e[0], e[1], e[2]);
      if (big < 0.35 * c.height || e[1] > 2.5 * c.height) return { none: true };
      break;
    }
    case 'roll':
      // a held or attached thing does not roll off
      return thing.parent ? { why: 'busy' } : {};
  }
  if (v.check === 'none') return {};
  // the rest: not in someone else's hands, and within what the actor reaches up to (a mouth, for a quadruped)
  const holder = holderOfCur(c, thing);
  if (holder && holder.id !== c.actor?.id) return { why: 'busy' };
  const top = c.ainfo.caps.rig === 'quad' ? c.mouthTop : c.handTop;
  return liftOfCur(c, thing) > top ? { why: 'unreachable' } : {};
}

/** Working things, shoving them and setting them going: what a person small enough to be carried does not do. */
const WORKS = new Set(['operate', 'press', 'toggle', 'switch', 'pull', 'turn', 'push', 'roll']);
/** The player's mass, as a grown person's. */
const PLAYER_KG = 80;
/** Something on wheels, or that rolls, is pushed along up to this many times the pusher's own mass (a man pushes a
 *  car; a boy does not push a lorry). What slides is what they could lift (LIFT_SHARE). */
export const PUSH_ROLL_SHARE = 25;
/** A body sits or rides on a thing no more than this many times wider (a horse does not sit on a chair). */
const SEAT_WIDTH = 1.5;
/** A person sits in a vehicle's seat when no taller than this many times the vehicle. */
const VEHICLE_HEIGHTS = 1.5;
/** Part kinds that are a thing's door, gate or hatch: pushed, it swings open (verbs-things.ts SWINGS). */
const LEAVES = ['door', 'gate', 'hatch'];

/**
 * What the actor's body and strength allow, beyond the verb's needs (§2.6): a thing too heavy to shove, a light by
 * hand, a seat too small, a ride an animal cannot take. Null when the verb's own check decides.
 */
function capability(c: Ctx, v: VerbEntry, role: string, thing: Entity, info: ThingInfo): Verdict | null {
  const flags = info.caps.flags;
  switch (v.verb) {
    case 'push': {
      if (role !== 'target' || rigOf(thing) !== 'prop') return null;
      // a coat, a hat, a sheet of paper or a scroll is not pushed along: it crumples
      const ext = itemExtents(thing);
      const mat = c.engine.props(thing)?.mat;
      if (flags.has('wearable') || ((mat === 'paper' || mat === 'cloth') && Math.min(...ext) < 0.2)) return { none: true };
      // what the push does (verbs-things.ts PUSH): roll it, slide it, swing it open; else it would not budge
      const m = massOf(c.engine, thing);
      if (info.caps.types.has('wheel') || flags.has('rollable')) return m <= PUSH_ROLL_SHARE * c.mass ? null : { none: true };
      if (flags.has('holdable') && m <= LIFT_SHARE * c.mass) return null;
      if (flags.has('openable') && !flags.has('container') && LEAVES.some((k) => info.caps.kinds.has(k))) {
        const g = primaryGrip(c, thing, info);
        return g && moverOn(thing, g.mover) ? { why: 'state', anchor: g.a.name } : null;
      }
      return { none: true };
    }
    case 'pull': {
      // an openable thing is pulled open by the handle `open` takes (PULL_OPEN), when it is shut and in reach; else
      // a lever or a handle, not a button, a switch or what goes down
      if (flags.has('openable') && info.grips.length) {
        const g = primaryGrip(c, thing, info)!;
        if (moverOn(thing, g.mover)) return { why: 'state', anchor: g.a.name };
        return liftOfCur(c, thing) + g.rest[1] * thing.scale > c.handTop ? { why: 'unreachable', anchor: g.a.name } : null;
      }
      return [...info.hinges, ...info.sliders].some((x) => x.kind !== 'button' && x.kind !== 'switch' && !x.down) ? null : { none: true };
    }
    case 'turn':
      // a spinner, else a knob's latch (a lever on a slider, not one pressed down): not a drawer, a zip or a curtain
      return info.spinners.length || info.sliders.some((x) => x.kind === 'lever' && !x.down) ? null : { none: true };
    case 'roll':
      // hands set rolling what they could push along (a man and a car, not a boy and a lorry); a nose, what weighs
      // no more than the one nudging (a dog and a scooter, not a dog and a plane)
      return role === 'self' && massOf(c.engine, thing) > (c.hands ? PUSH_ROLL_SHARE : 1) * c.mass ? { none: true } : null;
    case 'operate':
    case 'press':
    case 'toggle':
    case 'switch': {
      // whether the program that binds works a light (verbs-things.ts: a switch with its light, else a hinge, a
      // slider or a spinner, else a light)
      const rocker = info.hinges.length > 0 && info.lights.length > 0 && !flags.has('openable');
      const others = v.verb === 'switch' ? rocker : v.verb === 'toggle' ? info.hinges.length > 0 : v.verb === 'press' ? info.hinges.length + info.sliders.length > 0 : info.hinges.length + info.sliders.length + info.spinners.length > 0;
      if (others || !info.lights.length || flags.has('electric')) return null;
      // a flame by hand: put out (pinched, blown), never pressed, and never lit
      if (v.verb === 'press' || !info.lights.some((x) => moverOn(thing, x.mover))) return { none: true };
      return null;
    }
    case 'sit':
    case 'mount':
    case 'ride': {
      if (!c.actor) return null;
      // a body much wider than the seat does not sit on it (a horse on a chair; a man on a horse does)
      const a = itemExtents(c.actor);
      const t = itemExtents(thing);
      if (v.verb === 'sit' && Math.max(a[0], a[2]) > SEAT_WIDTH * Math.max(t[0], t[2])) return { none: true };
      // a vehicle's seat (a car's, a plane's) or a mount's back is a person's, or a pet's: no giant in a car, no
      // horse in a plane or on another horse
      if (flags.has('rideable') && info.seats.length) {
        const fits = c.ainfo.caps.rig === 'biped' ? flags.has('alive') || c.height <= VEHICLE_HEIGHTS * itemExtents(thing)[1] : c.ainfo.caps.flags.has('holdable');
        if (!fits) return { none: true };
      }
      if (v.verb === 'sit') return null;
      // only a person rides an animal; driving (a seat and no deck to stand on) takes hands
      if (flags.has('alive') && c.ainfo.caps.rig !== 'biped') return { none: true };
      if (v.verb === 'ride' && !flags.has('alive') && !info.stands.length && !c.hands) return { none: true };
      return null;
    }
    case 'drink': {
      // a quadruped laps from a container whose rim is no higher than its mouth (verbs-things.ts DRINK_QUAD_FROM)
      if (role === 'self' || c.ainfo.caps.rig !== 'quad' || !info.mouths.length || c.ainfo.mouthY === undefined) return null;
      const rim = liftOfCur(c, thing) + restOfMouth(thing, info) * thing.scale;
      return rim > c.ainfo.mouthY * (c.actor?.scale ?? 1) ? { none: true } : null;
    }
  }
  return null;
}
/** A container's mouth (its rim) height at scale 1. */
const restOfMouth = (thing: Entity, info: ThingInfo) => info.mouthY ?? itemExtents(thing)[1] / (thing.scale || 1);

/** The grip `pick … primary` would choose: the best rank, ties the nearest to the actor, then canonical order. */
function primaryGrip(c: Ctx, thing: Entity, info: ThingInfo): GripInfo | undefined {
  const g = info.grips;
  if (g.length < 2 || g[1].rank !== g[0].rank) return g[0];
  const tied = g.filter((x) => x.rank === g[0].rank);
  const fig = thing.structure ? null : figureOfEntity(thing);
  const at = (x: GripInfo): Vec3 => {
    const v = fig ? toWorldAxes(thing, fig, x.rest) : rotateY([x.rest[0] * thing.scale, x.rest[1] * thing.scale, x.rest[2] * thing.scale], (thing.yaw ?? 0) * DEG);
    return [thing.pos[0] + v[0], thing.pos[1] + v[1], thing.pos[2] + v[2]];
  };
  const d = (x: GripInfo) => {
    const p = at(x);
    return Math.hypot(p[0] - c.apos[0], p[1] - c.apos[1], p[2] - c.apos[2]);
  };
  return [...tied].sort((x, y) => {
    const k = d(x) - d(y);
    return Math.abs(k) > 1e-3 ? k : canonicalCompare(x.rest, y.rest);
  })[0];
}

/** The offers on one thing. */
function offersOn(c: Ctx, thing: Entity, dist: number, allow: boolean[] | null, out: Offer[]): void {
  const info = infoOf(c.engine, c.table, thing);
  const recent = c.engine.time - (c.engine.idle.lastScripted.get(thing.id) ?? -1e9) < RECENT_S;
  const burning = ablaze(thing, c.engine.props(thing) as Props | null);
  const actorId = c.actor?.id ?? 'player';
  for (const { v, as, ts } of pairOf(c.table, c.ainfo, info)) {
    if (allow && !allow[v.idx]) continue;
    let role: string | null = null;
    let roles: Record<string, string> = {};
    // the thing plays self but its program needs an item the actor does not hold: offered, not ok (no program binds)
    let noItem = false;
    // the actor plays self and the thing the verb's other role, in the first program whose needs they meet; a role
    // left over (throw's item, extinguish's tool) is what the actor holds, when it meets that role's needs
    for (let k = 0; k < as.length && !role; k++) {
      const i = as[k];
      const rest = v.rest[i];
      if (rest.length) {
        if (!c.heldCaps || c.held[0] === thing || !meets(c.heldCaps, v.progs[i].roles[rest[0]])) continue;
        role = v.other[i]!;
        roles = { self: actorId, [role]: thing.id, [rest[0]]: c.held[0].id };
      } else {
        role = v.other[i]!;
        roles = { self: actorId, [role]: thing.id };
      }
    }
    // else the thing plays self, the actor only starts it, and an item is what the actor holds
    for (let k = 0; k < ts.length && !role; k++) {
      const p = v.progs[ts[k]];
      if (!('item' in p.roles)) {
        role = 'self';
        roles = { self: thing.id };
        break;
      }
      const item = c.held[0];
      if (item ? item !== thing && meets(c.heldCaps!, p.roles.item) : needsNothing(p.roles.item)) {
        role = 'self';
        roles = item ? { self: thing.id, item: item.id } : { self: thing.id };
        noItem = !item;
      }
    }
    if (!role) continue;
    // a burning thing offers nothing but putting it out
    const got: Verdict = c.busy ? { why: 'busy' } : burning && v.verb !== 'extinguish' ? { why: 'state' } : check(c, v, role, thing, info);
    if (got.none) continue;
    if (noItem && !got.why) got.why = 'state';
    push(out, thing, dist, v.verb, v.cls, v.utility, got, roles, recent);
  }
  // its own click acts: the thing plays the next one, the actor only starts it
  if (c.acts && c.hands && info.clicks > 0) {
    const got: Verdict = c.busy ? { why: 'busy' } : burning ? { why: 'state' } : {};
    push(out, thing, dist, 'click', CLICK_OFFER.cls, CLICK_OFFER.utility, got, { self: thing.id }, recent);
  }
}

/** One offer, scored: the utility and the check's bonus, less with distance, less on a thing just touched, and
 *  sunk when a check failed. */
function push(out: Offer[], thing: Entity, dist: number, verb: string, cls: OfferClass, utility: number, got: Verdict, roles: Record<string, string>, recent: boolean): void {
  const ok = !got.why;
  let score = (utility + (got.bonus ?? 0)) / (1 + dist / 10);
  if (recent) score *= 0.8;
  if (!ok) score *= 0.1;
  const o: Offer = { id: verb + ':' + thing.id + ':' + (got.anchor ?? ''), target: thing.id, verb, class: cls, ok, dist: Math.round(dist * 1000) / 1000, utility, score: Math.round(score * 1e6) / 1e6, roles: got.roles ? { ...roles, ...got.roles } : roles };
  if (got.anchor !== undefined) o.anchor = got.anchor;
  if (got.slot !== undefined) o.slot = got.slot;
  if (got.why) o.why = got.why;
  out.push(o);
}

/**
 * Compile the table entries of things not yet seen, for at most `budgetMs` of wall time (at least one thing a call),
 * so the first query near new things does not pay for them all at once (about 20 ms for a street on a desktop, more
 * on a phone). Read-only: the entries are caches, so calling it never changes the world. Returns how many it did.
 */
export function warmOffers(engine: Engine, budgetMs = 1): number {
  const t = tableOf(engine);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let n = 0;
  for (const e of engine.world.entities.values()) {
    if (e.local) continue;
    const fig = e.structure ? null : figureOfEntity(e);
    const done = e.structure ? t.byStruct.has(e.structure) : fig ? t.byFig.has(fig) : t.byPic.has(`${e.kind}|${e.word}`);
    if (done) continue;
    infoOf(engine, t, e);
    n++;
    if (now() - t0 >= budgetMs) break;
  }
  return n;
}

/**
 * What `actor` (an entity id, or `player`) can do: to one `target`, or to everything within `radius` metres. Sorted
 * by score, then distance, then id; cut to `limit`.
 */
export function queryOffers(engine: Engine, actor: string, o: OfferQuery = {}): Offer[] {
  const w = engine.world;
  const table = tableOf(engine);
  const a = actor === 'player' ? null : (w.get(actor) ?? null);
  if (actor !== 'player' && !a) return [];
  const ainfo = a ? infoOf(engine, table, a) : table.player;
  const apos = a ? rootOf(engine, a).pos : w.player.pos;
  const k = a?.scale ?? 1;
  const kids = new Map<string, Entity[]>();
  for (const e of w.entities.values()) {
    if (!e.parent) continue;
    const list = kids.get(e.parent);
    if (list) list.push(e);
    else kids.set(e.parent, [e]);
  }
  // the player's hands hold what they carry (engine `hold`)
  const carried = a ? undefined : w.player.held ? w.get(w.player.held) : undefined;
  const held = a ? (kids.get(a.id) ?? []).filter((x) => holderOf(engine, x) === a).sort((x, y) => (x.id < y.id ? -1 : 1)) : carried ? [carried] : [];
  const c: Ctx = {
    engine,
    table,
    actor: a,
    ainfo,
    apos,
    handTop: (ainfo.crown + ainfo.reach) * k,
    mouthTop: ainfo.crown * k,
    height: ainfo.crown * k,
    held,
    heldCaps: held.length ? infoOf(engine, table, held[0]).caps : null,
    acts: !!o.acts,
    hands: ainfo.caps.types.has('hand'),
    cur: { id: '', lift: NaN, holder: undefined },
    busy: !!a && (!!holderOf(engine, a) || a.state.knocked_out === true || a.state.dead === true),
    mass: a ? massOf(engine, a) : PLAYER_KG,
    carried: ainfo.caps.rig === 'biped' && ainfo.caps.flags.has('holdable') && ainfo.caps.flags.has('alive'),
    kids,
  };
  const allow = o.verbs || o.classes ? table.verbs.map((v) => (!o.verbs || o.verbs.includes(v.verb)) && (!o.classes || o.classes.includes(v.cls))) : null;
  c.acts = c.acts && (!o.verbs || o.verbs.includes('click')) && (!o.classes || o.classes.includes(CLICK_OFFER.cls));
  const out: Offer[] = [];
  const consider = (e: Entity, d: number) => {
    // the player's body (body.ts) is the player, nothing to do things to
    if (e.local || e.hidden || e.id === actor || e.id === PLAYER_BODY) return;
    offersOn(c, e, d, allow, out);
  };
  const distTo = (e: Entity) => {
    const p = rootOf(engine, e).pos;
    return Math.hypot(p[0] - apos[0], p[2] - apos[2]);
  };
  if (o.target !== undefined) {
    const e = w.get(o.target);
    if (e) consider(e, distTo(e));
  } else {
    const r = o.radius ?? DEFAULT_RADIUS;
    for (const e of w.entities.values()) {
      const d = distTo(e);
      if (d <= r) consider(e, d);
    }
  }
  const list = o.reflex ? out.filter((x) => x.ok) : out;
  list.sort((x, y) => y.score - x.score || x.dist - y.dist || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const limit = o.limit ?? (o.reflex ? 8 : Infinity);
  return list.length > limit ? list.slice(0, limit) : list;
}
