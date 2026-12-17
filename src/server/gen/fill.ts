/**
 * Offer coverage and the bulk fill (design §2.6, §4.4, §8.4 1f: "every offer on the set plays a validated
 * program").
 *
 * **Coverage.** For every set word (the code-drawn words of the lock file, gen/subjects.ts) and a standard actor (a
 * man; a dog for the verbs only a quadruped's program does: eat, drink, fetch), the offers the actor gets on the
 * thing (engine/offers.ts, click acts included), and for each the program the ladder would serve with no LLM: the
 * library's (rung 0) when it is validated on that cast, else a validated cached program for the cast's key (rung
 * 1), else the library's, failing. A role the offer leaves open (insert's item with empty hands) is played by a
 * stand-in from the set that meets its needs (a slice of bread). Verbs that take what the actor holds (throw, give,
 * carry, feeding the dog) are offered with the actor holding a slice of bread.
 *
 * **Validation** is gen/validate.ts's on the cast (the requester's subjects and the three fuzz variants), run once
 * and stored in `validations` under the cast as its subject: `self=man,target=horse` (roles in name order). Click
 * acts are `thing` programs: they run in the lab after the word's setup and the clicks before them, on the stock
 * figure and the re-proportioned and mirrored ones, with none of §4.4's `any` codes; stored under `self=<word>`.
 *
 * **Bulk fill.** An offer with no program, or whose program fails validation on its cast, gets a rung-4 program
 * job through the ladder (`Ladder.job`) for that cast, so the cache holds a validated program under the cast's key
 * and coverage serves it at rung 1. At most `concurrency` jobs at once, `maxJobs` and `maxUsd` (from the jobs'
 * `gen_jobs` costs) caps, one job per fill key (`verb|subject`), recorded as a `fill` row in `gen_jobs`, so a second
 * run skips what is filled or failed (unless `retryFailed`) and a run cut short resumes where it stopped. Click acts
 * are never refilled here: they are the word's own (figure/set-acts.ts).
 */
import { getFigure, withFigures } from '../../shared/figure/items';
import { anchorsOf } from '../../shared/figure/anchors';
import { labEngine, labThing, strictly, variantFigure, type LabRole, type LabRun, type LabVariant } from '../../shared/engine/lab';
import { queryOffers, type Offer, type OfferClass } from '../../shared/engine/offers';
import { STEP_S, type Engine } from '../../shared/engine/index';
import { needsMissing } from '../../shared/program/bind';
import { anchorSetOf } from '../../shared/program/rel';
import { figureOfEntity } from '../../shared/engine/transform';
import { CONTRACT, programHash, type Need, type Program } from '../../shared/program/schema';
import type { Entity } from '../../shared/types';
import type { WarnCode } from '../../shared/engine/codes';
import type { Db } from '../db';
import type { Ladder, Rung } from './ladder';
import { SET_WORDS } from './subjects';
import { ANY_FAILS, validateProgram } from './validate';
import { metered } from '../llm/meter';

/** The standard actors coverage asks for. */
export const ACTORS = ['man', 'dog'] as const;
export type ActorWord = (typeof ACTORS)[number];

/** What the actor holds for the verbs that take a held thing (throw, give, carry, feeding). */
export const HELD_PROBE = 'slice of bread';
/** Stand-ins for a role an offer leaves open, tried first in this order, then the rest of the set. */
const STAND_INS = ['slice of bread', 'tennis ball', 'cup', 'bucket', 'man', 'chair'];

