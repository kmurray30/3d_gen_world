/**
 * The pairing harness (design §8.4, 1f's definition of done): N random (actor, verb, target) triples from the MVP
 * set, each played headless in the lab with the program the ladder would serve, and judged. A triple is sensible
 * when it ran without a strict failure AND the judge (an LLM, batched) says the pairing and its outcome make sense.
 * 1f is done when at least 372 of 400 are sensible: the 95% Wilson lower bound is then 0.90.
 *
 *  - **Population.** Actors are the set's people and animals (code-drawn figures whose rig is not `prop`, and alive:
 *    no doll); targets are every code-drawn set word (things and creatures). The set's structure words (house,
 *    bench, well...) are left out: the lab runs figures only, as validation does (gen/validate.ts).
 *  - **Sampling.** Seeded (mulberry32): a pair uniformly among the (actor, target) pairs that have at least one ok
 *    offer (`queryOffers` for that actor and target: what minds and Jev's buttons would pick), then one of the
 *    pair's ok offers uniformly. Triples are distinct while there are enough of them.
 *  - **Playing.** A fresh lab engine (fixed step, seed 7, idle off, `ANCHORS_STRICT`): the actor at the origin
 *    facing +z, the target in front of it facing back, apart by their sizes. The program comes from an injected
 *    resolver (the ladder's rungs 0 and 1 on the server, `ladderResolver`; the library alone, `libraryResolver`;
 *    tests stub it). Recorded: the rung, coded warnings, the strict ones (validation's `any` row), whether it
 *    ended within the limit, and a short trace of what moved, what states changed and what was said.
 *  - **Judging.** Only clean runs are judged (a strict failure is already not sensible), `batch` triples to a call
 *    (default 20), `provider.complete` with `{job: 'judge'}`; an item the answer leaves out is asked once more,
 *    then counts as not sensible.
 */
import { labEngine, labThing, strictly } from '../../shared/engine/lab';
import { queryOffers, type OfferClass } from '../../shared/engine/offers';
import { makeRng, hash32 } from '../../shared/engine/math';
import { STEP_S, type Engine, type EngineEvent } from '../../shared/engine/index';
import { AnchorError } from '../../shared/figure/anchors';
import { getFigure } from '../../shared/figure/items';
import { figureProps } from '../../shared/props/figureProps';
import { partKinds } from '../../shared/figure/kinds';
import { figureOfEntity } from '../../shared/engine/transform';
import { anchorSetOf } from '../../shared/program/rel';
import { FLIER } from '../../shared/program/verbs-body';
import { programHash, type Program } from '../../shared/program/schema';
import type { Entity, Vec3 } from '../../shared/types';
import type { JudgeItem, LlmProvider } from '../llm/provider';
import { judgeSystem, judgeUser, readVerdicts } from '../llm/judge-prompt';
import { costUsd } from '../llm/usage';
import type { Ladder } from './ladder';
import { SET_WORDS } from './subjects';
import { ANY_FAILS } from './validate';

/** 1f passes at a 95% Wilson lower bound of at least this (372 of 400). */
export const PASS_LOWER_BOUND = 0.9;
export const DEFAULT_N = 400;
export const DEFAULT_SEED = 1;
export const DEFAULT_BATCH = 20;
/** Seconds a triple may play before it counts as not ending. */
export const PLAY_LIMIT_S = 25;
const MAX_TRACE = 12;

/** The two-sided 95% Wilson score interval of k successes in n (z = 1.96). */
export function wilson(k: number, n: number, z = 1.959963984540054): { lo: number; hi: number } {
  if (n <= 0) return { lo: 0, hi: 1 };
  const p = k / n;
  const z2 = z * z;
  const mid = p + z2 / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const d = 1 + z2 / n;
  return { lo: Math.max(0, (mid - half) / d), hi: Math.min(1, (mid + half) / d) };
}

/** Who plays a role in a triple: the actor or the target. */
export type Part = 'actor' | 'target';

export interface Triple {
  /** Its place in the sample, from 0. */
  i: number;
  actor: string;
  verb: string;
  target: string;
  cls: OfferClass;
  /** Role -> who plays it (the offer's roles). */
  roles: Record<string, Part>;
}

export interface Population {
  actors: string[];
  targets: string[];
  /** (actor, target) pairs, and those with at least one ok offer. */
  pairs: number;
  okPairs: number;
  /** Ok offers over all pairs. */
  okOffers: number;
  /** For each pair with ok offers, its offers. */
  table: Array<{ actor: string; target: string; offers: Array<{ verb: string; cls: OfferClass; roles: Record<string, Part> }> }>;
}