/** One offer on a word, and the program it plays. */
export interface OfferRow {
  word: string;
  /** The standard actor it is offered to. */
  actor: ActorWord;
  verb: string;
  cls: OfferClass;
  /** Whether the offer is ok in the state it is asked in, and why not (the query's `why`). */
  ok: boolean;
  why?: Offer['why'];
  /** Who plays each role, as words (`self` is the actor, or the thing when the actor only starts it). */
  roles: Record<string, string>;
  /** The click's index, for a click act. */
  click?: number;
  /** The state it is offered and validated in, for a verb offered only in one (PREPARED), or with the thing's
   *  movers shut. */
  prepared?: (typeof PREPARED)[string] | 'shut';
  /** The cast's validation subject (`self=man,target=horse`). */
  subject: string;
  hash: string | null;
  body: Program | null;
  /** The ladder's rung (0: the library, or the thing's own click program; 1: the cache); null: no program. */
  rung: Rung | null;
  validated: boolean;
  problems?: string[];
}

export interface CoverageTotals {
  words: number;
  offers: number;
  withProgram: number;
  validated: number;
  failing: Array<{ word: string; verb: string; actor: ActorWord; problems: string[] }>;
}

export interface FillOpts {
  /** At most this many program jobs (default 50). */
  maxJobs?: number;
  /** Stop starting jobs once they have cost this many dollars (default 1). */
  maxUsd?: number;
  /** Only these set words (default all). */
  words?: string[];
  /** Jobs at once (default 2). */
  concurrency?: number;
  /** Try fill keys whose last job failed again. */
  retryFailed?: boolean;
}

export interface FillProgress {
  running: boolean;
  /** Fill keys queued (failing offers not filled or failed before). */
  queued: number;
  done: number;
  failed: number;
  /** Queued keys that a job for another cast filled first, or the caps left unstarted. */
  skipped: number;
  /** Dollars the jobs cost. */
  usd: number;
  errors: string[];
  startedAt?: number;
  finishedAt?: number;
}

/** A cast as a validation subject: its roles in name order. */
export function castSubject(cast: Record<string, LabRole | string>): string {
  return Object.keys(cast)
    .sort()
    .map((r) => {
      const c = cast[r];
      return `${r}=${typeof c === 'string' ? c : c.word}`;
    })
    .join(',');
}

/** The anchor a held thing rides at: the right hand's, else the mouth's. */
function holdAt(word: string): Entity['anchor'] | null {
  const f = getFigure(word);
  if (!f) return null;
  const list = anchorsOf(f).list;
  const a = list.find((x) => x.type === 'hand' && x.side === 'r') ?? list.find((x) => x.type === 'mouth');
  return a ? (`@${a.name}` as const) : null;
}

let probe: { engine: Engine; ids: Map<string, string> } | null = null;
/** One engine with every set word once, to test a role's needs on. */
function probeEngine(): { engine: Engine; ids: Map<string, string> } {
  if (probe) return probe;
  const ids = new Map<string, string>();
  const ents = SET_WORDS.map((w, i) => {
    ids.set(w, `p${i}`);
    return labThing(`p${i}`, w, [i * 4, 0, 40]);
  });
  probe = { engine: labEngine(ents), ids };
  return probe;
}

/** The first set word that meets a role's needs (the stand-ins first). */
export function standIn(need: Need, not: readonly string[] = []): string | null {
  const p = probeEngine();
  for (const w of standInOrder()) {
    if (not.includes(w)) continue;
    const id = p.ids.get(w);
    if (id && needsMissing(p.engine, p.engine.world.get(id)!, need).length === 0) return w;
  }
  return null;
}

let order: string[] | null = null;
/** The stand-ins first, then the set's things, then its living things (a ladybug is not put in a piggy bank while
 *  a thing would do). */
function standInOrder(): string[] {
  if (order) return order;
  const p = probeEngine();
  const alive = (w: string) => !!p.engine.props(p.engine.world.get(p.ids.get(w)!)!)?.flags?.includes('alive');
  const rest = SET_WORDS.filter((w) => !STAND_INS.includes(w));
  order = [...STAND_INS, ...rest.filter((w) => !alive(w)), ...rest.filter(alive)];
  return order;
}

/**
 * Verbs offered only in a state, and that state: a closed thing is not closed (it is opened first: its movers on),
 * a fire is put out only where one burns, one gets off only what one is on, and puts down or drops only what one
 * holds. Coverage asks for these offers in that state, and validates them in it (a state goes in the cast, an
 * attachment is made before the run).
 */
export const PREPARED: Readonly<Record<string, 'open' | 'on_fire' | 'on_it' | 'held'>> = { close: 'open', extinguish: 'on_fire', dismount: 'on_it', put_down: 'held', drop: 'held' };
/** The other state coverage tries: a thing's movers off, for an offer that fails on them being on (opening an open
 *  laptop, pulling a lever already pulled). */
const SHUT = 'shut';
const prepOf = (prep: string): (typeof PREPARED)[string] | typeof SHUT | undefined => (prep === SHUT ? SHUT : PREPARED[prep]);

/** The state a prepared verb's thing starts in. */
function preparedState(verb: string, word: string): Entity['state'] | undefined {
  const p = prepOf(verb);
  if (p === 'on_fire') return { on_fire: true };
  if (p === 'open' || p === SHUT) {
    const parts = getFigure(word)?.parts.filter((x) => x.mover) ?? [];
    return parts.length ? Object.fromEntries(parts.map((x) => [`op_${x.name}`, p === 'open'])) : undefined;
  }
  return undefined;
}

/** The place on the mount a rider is put for `dismount`: its first seat, else its deck. */
function mountAt(word: string): Entity['anchor'] | null {
  const f = getFigure(word);
  const list = f ? anchorsOf(f).list : [];
  const a = list.find((x) => x.type === 'seat') ?? list.find((x) => x.type === 'stand');
  return a ? (`@${a.name}` as const) : null;
}

/** The world an offer is asked in: the actor at the origin, the thing beside it, what the actor holds, and a
 *  prepared verb's state. */
function offerWorld(word: string, actor: ActorWord, holding: boolean, prep?: string): Engine | null {
  if (!getFigure(word)) return null;
  const state = prep ? preparedState(prep, word) : undefined;
  const ents: Entity[] = [labThing('actor', actor, [0, 0, 0]), labThing('thing', word, [1.5, 0, 0], state ? { state: { ...state } } : {})];
  if (holding) {
    const at = holdAt(actor);
    if (!at) return null;
    ents.push(labThing('held', HELD_PROBE, [0, 0, 0], { parent: 'actor', anchor: at }));
  }
  const engine = labEngine(ents);
  const p = prep ? prepOf(prep) : undefined;
  if (p === 'on_it') {
    const at = mountAt(word);
    if (!at || !engine.world.attach('actor', 'thing', at)) return null;
  } else if (p === 'held') {
    const at = holdAt(actor);
    if (!at || !engine.world.attach('thing', 'actor', at)) return null;
  }
  return engine;
}

/** The offers an actor gets on a word, one per verb: empty-handed, holding a slice of bread (the verbs that take
 *  what the actor holds, and an `insert` that needs an item), the prepared verbs in their states, and a verb whose
 *  offer fails on the thing's state (opening what is open) with its movers shut. An ok offer is taken over one
 *  that is not. */
export function offersOnWord(word: string, actor: ActorWord): Array<{ offer: Offer; engine: Engine; prep?: string }> {
  const best = new Map<string, { offer: Offer; engine: Engine; prep?: string }>();
  const take = (offer: Offer, engine: Engine, prep?: string) => {
    const had = best.get(offer.verb);
    if (!had || (!had.offer.ok && offer.ok)) best.set(offer.verb, { offer, engine, ...(prep ? { prep } : {}) });
  };
  for (const holding of [false, true]) {
    const engine = offerWorld(word, actor, holding);
    if (!engine) continue;
    for (const offer of queryOffers(engine, 'actor', { target: 'thing', acts: !holding })) {
      if (PREPARED[offer.verb]) continue;
      if (holding && !Object.values(offer.roles).includes('held')) continue;
      take(offer, engine);
    }
  }
  for (const prep of Object.keys(PREPARED)) {
    const engine = offerWorld(word, actor, false, prep);
    const offer = engine && queryOffers(engine, 'actor', { target: 'thing', verbs: [prep] })[0];
    if (offer) take(offer, engine, prep);
  }
  const stuck = [...best.values()].filter((x) => !x.offer.ok && x.offer.why === 'state' && !x.prep).map((x) => x.offer.verb);
  if (stuck.length) {
    const engine = offerWorld(word, actor, false, 'shut');
    if (engine) for (const offer of queryOffers(engine, 'actor', { target: 'thing', verbs: stuck })) take(offer, engine, 'shut');
  }
  return [...best.values()].sort((a, b) => (a.offer.verb < b.offer.verb ? -1 : a.offer.verb > b.offer.verb ? 1 : 0));
}