/** The set's people and animals (code-drawn, not props, and alive: a doll is drawn as a person but is a toy), and
 *  every code-drawn set word as a target. */
export function setCast(words: readonly string[] = SET_WORDS): { actors: string[]; targets: string[] } {
  const figs = words.filter((w) => !!getFigure(w));
  return { actors: figs.filter((w) => getFigure(w)!.rig !== 'prop' && !!figureProps(w)?.flags.includes('alive')), targets: [...figs] };
}

/**
 * Every (actor, target) pair's ok offers: one lab engine per actor, the actor at the origin and every target in a
 * grid in front of it (offers on one target read only that target, the actor and what is attached to them).
 */
export function population(cast: { actors: string[]; targets: string[] } = setCast()): Population {
  const table: Population['table'] = [];
  let okOffers = 0;
  for (const actor of cast.actors) {
    const ents = [labThing('A', actor, [0, 0, 0]), ...cast.targets.map((w, i) => labThing(`t${i}`, w, [(i % 10) * 8 - 36, 0, 6 + Math.floor(i / 10) * 8]))];
    const engine = labEngine(ents);
    strictly(() => {
      cast.targets.forEach((target, i) => {
        const id = `t${i}`;
        const offers = queryOffers(engine, 'A', { target: id })
          .filter((o) => o.ok)
          .map((o) => ({ verb: o.verb, cls: o.class, roles: partsOf(o.roles, id) }))
          .filter((o): o is { verb: string; cls: OfferClass; roles: Record<string, Part> } => !!o.roles)
          .sort((a, b) => (a.verb < b.verb ? -1 : a.verb > b.verb ? 1 : 0));
        if (!offers.length) return;
        okOffers += offers.length;
        table.push({ actor, target, offers });
      });
    });
  }
  return { actors: cast.actors, targets: cast.targets, pairs: cast.actors.length * cast.targets.length, okPairs: table.length, okOffers, table };
}

/** An offer's roles as actor and target; null when a role is played by something else (not in a two-thing lab). */
function partsOf(roles: Record<string, string>, target: string): Record<string, Part> | null {
  const out: Record<string, Part> = {};
  for (const [r, id] of Object.entries(roles)) {
    if (id === 'A') out[r] = 'actor';
    else if (id === target) out[r] = 'target';
    else return null;
  }
  return out;
}

/** N triples, seeded: a pair uniformly among those with ok offers, then one of its ok offers uniformly. */
export function sampleTriples(pop: Population, n: number, seed: number): Triple[] {
  const out: Triple[] = [];
  if (!pop.table.length) return out;
  const rng = makeRng(hash32('pairing', seed));
  const seen = new Set<string>();
  const distinct = pop.okOffers;
  for (let tries = 0; out.length < n && tries < n * 50; tries++) {
    const pair = pop.table[Math.floor(rng() * pop.table.length)];
    const o = pair.offers[Math.floor(rng() * pair.offers.length)];
    const key = `${pair.actor}|${o.verb}|${pair.target}|${JSON.stringify(o.roles)}`;
    // distinct while there are enough distinct triples; past that, repeats are allowed
    if (seen.has(key) && seen.size < distinct) continue;
    seen.add(key);
    out.push({ i: out.length, actor: pair.actor, verb: o.verb, target: pair.target, cls: o.cls, roles: { ...o.roles } });
  }
  return out;
}

/* ----- playing ----- */

/** The program the ladder would serve for a call on this engine, or why there is none. */
export type ProgramResolver = (engine: Engine, verb: string, roles: Record<string, string>) => { rung: number; program: Program; hash?: string; deps?: Program[] } | { error: string };

/** Rung 0 only: the engine's library verb whose needs the roles meet. */
export const libraryResolver: ProgramResolver = (engine, verb, roles) => {
  const p = engine.programs.choose(engine, verb, roles);
  return p ? { rung: 0, program: p, hash: programHash(p) } : { error: `no library program for ${verb} binds` };
};

/** Rungs 0 and 1 of the ladder (§4.1): what a mind or a button would get served without waiting for a job. */
export function ladderResolver(ladder: Ladder): ProgramResolver {
  return (engine, verb, roles) => {
    const r = ladder.fast({ verb, roles, engine });
    if (!r) return { error: `no program for ${verb} at rung 0 or 1` };
    if (r.library) return libraryResolver(engine, verb, roles);
    if (!r.program) return { error: r.error ?? `the ladder answered ${verb} with no program` };
    return { rung: r.rung ?? 1, program: r.program, hash: r.hash, deps: (r.deps ?? []).map((d) => d.body) };
  };
}

export interface Play {
  rung: number | null;
  hash?: string;
  /** It bound and started. */
  ran: boolean;
  /** It ended within the limit. */
  completed: boolean;
  seconds: number;
  warnings: Array<{ code: string; msg: string }>;
  /** The strict codes among them (validation's `any` row, a throw, not ending). */
  strict: string[];
  trace: string[];
  error?: string;
  ms: number;
}

/** A figure's ground radius at scale 1 (half its larger footprint side). */
const radiusOf = (word: string) => {
  const f = getFigure(word);
  return f ? Math.max(f.halfW, f.halfD) : 0.5;
};

/** Play one triple in a fresh lab engine. */
export function playTriple(t: Pick<Triple, 'actor' | 'verb' | 'target' | 'roles'>, resolve: ProgramResolver, limit = PLAY_LIMIT_S): Play {
  const t0 = performance.now();
  const gap = radiusOf(t.actor) + radiusOf(t.target) + 0.6;
  const actor = labThing('actor', t.actor, [0, 0, 0]);
  const target = labThing('target', t.target, [0, 0, gap], { yaw: 180 });
  const play: Play = { rung: null, ran: false, completed: false, seconds: 0, warnings: [], strict: [], trace: [], ms: 0 };
  const events: EngineEvent[] = [];
  strictly(() => {
    const engine = labEngine([actor, target], { player: [gap + 6, 1.6, gap / 2] });
    engine.on((ev) => {
      events.push(ev);
      if (ev.type === 'warn') play.warnings.push({ code: ev.code, msg: ev.msg });
    });
    // the lab's entity ids are the parts' names
    const ids: Record<string, string> = { ...t.roles };
    const before = snapshot(engine);
    try {
      const got = resolve(engine, t.verb, ids);
      if ('error' in got) {
        play.error = got.error;
        play.strict.push('NO_PROGRAM');
        return;
      }
      play.rung = got.rung;
      play.hash = got.hash ?? programHash(got.program);
      for (const d of got.deps ?? []) engine.learnProgram(d);
      const s = engine.runProgram(got.program, ids);
      if (!s) {
        if (!play.warnings.some((w) => w.code === 'BIND_FAILED')) play.warnings.push({ code: 'BIND_FAILED', msg: `${t.verb} did not bind` });
      } else {
        play.ran = true;
        while (engine.busy && play.seconds < limit) {
          engine.step();
          play.seconds += STEP_S;
          farthest(engine, before);
        }
        play.completed = !engine.busy;
        if (!play.completed) play.warnings.push({ code: 'TIMEOUT', msg: `${t.verb} still running after ${limit} s` });
        // a moment for things to land
        for (let k = 0; k < 15; k++) engine.step();
      }
    } catch (err) {
      if (err instanceof AnchorError) {
        if (!play.warnings.some((w) => w.code === err.code)) play.warnings.push({ code: err.code, msg: err.message });
      } else play.warnings.push({ code: 'STEP_SKIPPED', msg: `threw: ${(err as Error).message}` });
    }
    play.trace = traceOf(engine, before, events, t.actor, t.target);
  });
  for (const w of play.warnings) if (ANY_FAILS.has(w.code as never) || w.code === 'BIND_FAILED') play.strict.push(w.code);
  play.strict = [...new Set(play.strict)];
  play.ms = performance.now() - t0;
  return play;
}

interface Snap {
  pos: Vec3;
  parent?: string;
  word: string;
  /** The farthest it got from where it started while the program ran (a roll there and back ends where it began). */
  far?: number;
}

function farthest(engine: Engine, before: Map<string, Snap>): void {
  for (const [id, b] of before) {
    const e = engine.world.get(id);
    if (!e) continue;
    const p = engine.world.worldPos(e);
    const d = Math.hypot(p[0] - b.pos[0], p[1] - b.pos[1], p[2] - b.pos[2]);
    if (d > (b.far ?? 0)) b.far = d;
  }
}

function snapshot(engine: Engine): Map<string, Snap> {
  const m = new Map<string, Snap>();
  for (const e of engine.world.list()) m.set(e.id, { pos: [...engine.world.worldPos(e)] as Vec3, parent: e.parent, word: e.word });
  return m;
}