/** A stand-in item that goes into a slotted thing (`insert`): the first holdable set word an actor holding it is
 *  offered `insert` on the thing with, whole or as a unit (§2.7). */
function fittingItem(word: string): string | null {
  for (const w of standInOrder()) {
    if (w === word) continue;
    const engine = labEngine([labThing('actor', 'man', [0, 0, 0]), labThing('held', w, [0, 0, 0], { parent: 'actor', anchor: '@handR' }), labThing('thing', word, [1.5, 0, 0])]);
    const o = queryOffers(engine, 'actor', { target: 'thing', verbs: ['insert'] })[0];
    if (o?.ok && o.roles.item === 'held') return w;
  }
  return null;
}

/** The first anchor of these types an entity has, as an attachment place (a hand on the right). */
function placeOn(run: LabRun, id: string, ...types: string[]): Entity['anchor'] | undefined {
  const e = run.engine.world.get(id);
  const list = e ? (anchorSetOf(e)?.set.list ?? []) : [];
  for (const t of types) {
    const a = list.find((x) => x.type === t && (t !== 'hand' || x.side === 'r'));
    if (a) return `@${a.name}`;
  }
  return undefined;
}

/** A validation run's set-up for a prepared verb's attachment, made on the run's own figures (a variant's anchors):
 *  the rider on the mount, the thing in the hand. */
function preparer(prep: string): ((run: LabRun) => void) | undefined {
  const p = prepOf(prep);
  if (p === 'open' || p === SHUT)
    // the thing's movers on (off), by the run's own part names (a renamed variant's too)
    return (run) => {
      const e = run.engine.world.get(run.ids.target);
      const fig = e ? figureOfEntity(e) : null;
      for (const part of fig?.parts ?? []) if (part.mover) e!.state[`op_${part.name}`] = p === 'open';
    };
  if (p === 'on_it')
    return (run) => {
      const at = placeOn(run, run.ids.target, 'seat', 'stand');
      if (at) run.engine.world.attach(run.ids.self, run.ids.target, at);
    };
  if (p === 'held')
    return (run) => {
      const at = placeOn(run, run.ids.self, 'hand', 'mouth');
      if (at) run.engine.world.attach(run.ids.item, run.ids.self, at);
    };
  return undefined;
}

const cut = (s: string) => (s.length > 240 ? `${s.slice(0, 237)}...` : s);

/** Run a word's click acts in the lab and say what went wrong in click `i` (§4.4's `any` codes). */
export function checkClick(word: string, i: number): string[] {
  const problems: string[] = [];
  for (const v of ['stock', 'reproportioned', 'mirrored'] as LabVariant[]) {
    const fig = v === 'stock' ? null : variantFigure(word, v);
    withFigures(fig ? [fig] : [], () =>
      strictly(() => {
        const e = labEngine([labThing('it', word, [0, 0, 0])]);
        let k = -1;
        e.on((ev) => {
          if (ev.type === 'warn' && k === i && ANY_FAILS.has(ev.code as WarnCode)) problems.push(`[${v}] ${ev.code}: ${cut(ev.msg)}`);
        });
        const settle = () => {
          for (let t = 0; e.busy && t < 30; t += STEP_S) e.step();
        };
        try {
          e.setupAct('it');
          settle();
          for (k = 0; k <= i; k++) {
            e.act('it');
            settle();
            if (k === i && e.busy) problems.push(`[${v}] TIMEOUT: click ${i} still running after 30 s`);
          }
        } catch (err) {
          problems.push(`[${v}] STEP_SKIPPED: threw: ${cut((err as Error).message)}`);
        }
      }),
    );
  }
  return [...new Set(problems)];
}