/**
 * What happened, in a few short lines a judge can read: what moved (and where it ended up), what was attached to
 * what, states that changed (their last value), what was said, gestures and effects, things made, removed or
 * changed into others.
 */
function traceOf(engine: Engine, before: Map<string, Snap>, events: EngineEvent[], actorWord: string, targetWord: string): string[] {
  const same = actorWord === targetWord;
  const name = (id: string | undefined): string => {
    if (!id) return 'someone';
    if (id === 'player') return 'the player';
    const root = id.split(/[.@%]/)[0];
    const the = (w: string) => (w === 'you' ? 'the player' : `the ${w}`);
    if (root === 'actor') return the(actorWord);
    // two of a kind: the actor is "the boy", the target "the other boy"
    if (root === 'target') return same ? `the other ${targetWord === 'you' ? 'player' : targetWord}` : the(targetWord);
    const e = engine.world.get(root);
    return `the ${e?.word ?? before.get(root)?.word ?? root}`;
  };
  const owner = (id: string) => {
    const n = name(id);
    return n.endsWith('s') ? `${n}'` : `${n}'s`;
  };
  const lines: string[] = [];
  const once = new Set<string>();
  const add = (s: string) => {
    if (once.has(s)) return;
    once.add(s);
    lines.push(s);
  };
  // a state's values in the order it took them (one repeated is kept once): a button pressed in, then let out
  const states = new Map<string, { id: string; key: string; values: unknown[] }>();
  for (const ev of events) {
    switch (ev.type) {
      case 'say':
        add(`${name(ev.id)} says "${ev.text.slice(0, 60)}"`);
        break;
      case 'attach':
        add(`${name(ev.id)} is attached to ${name(ev.to)}`);
        break;
      case 'stateChange': {
        const k = `${ev.id}|${ev.key}`;
        const st = states.get(k) ?? { id: ev.id, key: ev.key, values: [] };
        if (st.values[st.values.length - 1] !== ev.value) st.values.push(ev.value);
        states.set(k, st);
        break;
      }
      case 'anim':
        // a clip standing in for a hand kept on something as it moves (a door pulled open): the hand, not a gesture
        add(ev.follows ? `${name(ev.id)} keeps hold of ${name(ev.follows)}` : `${name(ev.id)} plays ${ev.name}`);
        break;
      case 'reach':
      {
        const what = ev.hand === 'both' ? 'both hands' : ev.hand === 'mouth' ? 'its mouth' : 'a hand';
        // a reach at its own anchor (with an offset) is a hand held out in front: palms on a wall, a hand to shake
        const own = ev.to && (ev.to === ev.id || ev.to.split(/[.@%]/)[0] === ev.id.split(/[.@%]/)[0]);
        add(own ? `${name(ev.id)} holds ${what} out in front` : `${name(ev.id)} reaches ${what} to ${ev.to ? name(ev.to) : 'a point'}`);
      }
        break;
      case 'effect':
        add(`effect ${ev.name}${ev.id ? ` on ${name(ev.id)}` : ''}`);
        break;
      case 'spawn':
        if (!before.has(ev.id)) add(`${name(ev.id)} appears`);
        break;
      case 'remove':
        add(`${name(ev.id)} is removed`);
        break;
      case 'morph':
        add(`${name(ev.id)} becomes ${ev.word}`);
        break;
    }
  }
  for (const st of states.values()) {
    // a part's own state (op_door) reads as what that part does: "the trapdoor's hatch swings open"
    const said = st.key.startsWith('op_') ? moverWords(engine, st.id, st.key.slice(3), st.values) : null;
    // the thing is the part (a door's door, a light switch's switch): the thing does it
    const whole = said && (engine.world.get(st.id)?.word ?? '').replace(/\s*\(.*\)$/, '').split(' ').pop() === said.part;
    add(said ? `${whole ? name(st.id) : `${owner(st.id)} ${said.part}`} ${said.does}` : `${name(st.id)}: ${st.key} -> ${String(st.values[st.values.length - 1])}`);
  }
  // movement, from the snapshot: how far each thing went and what it ended on
  for (const [id, b] of before) {
    const e: Entity | undefined = engine.world.get(id);
    if (!e) continue;
    const p = engine.world.worldPos(e);
    const d = Math.hypot(p[0] - b.pos[0], p[1] - b.pos[1], p[2] - b.pos[2]);
    const parent = e.parent !== b.parent ? (e.parent ? ` and is now ${placeOn(engine, e, name(e.parent))}` : ' and was let go') : '';
    if (d > 0.05 || parent) add(`${name(id)} moved ${d.toFixed(1)} m${Math.abs(p[1] - b.pos[1]) > 0.1 ? `, ${p[1] > b.pos[1] ? 'up' : 'down'} ${Math.abs(p[1] - b.pos[1]).toFixed(1)} m` : ''}${parent || beside(engine, before, id, name)}`);
    else if ((b.far ?? 0) > 0.3) add(`${name(id)} went ${b.far!.toFixed(1)} m out and came back`);
  }
  return lines.slice(0, MAX_TRACE);
}

/** ", ending up beside the target" when the lab's actor went over to the target, unattached, and ended nearer it
 *  than it started and within an arm's length of its edge: what a walk or a run comes to. */
function beside(engine: Engine, before: Map<string, { pos: number[] }>, id: string, name: (id: string) => string): string {
  const other = id === 'actor' ? 'target' : null;
  const a = engine.world.get(id);
  const o = other ? engine.world.get(other) : undefined;
  const b0 = before.get(id);
  const o0 = other ? before.get(other) : undefined;
  if (!a || !o || !b0 || !o0 || a.parent || o.parent === id) return '';
  const pa = engine.world.worldPos(a);
  const po = engine.world.worldPos(o);
  const flat = (x: number[], y: number[]) => Math.hypot(x[0] - y[0], x[2] - y[2]);
  const now = flat(pa, po);
  const edge = radiusOf(a.word) + radiusOf(o.word) + 0.6;
  return now < flat(b0.pos, o0.pos) - 0.05 && now <= edge ? `, ending up beside ${name(other!)}` : '';
}

/** What a part's mover did, by the mover's kind and the part's (§3.2): "door" "swings open", "button" "is pressed
 *  in, then pops back out", "flame" "goes out". Null when the part is not a figure part with a mover. */
function moverWords(engine: Engine, id: string, part: string, values: unknown[]): { part: string; does: string } | null {
  const e = engine.world.get(id.split(/[.@%]/)[0]);
  const fig = e ? figureOfEntity(e) : null;
  const p = fig?.parts.find((x) => x.name === part);
  if (!e || !fig || !p) return null;
  // a part with no mover of its own is a derived mechanism: worked as the anchor on it says (a button's slider)
  const by = p.mover?.kind ?? DERIVED[anchorSetOf(e)?.set.list.find((a) => a.on === part && DERIVED[a.type])?.type ?? ''];
  if (!by) return null;
  const kind = partKinds(fig).get(part)?.kind ?? part.replace(/_/g, ' ');
  const words = MOVER_WORDS[`${by}:${kind}`] ?? MOVER_WORDS[by];
  const on = (v: unknown) => (typeof v === 'number' ? v > 0.5 : v === true || v === 'on' || v === 'open');
  return { part: kind, does: values.map((v) => (on(v) ? words[0] : words[1])).join(', then ') };
}

/** The mover kind a derived mechanism's anchor stands for. */
const DERIVED: Record<string, string> = { hinge: 'swing', slider: 'slide', spinner: 'spin', light: 'light' };
/** Part kinds a swing opens and shuts. */
const OPENS = ['door', 'gate', 'hatch', 'lid', 'flap', 'window', 'screen'];
/** What a mover does on and off, by `kind:partKind`, else by kind alone. */
const MOVER_WORDS: Record<string, [string, string]> = {
  swing: ['swings over', 'swings back'],
  slide: ['slides out', 'slides back in'],
  spin: ['starts spinning', 'stops spinning'],
  light: ['lights up', 'goes dark'],
  ...Object.fromEntries(OPENS.map((k) => [`swing:${k}`, ['swings open', 'swings shut']])),
  'swing:switch': ['flips on', 'flips off'],
  'swing:lever': ['is pulled over', 'goes back'],
  'swing:handle': ['is lifted', 'drops back down'],
  'swing:surface': ['tips up', 'comes back down'],
  'slide:drawer': ['slides open', 'slides shut'],
  'slide:button': ['is pressed in', 'pops back out'],
  'slide:zip': ['is unzipped', 'is zipped up'],
  'slide:curtain': ['is drawn open', 'is drawn shut'],
  'slide:lever': ['goes down', 'comes back up'],
  'light:flame': ['is lit', 'goes out'],
};