export interface FillDeps {
  db: Db;
  ladder: Ladder;
  log?: (msg: string) => void;
  /** Work through the words not done yet in the background when the totals are asked for (default on). */
  warm?: boolean;
}

/** Coverage and the bulk fill over one database and ladder. Rows are cached per process until a fill stores
 *  something. */
export class Filler {
  private readonly rows = new Map<string, OfferRow[]>();
  private prog: FillProgress = { running: false, queued: 0, done: 0, failed: 0, skipped: 0, usd: 0, errors: [] };
  private warming = false;

  constructor(private readonly deps: FillDeps) {}

  /** The validation of a program on a cast: stored, else run now and stored. */
  private validation(hash: string, prog: Program, cast: Record<string, LabRole>, prepare?: (run: LabRun) => void): { ok: boolean; problems: string[] } {
    const subject = castSubject(cast);
    const row = this.deps.db.validationsOf(hash).find((v) => v.subject === subject);
    if (row) return { ok: row.ok, problems: ((row.report as { problems?: string[] }).problems ?? []).slice() };
    const ladder = this.deps.ladder;
    const v = validateProgram(prog, { cast, callables: (verb) => ladder.callables(verb), programs: ladder.depsOf(prog).map((d) => d.body), prepare });
    const problems = v.report.issues.slice(0, 6).map((i) => cut(`[${i.subject}] ${i.code}: ${i.msg}`));
    this.deps.db.putValidation({ hash, subject, contract: CONTRACT, ok: v.report.ok, report: { problems, subjects: v.report.subjects, stage: v.report.stage, kind: 'offer' } });
    return { ok: v.report.ok, problems };
  }

  /** A click's validation: stored, else run now and stored. */
  private clickValidation(hash: string, word: string, i: number): { ok: boolean; problems: string[] } {
    const subject = castSubject({ self: word });
    const row = this.deps.db.validationsOf(hash).find((v) => v.subject === subject);
    if (row) return { ok: row.ok, problems: ((row.report as { problems?: string[] }).problems ?? []).slice() };
    const problems = checkClick(word, i);
    this.deps.db.putValidation({ hash, subject, contract: CONTRACT, ok: !problems.length, report: { problems, kind: 'click', click: i } });
    return { ok: !problems.length, problems };
  }

  /** The cast of an offer as entity ids in its world, with stand-ins added for the roles a program needs and the
   *  offer leaves open (for `insert`, one that fits), and a prepared verb's state on the thing. */
  private castOf(engine: Engine, roles: Record<string, string>, prog: Program | null, prep?: string): { ids: Record<string, string>; cast: Record<string, LabRole> } | null {
    const ids: Record<string, string> = { ...roles };
    for (const [role, need] of Object.entries(prog?.roles ?? {})) {
      if (ids[role]) continue;
      const taken = Object.values(ids).map((id) => engine.world.get(id)?.word ?? '');
      const host = engine.world.get(ids.self ?? '');
      const w = (prog?.verb === 'insert' && role === 'item' && host ? fittingItem(host.word) : null) ?? standIn(need, taken);
      if (!w) return null;
      const id = `stand_${role}`;
      if (!engine.world.has(id)) engine.world.add(labThing(id, w, [-1.5, 0, 0]));
      ids[role] = id;
    }
    const cast: Record<string, LabRole> = {};
    for (const [role, id] of Object.entries(ids)) {
      const e = engine.world.get(id);
      if (!e) return null;
      const state = id === 'thing' && prep ? preparedState(prep, e.word) : undefined;
      cast[role] = state ? { word: e.word, state: { ...state } } : { word: e.word };
    }
    return { ids, cast };
  }