/** Where a thing ended up attached: in a vehicle's seat ("in the car's seat"), else on it, with the anchor. */
function placeOn(engine: Engine, e: Entity, parentName: string): string {
  const parent = e.parent ? engine.world.get(e.parent) : undefined;
  const name = e.anchor?.startsWith('@') ? e.anchor.slice(1) : undefined;
  const a = parent && name ? anchorSetOf(parent)?.set.list.find((x) => x.name === name) : undefined;
  const flags = parent ? (engine.props(parent)?.flags ?? []) : [];
  if (a?.type === 'seat' && flags.includes('rideable') && !flags.includes('alive')) return `in ${parentName.endsWith('s') ? `${parentName}'` : `${parentName}'s`} seat`;
  return `on ${parentName}${e.anchor ? ` (${e.anchor})` : ''}`;
}

/* ----- judging and the report ----- */

/** Verbs whose plain reading is "goes over to": the judge otherwise reads "horse, run, man" as running at him. */
const APPROACH: Record<string, string> = { walk: 'walks over to', run: 'runs over to', approach: 'goes up to', fly: 'flies over to', swim: 'swims over to' };

/** A triple as a plain sentence for the judge: who does what to whom, and when the actor plays no role (the thing
 *  does the verb by itself), that the actor only sets it off. */
export function pairingSentence(t: Pick<Triple, 'actor' | 'verb' | 'target' | 'roles'>): string {
  const the = (w: string) => (w === 'you' ? 'the player' : `the ${w}`);
  const actor = the(t.actor);
  // two of a kind are two of them, not one doing it to itself
  const target = t.actor === t.target ? (t.target === 'you' ? 'another player' : `another ${t.target}`) : the(t.target);
  const verb = t.verb.replace(/_/g, ' ');
  const parts = new Set(Object.values(t.roles));
  if (!parts.has('actor')) return SET_OFF[t.verb] ? `${actor} ${SET_OFF[t.verb].replace('%', target)}` : `${actor} sets off ${target}, which does "${verb}" by itself`;
  // a winged bug gets about on the wing (verbs-body.ts FLY_WALK)
  if (t.roles.self === 'actor' && APPROACH[t.verb]) return `${actor} ${flies(t.actor) ? APPROACH.fly : APPROACH[t.verb]} ${target}`;
  if (t.roles.self === 'actor' && t.verb === 'sit' && perches(t.actor)) return `${actor} perches on ${target}`;
  if (t.roles.self === 'target') return `${target} does "${verb}" with ${actor}`;
  return `${actor} does "${verb}" to ${target}`;
}

/** The verb the judge is shown: a flier's walk or run is a flight (verbs-body.ts FLY_WALK), so it is shown as fly,
 *  matching the sentence and the trace. */
export function judgedVerb(t: Pick<Triple, 'actor' | 'verb' | 'roles'>): string {
  return t.roles.self === 'actor' && APPROACH[t.verb] && flies(t.actor) ? 'fly' : t.verb;
}

/** A thing's own verb the actor only starts, as said: % is the thing. */
const SET_OFF: Record<string, string> = { roll: 'gives % a nudge and sets it rolling' };

/** Whether a word's figure meets FLIER (a winged bug). */
function flies(word: string): boolean {
  const f = getFigure(word);
  if (!f || !(FLIER.rig ?? []).includes(f.rig as never)) return false;
  const kinds = new Set([...partKinds(f).values()].map((k) => k.kind));
  return (FLIER.kinds ?? []).every((k) => kinds.has(k));
}
/** Birds and bugs perch where people and four-legged animals sit. */
const perches = (word: string) => ['bird', 'bug'].includes(getFigure(word)?.rig ?? '');

export interface Case extends Triple {
  play: Play;
  judged?: { sensible: boolean; why: string };
  sensible: boolean;
  /** Why not, when not. */
  reason?: string;
}

export interface PairingReport {
  n: number;
  seed: number;
  at: number;
  population: { actors: number; targets: number; pairs: number; okPairs: number; okOffers: number };
  sensible: number;
  lo: number;
  hi: number;
  threshold: number;
  pass: boolean;
  /** How many sensible are needed out of n for the lower bound to reach the threshold. */
  needed: number;
  ranClean: number;
  byRung: Record<string, number>;
  byVerb: Record<string, { n: number; sensible: number }>;
  /** The triples that were not sensible, by verb, with why. */
  failures: Record<string, Array<{ actor: string; target: string; reason: string; codes: string[] }>>;
  judge: { model: string; calls: number; batch: number; judged: number; unanswered: number };
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  ms: number;
  cases: Case[];
}

export interface PairingOptions {
  n?: number;
  seed?: number;
  batch?: number;
  provider: LlmProvider;
  /** The model whose rates price the calls (default the provider's name). */
  model?: string;
  resolve?: ProgramResolver;
  /** Default: the set (setCast). */
  cast?: { actors: string[]; targets: string[] };
  /** Let other work run between triples (the server); default on. */
  yieldEvery?: number;
  limit?: number;
  log?: (msg: string) => void;
  signal?: AbortSignal;
  /** Each judge call's timeout (default 60 s). */
  judgeTimeoutMs?: number;
}

/** The fewest of n that must be sensible for the Wilson lower bound to reach `lb`. */
export function neededFor(n: number, lb = PASS_LOWER_BOUND): number {
  for (let k = 0; k <= n; k++) if (wilson(k, n).lo >= lb) return k;
  return n + 1;
}

/** Run the harness: sample, play, judge, report. */
export async function runPairing(o: PairingOptions): Promise<PairingReport> {
  const t0 = performance.now();
  const n = o.n ?? DEFAULT_N;
  const seed = o.seed ?? DEFAULT_SEED;
  const batch = Math.max(1, o.batch ?? DEFAULT_BATCH);
  const resolve = o.resolve ?? libraryResolver;
  const model = o.model ?? o.provider.name;
  const yieldEvery = o.yieldEvery ?? 5;
  const pop = population(o.cast ?? setCast());
  const triples = sampleTriples(pop, n, seed);
  o.log?.(`[pairing] ${pop.okPairs} of ${pop.pairs} pairs have ok offers (${pop.okOffers} offers); playing ${triples.length}`);
  const cases: Case[] = [];
  for (const t of triples) {
    if (o.signal?.aborted) throw new Error('aborted');
    const play = playTriple(t, resolve, o.limit);
    cases.push({ ...t, play, sensible: false });
    if (yieldEvery && cases.length % yieldEvery === 0) await new Promise((r) => setImmediate(r));
  }
  // the judge sees only clean runs: a strict failure is not sensible whatever it would say
  const toJudge = cases.filter((c) => !c.play.strict.length);
  let calls = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let unanswered = 0;
  const ask = async (list: Case[]): Promise<Case[]> => {
    if (!o.provider.complete) throw new Error(`the provider ${o.provider.name} cannot judge (no complete())`);
    const items: JudgeItem[] = list.map((c) => ({ id: c.i, actor: c.actor, verb: judgedVerb(c), target: c.target, what: pairingSentence(c), trace: c.play.trace }));
    calls++;
    let text = '';
    try {
      const res = await o.provider.complete({
        system: judgeSystem(),
        messages: [{ role: 'user', content: judgeUser(items) }],
        maxTokens: 60 + 40 * items.length,
        temperature: 0,
        signal: AbortSignal.timeout(o.judgeTimeoutMs ?? 60000),
        meta: { job: 'judge', items, attempt: 1 },
      });
      tokensIn += res.usage.tokensIn;
      tokensOut += res.usage.tokensOut;
      text = res.text;
    } catch (err) {
      o.log?.(`[pairing] a judge call failed: ${(err as Error).message}`);
    }
    const got = readVerdicts(text);
    const missed: Case[] = [];
    for (const c of list) {
      const v = got.get(c.i);
      if (v) c.judged = v;
      else missed.push(c);
    }
    return missed;
  };
  for (let k = 0; k < toJudge.length; k += batch) {
    if (o.signal?.aborted) throw new Error('aborted');
    const missed = await ask(toJudge.slice(k, k + batch));
    // what an answer left out is asked once more, together
    if (missed.length) for (const c of await ask(missed)) unanswered += c.judged ? 0 : 1;
  }
  for (const c of cases) {
    if (c.play.strict.length) {
      c.reason = c.play.error ?? `${c.play.strict.join(', ')}: ${c.play.warnings.find((w) => c.play.strict.includes(w.code))?.msg ?? ''}`.trim();
      continue;
    }
    if (!c.judged) {
      c.reason = 'the judge gave no verdict';
      continue;
    }
    c.sensible = c.judged.sensible;
    if (!c.sensible) c.reason = `judge: ${c.judged.why || 'not sensible'}`;
  }
  return report(cases, { n, seed, pop, model, calls, batch, judged: toJudge.length, unanswered, tokensIn, tokensOut, ms: performance.now() - t0 });
}