  /** One offer's row: the program served and whether it is validated on the cast. */
  private row(word: string, actor: ActorWord, offer: Offer, engine: Engine, prep?: string): OfferRow | null {
    const words = (roles: Record<string, string>) => Object.fromEntries(Object.entries(roles).map(([r, id]) => [r, engine.world.get(id)?.word ?? id]));
    const base = { word, actor, verb: offer.verb, cls: offer.class, ok: offer.ok, ...(offer.why ? { why: offer.why } : {}), ...(prep ? { prepared: prepOf(prep) } : {}) };
    if (offer.verb === 'click') return null;
    // the library's choice, on the offer's roles (with stand-ins for what it leaves open)
    const ids0 = offer.roles;
    let lib = engine.programs.choose(engine, offer.verb, ids0);
    const c = this.castOf(engine, ids0, lib ?? engine.programs.candidates(offer.verb).find((p) => Object.keys(p.roles).every((r) => r in ids0 || r === 'item' || r === 'tool')) ?? null, prep);
    if (!c) return { ...base, roles: words(ids0), subject: castSubject(words(ids0)), hash: null, body: null, rung: null, validated: false, problems: ['no stand-in meets a role the offer leaves open'] };
    lib ??= engine.programs.choose(engine, offer.verb, c.ids);
    // a quadruped's verbs only, for the dog
    if (actor === 'dog' && !(c.ids.self === 'actor' && lib?.roles.self?.rig?.includes('quad'))) return null;
    const subject = castSubject(c.cast);
    const prepare = prep ? preparer(prep) : undefined;
    const req = { verb: offer.verb, roles: c.ids, engine };
    let failed: { hash: string; body: Program; problems: string[] } | null = null;
    if (lib) {
      const hash = programHash(lib);
      const v = this.validation(hash, lib, c.cast, prepare);
      if (v.ok) return { ...base, roles: words(c.ids), subject, hash, body: lib, rung: 0, validated: true };
      failed = { hash, body: lib, problems: v.problems };
    }
    const hit = this.deps.ladder.exact(req);
    if (hit?.program && hit.hash) {
      const v = this.validation(hit.hash, hit.program, c.cast, prepare);
      if (v.ok) return { ...base, roles: words(c.ids), subject, hash: hit.hash, body: hit.program, rung: 1, validated: true };
      failed ??= { hash: hit.hash, body: hit.program, problems: v.problems };
      if (!lib) return { ...base, roles: words(c.ids), subject, hash: hit.hash, body: hit.program, rung: 1, validated: false, problems: v.problems };
    }
    if (failed) return { ...base, roles: words(c.ids), subject, hash: failed.hash, body: failed.body, rung: 0, validated: false, problems: failed.problems };
    return { ...base, roles: words(c.ids), subject, hash: null, body: null, rung: null, validated: false, problems: ['no program binds'] };
  }

  /** A word's offer rows for an actor (cached). For the dog, only the verbs a quadruped's program does. */
  wordRows(word: string, actor: ActorWord = 'man'): OfferRow[] {
    const key = `${word}|${actor}`;
    const hit = this.rows.get(key);
    if (hit) return hit;
    const out: OfferRow[] = [];
    for (const { offer, engine, prep } of offersOnWord(word, actor)) {
      if (offer.verb === 'click') {
        const clicks = getFigure(word)?.act?.v2?.click ?? [];
        clicks.forEach((p, i) => {
          const hash = programHash(p);
          const v = this.clickValidation(hash, word, i);
          out.push({ word, actor, verb: 'click', cls: offer.class, ok: offer.ok, ...(offer.why ? { why: offer.why } : {}), roles: { self: word }, click: i, subject: castSubject({ self: word }), hash, body: p, rung: 0, validated: v.ok, ...(v.ok ? {} : { problems: v.problems }) });
        });
        continue;
      }
      const r = this.row(word, actor, offer, engine, prep);
      if (r) out.push(r);
    }
    this.rows.set(key, out);
    return out;
  }

  /** Whether a word's rows are cached already (the totals route reads only those, and warms the rest). */
  cached(word: string, actor: ActorWord): boolean {
    return this.rows.has(`${word}|${actor}`);
  }

  /** Every set word's rows, for the man and the dog. */
  coverage(words: readonly string[] = SET_WORDS): OfferRow[] {
    const out: OfferRow[] = [];
    for (const w of words) for (const a of ACTORS) out.push(...this.wordRows(w, a));
    return out;
  }

  /** Totals over rows. */
  static totals(rows: readonly OfferRow[]): CoverageTotals {
    return {
      words: new Set(rows.map((r) => r.word)).size,
      offers: rows.length,
      withProgram: rows.filter((r) => r.hash).length,
      validated: rows.filter((r) => r.validated).length,
      failing: rows.filter((r) => !r.validated).map((r) => ({ word: r.word, verb: r.click !== undefined ? `click#${r.click}` : r.verb, actor: r.actor, problems: r.problems ?? [] })),
    };
  }

  /** Totals from what is cached now, and how many words are still to do; warms the rest in the background, a word
   *  at a time, so asking is cheap. */
  totalsNow(): CoverageTotals & { pending: number } {
    const done = SET_WORDS.filter((w) => ACTORS.every((a) => this.cached(w, a)));
    const pending = SET_WORDS.length - done.length;
    if (pending && !this.warming && this.deps.warm !== false) {
      this.warming = true;
      const next = () => {
        const w = SET_WORDS.find((x) => !ACTORS.every((a) => this.cached(x, a)));
        if (!w) {
          this.warming = false;
          return;
        }
        try {
          for (const a of ACTORS) this.wordRows(w, a);
        } catch (err) {
          this.deps.log?.(`[fill] coverage of ${w} failed: ${(err as Error).message}`);
          for (const a of ACTORS) this.rows.set(`${w}|${a}`, []);
        }
        setTimeout(next, 0);
      };
      setTimeout(next, 0);
    }
    return { ...Filler.totals(this.coverage(done)), pending };
  }

  /** Forget the cached rows (a fill stored programs; votes retired one). */
  invalidate(): void {
    this.rows.clear();
  }

  progress(): FillProgress {
    return { ...this.prog, errors: this.prog.errors.slice(-20) };
  }

  /** Start the bulk fill in the background, once the queue is known (coverage of the words not cached yet runs
   *  first, a word at a time, yielding between words). Returns how many fill keys it queued; `ok: false` when one
   *  is running already. */
  start(opts: FillOpts = {}): Promise<{ ok: boolean; queued: number }> {
    // its LLM calls are the fill's (llm/meter.ts)
    return metered({ kind: 'fill' }, async () => {
    if (this.prog.running) return { ok: false, queued: 0 };
    this.prog = { running: true, queued: 0, done: 0, failed: 0, skipped: 0, usd: 0, errors: [], startedAt: Date.now() };
    let queue: OfferRow[];
    try {
      for (const w of this.wordsOf(opts)) {
        for (const a of ACTORS) this.wordRows(w, a);
        await new Promise((r) => setTimeout(r, 0));
      }
      queue = this.queue(opts);
    } catch (err) {
      this.prog = { ...this.prog, running: false, errors: [(err as Error).message], finishedAt: Date.now() };
      return { ok: false, queued: 0 };
    }
    void this.run(opts, queue).catch((err) => {
      this.prog.errors.push((err as Error).message);
      this.prog.running = false;
    });
    return { ok: true, queued: queue.length };
  });
  }

  private wordsOf(opts: FillOpts): readonly string[] {
    return opts.words?.length ? SET_WORDS.filter((w) => opts.words!.includes(w)) : SET_WORDS;
  }