function report(
  cases: Case[],
  x: { n: number; seed: number; pop: Population; model: string; calls: number; batch: number; judged: number; unanswered: number; tokensIn: number; tokensOut: number; ms: number },
): PairingReport {
  const k = cases.filter((c) => c.sensible).length;
  const { lo, hi } = wilson(k, cases.length);
  const byVerb: PairingReport['byVerb'] = {};
  const byRung: Record<string, number> = {};
  const failures: PairingReport['failures'] = {};
  for (const c of cases) {
    const v = (byVerb[c.verb] ??= { n: 0, sensible: 0 });
    v.n++;
    if (c.sensible) v.sensible++;
    const r = c.play.rung === null ? 'none' : String(c.play.rung);
    byRung[r] = (byRung[r] ?? 0) + 1;
    if (!c.sensible) (failures[c.verb] ??= []).push({ actor: c.actor, target: c.target, reason: c.reason ?? '', codes: c.play.strict });
  }
  return {
    n: cases.length,
    seed: x.seed,
    at: Date.now(),
    population: { actors: x.pop.actors.length, targets: x.pop.targets.length, pairs: x.pop.pairs, okPairs: x.pop.okPairs, okOffers: x.pop.okOffers },
    sensible: k,
    lo,
    hi,
    threshold: PASS_LOWER_BOUND,
    pass: cases.length > 0 && lo >= PASS_LOWER_BOUND,
    needed: neededFor(cases.length),
    ranClean: cases.filter((c) => !c.play.strict.length).length,
    byRung,
    byVerb,
    failures,
    judge: { model: x.model, calls: x.calls, batch: x.batch, judged: x.judged, unanswered: x.unanswered },
    tokensIn: x.tokensIn,
    tokensOut: x.tokensOut,
    costUsd: costUsd(x.model, x.tokensIn, x.tokensOut),
    ms: Math.round(x.ms),
    cases,
  };
}

/** A report without its per-triple cases (what the route's GET returns by default, and what the log keeps). */
export function brief(r: PairingReport): Omit<PairingReport, 'cases'> {
  const { cases: _cases, ...rest } = r;
  return rest;
}

/** The report as text for the owner: the verdict, the numbers, and what failed, verb by verb. */
export function pairingSummary(r: Omit<PairingReport, 'cases'>): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines = [
    `# Pairing harness (design §8.4, 1f)`,
    '',
    `${r.pass ? 'PASS' : 'FAIL'}: ${r.sensible} of ${r.n} triples sensible (${pct(r.n ? r.sensible / r.n : 0)}); 95% Wilson interval ${pct(r.lo)} to ${pct(r.hi)}; ` +
      `passing needs a lower bound of ${pct(r.threshold)}, that is ${r.needed} of ${r.n}.`,
    '',
    `- Seed ${r.seed}; ${r.population.actors} actors x ${r.population.targets} targets = ${r.population.pairs} pairs, ${r.population.okPairs} with ok offers (${r.population.okOffers} offers).`,
    `- ${r.ranClean} ran without a strict failure; rungs: ${Object.entries(r.byRung).map(([k, v]) => `${k === 'none' ? 'no program' : `rung ${k}`} ${v}`).join(', ')}.`,
    `- Judge ${r.judge.model}: ${r.judge.judged} judged in ${r.judge.calls} calls of up to ${r.judge.batch}${r.judge.unanswered ? `, ${r.judge.unanswered} left unanswered` : ''}; ${r.tokensIn.toLocaleString('en')} tokens in, ${r.tokensOut.toLocaleString('en')} out, $${r.costUsd.toFixed(4)}.`,
    `- ${(r.ms / 1000).toFixed(1)} s.`,
    '',
    '## By verb',
    '',
    '| verb | sensible | of |',
    '|---|---|---|',
    ...Object.entries(r.byVerb)
      .sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
      .map(([v, x]) => `| ${v} | ${x.sensible} | ${x.n} |`),
  ];
  const verbs = Object.keys(r.failures).sort();
  if (verbs.length) {
    lines.push('', '## Not sensible', '');
    for (const v of verbs) {
      lines.push(`### ${v} (${r.failures[v].length})`, '');
      for (const f of r.failures[v].slice(0, 40)) lines.push(`- ${f.actor} -> ${f.target}: ${f.reason}`);
      if (r.failures[v].length > 40) lines.push(`- ... and ${r.failures[v].length - 40} more`);
      lines.push('');
    }
  }
  return lines.join('\n');
}