  /** The failing offers to fill, one per fill key, without those filled or failed before. */
  queue(opts: FillOpts = {}): OfferRow[] {
    const words = this.wordsOf(opts);
    const jobs = this.deps.db.jobs('fill');
    const last = new Map<string, string>();
    for (const j of jobs) last.set(j.key, j.state);
    const seen = new Set<string>();
    const out: OfferRow[] = [];
    for (const r of this.coverage(words)) {
      if (r.validated || r.click !== undefined) continue;
      const key = `${r.verb}|${r.subject}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const state = last.get(key);
      if (state === 'done' || state === 'running' || (state === 'failed' && !opts.retryFailed)) continue;
      out.push(r);
    }
    return out;
  }

  /** Run the bulk fill to its end (the route starts it in the background; tests and the script await it). */
  run(opts: FillOpts = {}, queue = this.queue(opts)): Promise<FillProgress> {
    // its LLM calls are the fill's (llm/meter.ts)
    return metered({ kind: 'fill' }, async () => {
    const maxJobs = opts.maxJobs ?? 50;
    const maxUsd = opts.maxUsd ?? 1;
    this.prog = { running: true, queued: queue.length, done: 0, failed: 0, skipped: 0, usd: 0, errors: [], startedAt: Date.now() };
    let started = 0;
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const r = queue[next++];
        if (started >= maxJobs || this.prog.usd >= maxUsd) {
          this.prog.skipped++;
          continue;
        }
        // another cast's job may have filled this key's program already
        this.rows.delete(`${r.word}|${r.actor}`);
        const now = this.wordRows(r.word, r.actor).find((x) => x.verb === r.verb && x.subject === r.subject);
        if (!now || now.validated) {
          this.prog.skipped++;
          continue;
        }
        started++;
        await this.fillOne(r);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 2) }, worker));
    } finally {
      this.prog.running = false;
      this.prog.finishedAt = Date.now();
      this.invalidate();
    }
    this.deps.log?.(`[fill] ${this.prog.done} filled, ${this.prog.failed} failed, ${this.prog.skipped} skipped, $${this.prog.usd.toFixed(4)}`);
    return this.progress();
  });
  }

  /** One fill key: a rung-4 job for the row's cast, then the row again. */
  private async fillOne(r: OfferRow): Promise<void> {
    const db = this.deps.db;
    const key = `${r.verb}|${r.subject}`;
    const fillId = db.startJob('fill', key);
    const ids: Record<string, string> = {};
    const engine = labEngine(
      Object.entries(r.roles).map(([role, word], i) => {
        ids[role] = `${role}_1`;
        return labThing(ids[role], word, [i * 2, 0, i % 2 ? 1.5 : 0]);
      }),
    );
    try {
      const res = await this.deps.ladder.job({ verb: r.verb, roles: ids, engine });
      const cost = res.jobId ? (db.job(res.jobId)?.cost_usd ?? 0) : 0;
      this.prog.usd += cost;
      this.rows.delete(`${r.word}|${r.actor}`);
      const after = this.wordRows(r.word, r.actor).find((x) => x.verb === r.verb && x.subject === r.subject);
      if (res.ok && after?.validated) {
        this.prog.done++;
        db.finishJob(fillId, 'done', { attempts: 1 });
      } else {
        const why = res.ok ? `written (${res.hash}) but not validated on ${r.subject}: ${(after?.problems ?? []).join('; ')}` : (res.error ?? 'failed');
        this.prog.failed++;
        this.prog.errors.push(cut(`${key}: ${why}`));
        db.finishJob(fillId, 'failed', { attempts: 1, error: why.slice(0, 2000) });
      }
    } catch (err) {
      this.prog.failed++;
      this.prog.errors.push(cut(`${key}: ${(err as Error).message}`));
      db.finishJob(fillId, 'failed', { attempts: 1, error: (err as Error).message.slice(0, 2000) });
    }
  }
}
