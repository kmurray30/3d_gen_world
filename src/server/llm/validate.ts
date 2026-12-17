/**
 * Validation of streamed commands (design §6.4): each step the command LLM streams is parsed strictly as a v2 step
 * (`Step2Schema`), its references are mapped and checked, and what the client cannot resolve itself is resolved
 * here and sent beside it (§3.10). A step that fails is dropped with an `error` event; a `par`'s steps are dropped
 * one at a time.
 *
 * Every `Id`, `Ref`, `Role` and `RoleValue` field is walked, through `par`, `if`, `each`, `use` and conditions
 * (streamed.ts), and each role part mapped: `player` stays the player (the client gives them a body to move when a
 * step makes them its actor, engine/body.ts; their anchors are checked on a person's), the ref
 * of a thing the command spawns, builds or takes off becomes its allocated id, a world entity id stays, and so does
 * a name bound by `pick`, `each` or `use … as` inside its step; anything else drops the step. A `call` resolves
 * through the ladder (gen/ladder.ts, §4.1) when the validator has one: a library verb whose needs are met stays as
 * it is; any other verb gets the program the ladder finds or writes, pinned by hash (`prog`) and sent ahead of the
 * step (`programs`, §4.8), after a dry bind on the request's world; one the ladder cannot resolve becomes a `say`
 * with an `error`. Without a ladder a call runs a library verb only, and one to any other verb is dropped. Every anchor and part name is checked as the engine will bind it (bind.ts, rel.ts):
 * a building's joints and pieces by name (`findMovers`, `findPieceName`), a code-drawn thing's anchors and parts on
 * its figure. A reference that resolves to nothing is repaired inline, with a `warn` event, only when exactly one
 * anchor the field can take fits (for `operate`, one on a mover); a part name is never guessed. Otherwise the step
 * is dropped with an `error` listing the real anchors.
 */
import type { CompactWorld, StreamEvent, WordResolution } from '../../shared/schema';
import { Step2Schema, type Program, type Step2, type StepOf } from '../../shared/program/schema';
import { LIBRARY } from '../../shared/program/library';
import { MAX_ID, eachStep, holdsOp, picked, walkStep, withRole, type RefSite, type StepResolutions } from '../../shared/program/streamed';
import { guarded } from '../../shared/program/bind';
import { structureNamed } from '../../shared/program/rel';
import { ANCHOR_REF, anchorsOf, isAnchorType, parseAnchorRef, resolveIn, type AnchorRef, type AnchorSet, type FigAnchor } from '../../shared/figure/anchors';
import { figureFor } from '../../shared/figure/items';
import { isPartKind, lexiconKind } from '../../shared/figure/kinds';
import type { Figure } from '../../shared/figure/types';
import { structureAnchors } from '../../shared/structure/anchors';
import { movers, pieceNames } from '../../shared/structure/joints';
import type { Structure } from '../../shared/structure/types';
import type { Kind } from '../../shared/types';
import type { StructureResolver } from '../structures';
import type { ModelHook } from '../gen/models';
import type { ModelDelivery } from '../../shared/figure/model';
import type { Vocab } from '../vocab';
import { isLibraryVerb, phraseOf, type Ladder, type Rung } from '../gen/ladder';
import { bodyRoles, factsOf, requestEngine, type Fact } from '../gen/world';
import { BODY_WORD } from '../../shared/engine/body';
import type { Engine } from '../../shared/engine/index';

export interface Validated {
  /** The step to stream, its references mapped (none when it was dropped). */
  step?: Step2;
  /** What the client cannot resolve itself (§3.10). */
  res?: StepResolutions;
  /** Why steps were dropped (`error` events). */
  errors: string[];
  /** What was repaired or left out (`warn` events). */
  warns: string[];
  /** Generated models the step's words use (§4.6), to send before it. */
  models?: ModelDelivery[];
  /** Programs the ladder chose for this step's calls, to send before it (§4.8), callees first. */
  programs?: Array<{ hash: string; body: Program }>;
  /** How each call in it was resolved. */
  calls?: Array<{ verb: string; rung?: Rung; ms: number; ok: boolean }>;
}

/** What resolves calls (§4.1): the ladder, and how to stream what the actor does while a program is written. */
export interface CallHooks {
  ladder: Ladder;
  /** Streams a step at once (the actor thinking while a rung-4 job runs). */
  emit?: (ev: StreamEvent) => Promise<void>;
  /** The command's seed for the ladder's A/B pick (1f). */
  seed?: string;
}

/** A thing a step may name: a world entity, or one this command makes. */
interface Known {
  word: string;
  kind: Kind;
  /** A building's generator and params, from the world line (regenerated to check its anchors and joints). */
  gen?: { gen: string; params: Record<string, unknown> };
  /** A building this command built. */
  structure?: Structure;
  /** The pieces and joints the world line printed for it. */
  parts?: string[];
}

type Anchors = { fig: Figure | null; set: AnchorSet; structure?: Structure };

/** The player, whose anchors are a person's (the body the client gives them). */
const PLAYER_KNOWN: Known = { word: BODY_WORD, kind: 'human' };

/** Why a step is dropped. */
class Drop extends Error {}

/** The anchor types `operate` works: those on movers (a grip works its hinge's part, but is not one). */
const MOVER_TYPES = new Set(['hinge', 'slider', 'spinner', 'light']);
/** The anchor types a place field (and an occupant reference) can take. */
const PLACE_TYPES = new Set(['top', 'seat', 'stand', 'slot', 'inside', 'pocket', 'mouth', 'hook']);
/** How many anchors an error lists. */
const LIST_MAX = 16;

const fit = (stem: string, suffix = '') => stem.slice(0, MAX_ID - suffix.length) + suffix;

/** The shared library's verbs, each with the roles any of its programs has. */
const LIBRARY_ROLES = new Map<string, Set<string>>();
for (const p of LIBRARY) {
  const roles = LIBRARY_ROLES.get(p.verb) ?? new Set<string>();
  for (const r of Object.keys(p.roles)) roles.add(r);
  LIBRARY_ROLES.set(p.verb, roles);
}

/* ----- references written the way the world line reads, not the way the grammar wants (§6.4) ----- */

/** Fields whose string values are references (or lists of them) wherever they appear in a step. */
const REF_FIELDS = new Set(['id', 'to', 'where', 'part', 'at', 'from', 'in', 'of', 'anchor', 'bring', 'into', 'free', 'has', 'held', 'by', 'fits', 'face', 'alt']);
/** Ops whose `part` names a piece of the thing in `id`, so a bare part name is that thing's. */
const PART_OF_ID = new Set(['operate', 'pose', 'detach', 'reattach']);

/**
 * A copy of a raw step with references a model often writes loosely spelled as the grammar wants, each noted in
 * `fixed`: an anchor's name after `@` (`toaster_1@sliderL`, the name the world line prints, is `toaster_1.sliderL`),
 * a space for the dot (`toaster_1 lever`), a capitalised type (`door_1@Hinge`), and a bare part name in an op on
 * one thing (`part: "lever"` on `toaster_1` is `toaster_1.lever`). What it makes is still checked like any other
 * reference, so a name the thing lacks still drops the step.
 */
export function spellRefs(raw: unknown, fixed: string[]): unknown {
  const fix = (v: string): string => {
    const k = kindRef(v);
    if (k) return k;
    if (ANCHOR_REF.test(v)) return v;
    const t = v.trim();
    let m = /^([A-Za-z0-9_]{1,64})\s*@\s*([A-Za-z0-9_]{1,40})(:[lrc])?$/.exec(t);
    if (m) {
      const lower = m[2].toLowerCase();
      const out = isAnchorType(lower) ? `${m[1]}@${lower}${m[3] ?? ''}` : `${m[1]}.${m[2]}${m[3] ?? ''}`;
      if (ANCHOR_REF.test(out)) return out;
    }
    m = /^([A-Za-z0-9_]{1,64})\s*[.\s]\s*([A-Za-z0-9_]{1,40})$/.exec(t);
    if (m && ANCHOR_REF.test(`${m[1]}.${m[2]}`)) return `${m[1]}.${m[2]}`;
    return v;
  };
  const note = (from: string, to: string) => {
    if (from !== to) fixed.push(`reference "${from.slice(0, 60)}" read as "${to}"`);
    return to;
  };
  // names the step binds itself (`pick`, `each`, `use ... as`) are never a part's
  const bound = new Set<string>();
  const binds = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(binds);
    if (!x || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (k === 'as' && typeof v === 'string') bound.add(v);
      else binds(v);
    }
  };
  binds(raw);
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (!x || typeof x !== 'object') return x;
    const o = { ...(x as Record<string, unknown>) };
    for (const [k, v] of Object.entries(o)) {
      if (REF_FIELDS.has(k) && typeof v === 'string') o[k] = note(v, fix(v));
      else if (REF_FIELDS.has(k) && Array.isArray(v)) o[k] = v.map((y) => (typeof y === 'string' ? note(y, fix(y)) : walk(y)));
      else if (v && typeof v === 'object') o[k] = walk(v);
    }
    // a bare part name in an op on one thing is that thing's part (a type word is its anchor of that type)
    if (typeof o.op === 'string' && PART_OF_ID.has(o.op) && typeof o.id === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(o.id)) {
      const bare = (p: unknown) => {
        if (typeof p !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(p) || p === o.id || p === 'player' || bound.has(p) || /_\d+$/.test(p)) return p;
        return note(p, isAnchorType(p) ? `${o.id}@${p}` : `${o.id}.${p}`);
      };
      o.part = Array.isArray(o.part) ? o.part.map(bare) : bare(o.part);
    }
    return o;
  };
  return walk(raw);
}

/**
 * A part by kind written with a word the kinds lexicon reads rather than the kind itself, or with its side run on:
 * `baby_1%armR` is `baby_1%upper_arm:r`, `man_1%arm_l` is `man_1%upper_arm:l`, `dog_1%paw` is `dog_1%foot`. A word
 * that is no kind at all (`cheese_1%slice`) is the part of that name, `cheese_1.slice`. Null when the reference
 * is not `role%word` or is fine as it is.
 */
export function kindRef(v: string): string | null {
  // a side is a capital run on (armR) or a letter after _ or : (arm_l, arm:r)
  const m = /^\s*([A-Za-z0-9_]{1,64})%([A-Za-z_]{2,24}?)(?:([LRC])|[_:]([lrcLRC]))?(\.[a-z]{2,8})?\s*$/.exec(v);
  if (!m || (ANCHOR_REF.test(v) && parseAnchorRef(v))) return null;
  const [, role, word, cap, low, sub] = m;
  const side = cap ?? low;
  const kind = isPartKind(word.toLowerCase()) ? word.toLowerCase() : lexiconKind(word);
  const out = kind ? `${role}%${kind}${side ? `:${side.toLowerCase()}` : ''}${sub ?? ''}` : `${role}.${word}${side ?? ''}`;
  return ANCHOR_REF.test(out) && parseAnchorRef(out) ? out : null;
}

/** The raw value at a schema issue's path, to show what was wrong. */
function valueAt(raw: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let x = raw;
  for (const k of path) {
    if (!x || typeof x !== 'object') return undefined;
    x = (x as Record<PropertyKey, unknown>)[k];
  }
  return x;
}

export class CommandValidator {
  /** Refs of things this command spawned, built or took off, to their allocated ids. */
  private readonly refs = new Map<string, string>();
  private readonly known = new Map<string, Known>();
  /** World buildings regenerated from their params (null: they could not be). */
  private readonly rebuilt = new Map<string, Structure | null>();
  /** The current step's words that resolve to a generated model (or its placeholder). */
  private generated = new Map<string, WordResolution>();

  /** Programs sent ahead of calls in this command so far (each goes once). */
  private readonly sent = new Set<string>();
  /** The request's world for dry binds, and the `known` it was made from. */
  private dry: { engine: Engine; size: number } | null = null;

  constructor(
    private readonly vocab: Vocab,
    private readonly context: CompactWorld,
    private readonly structures?: StructureResolver,
    private readonly command?: string,
    /** Generated models: what a spawned or morphed word's model is here, and the model job for an unknown one. */
    private readonly models?: ModelHook,
    private readonly hooks?: CallHooks,
  ) {
    for (const e of context.entities) {
      this.known.set(e.id, { word: e.word, kind: e.kind, ...(e.structure ? { gen: e.structure } : {}), ...(e.parts ? { parts: e.parts } : {}) });
    }
  }

  async handle(raw: unknown): Promise<Validated> {
    const fixed: string[] = [];
    const parsed = Step2Schema.safeParse(spellRefs(raw, fixed));
    if (!parsed.success) {
      const op = (raw as { op?: unknown })?.op;
      const issue = parsed.error.issues[0];
      const path = issue?.path.length ? `${issue.path.join('.')}: ` : '';
      const got = issue ? valueAt(raw, issue.path) : undefined;
      const shown = typeof got === 'string' ? ` (got "${got.slice(0, 60)}")` : '';
      return { errors: [`invalid step${typeof op === 'string' ? ` (${op})` : ''}: ${path}${issue?.message ?? 'schema'}${shown}`], warns: fixed };
    }
    const step = parsed.data;
    const out: Validated = { errors: [], warns: [...fixed] };
    const res: StepResolutions = {};
    if (step.op === 'par') {
      // a par's steps stand or fall one at a time; a pick's name is there for the ones after it
      const kept: Step2[] = [];
      const names: string[] = [];
      for (const s of step.do) {
        const r = await this.unit(s, names, out, res);
        if (!r) continue;
        kept.push(r);
        names.push(...picked(r));
      }
      if (kept.length) out.step = kept.length === 1 ? kept[0] : { op: 'par', do: kept };
    } else {
      const r = await this.unit(step, [], out, res);
      if (r) out.step = r;
    }
    if (out.step && (res.words || res.structures)) out.res = res;
    if (!out.step) delete out.models;
    if (out.step && this.hooks && holdsOp(out.step, 'call')) await this.resolveCalls(out);
    return out;
  }

  /* ----- calls through the ladder (§4.1, §4.8) ----- */

  /** The request's world as a headless engine: the world line's things and those this command made so far. */
  private dryEngine(): Engine {
    if (this.dry && this.dry.size === this.known.size) return this.dry.engine;
    const facts: Fact[] = factsOf(this.context);
    const listed = new Set(facts.map((f) => f.id));
    for (const f of facts) {
      const k = this.known.get(f.id);
      const got = k?.gen ? this.anchorsOf(f.id, k) : null;
      if (got && got !== 'unknown' && got.structure) f.structure = got.structure;
    }
    for (const [id, k] of this.known) if (!listed.has(id)) facts.push({ id, word: k.word, kind: k.kind, ...(k.structure ? { structure: k.structure } : {}) });
    const engine = requestEngine(facts, this.context.player.pos);
    this.dry = { engine, size: this.known.size };
    return engine;
  }

  /** Resolve every call in a validated step through the ladder: pin and send what it chose, or say why not. */
  private async resolveCalls(out: Validated): Promise<void> {
    const calls: Array<StepOf<'call'>> = [];
    eachStep(out.step!, (s) => s.op === 'call' && calls.push(s));
    for (const c of calls) {
      const lib = isLibraryVerb(c.verb);
      const phrase = phraseOf(c.verb);
      const ids = Object.values(c.roles).map((v) => v.split('.')[0]);
      // a role named by a name bound at run time (pick, each, use ... as): only the receiving engine can choose
      if (ids.some((id) => id !== 'player' && !this.known.has(id))) {
        if (!lib) this.cannot(c, out, `call ${c.verb}: a verb the library lacks must name its things by id`);
        continue;
      }
      const self = c.roles.self?.split('.')[0];
      const res = await this.hooks!.ladder.resolve(
        { verb: c.verb, roles: bodyRoles(c.roles), phrase, engine: this.dryEngine(), ...(this.hooks!.seed ? { seed: this.hooks!.seed } : {}) },
        {
          onJob: async () => {
            if (!this.hooks?.emit || !self || self === 'player') return;
            // the actor thinks while the program is written (§4.1)
            const think: Step2 = { op: 'par', do: [{ op: 'anim', id: self, name: 'think' }, { op: 'say', id: self, text: `Hmm... ${phrase}?`, dur: 2 }] };
            await this.hooks.emit({ t: 'step', step: think });
          },
        },
      );
      (out.calls ??= []).push({ verb: c.verb, ...(res.rung !== undefined ? { rung: res.rung } : {}), ms: Math.round(res.ms * 10) / 10, ok: res.ok });
      if (!res.ok) {
        this.cannot(c, out, `call ${c.verb}: ${res.error ?? 'no program'}`);
        continue;
      }
      if (res.library || !res.program || !res.hash) continue;
      c.verb = res.verb;
      c.prog = res.hash;
      for (const p of [...(res.deps ?? []), { hash: res.hash, body: res.program }]) {
        if (this.sent.has(p.hash)) continue;
        this.sent.add(p.hash);
        (out.programs ??= []).push(p);
      }
    }
  }

  /** A call nothing resolves becomes its actor saying so, with an `error`. */
  private cannot(c: StepOf<'call'>, out: Validated, why: string): void {
    out.errors.push(why);
    const self = c.roles.self?.split('.')[0];
    const say: Step2 = { op: 'say', ...(self && self !== 'player' ? { id: self } : {}), text: `I don't know how to ${phraseOf(c.verb)}.`.slice(0, 120), dur: 2 };
    const o = c as unknown as Record<string, unknown>;
    for (const k of Object.keys(o)) delete o[k];
    Object.assign(o, say);
  }

  /** One step that stands or falls as a whole: mapped and checked, or dropped with what it changed undone. */
  private async unit(step: Step2, names: readonly string[], out: Validated, res: StepResolutions): Promise<Step2 | null> {
    // a call runs a verb of the shared library (sit, eat, pick_up...); the ladder that writes verbs the library
    // lacks is 1e, so a call to any other verb, or with a role the verb does not have, drops the step
    if (holdsOp(step, 'call')) {
      let bad: string | null = null;
      eachStep(step, (s) => {
        if (s.op !== 'call' || bad) return;
        const roles = LIBRARY_ROLES.get(s.verb);
        // with the ladder, a verb the library lacks is resolved (or written) once the step is mapped
        if (!roles && this.hooks && 'self' in s.roles) return;
        if (!roles) bad = `call ${s.verb}: no shared verb "${s.verb}" (there are ${[...LIBRARY_ROLES.keys()].join(', ')}); step dropped`;
        else if (!('self' in s.roles)) bad = `call ${s.verb}: it needs a self role; step dropped`;
        else {
          const extra = Object.keys(s.roles).find((r) => !roles.has(r));
          if (extra) bad = `call ${s.verb}: no role "${extra}" (its roles: ${[...roles].join(', ')}); step dropped`;
        }
      });
      if (bad) {
        out.errors.push(bad);
        return null;
      }
    }
    // what spawns become is decided first (the classifier may be asked), in the order the walk meets them
    const spawns: Array<{ built: { structure: Structure; label: string } | null; res: WordResolution }> = [];
    const pending: Step2[] = [];
    eachStep(step, (s) => (s.op === 'spawn' || (s.op === 'set' && !!s.word)) && pending.push(s));
    // a word's generated model (or a model job for an unknown word, §4.6) decides what it resolves to
    const generated = new Map<string, WordResolution>();
    const model = async (word: string, alt?: readonly string[]) => {
      const m = this.models && !generated.has(word) ? await this.models.forWord(word, alt) : null;
      if (!m) return;
      generated.set(word, m.res);
      if (m.model && !out.models?.some((d) => d.hash === m.model!.hash)) (out.models ??= []).push(m.model);
    };
    for (const s of pending) {
      if (s.op === 'set' && s.word) await model(s.word, s.alt);
      if (s.op !== 'spawn') continue;
      const built = this.structures ? await this.structures.forSpawn(s.word, s.alt, this.command).catch(() => null) : null;
      if (!built) await model(s.word, s.alt);
      spawns.push({ built, res: generated.get(s.word) ?? this.vocab.resolve(s.word, s.alt) });
    }
    this.generated = generated;
    const refs = new Map(this.refs);
    const known = new Map(this.known);
    const warns: string[] = [];
    const words: Record<string, WordResolution> = {};
    const structures: NonNullable<StepResolutions['structures']> = {};
    let nth = 0;
    try {
      const mapped = walkStep(
        step,
        {
          ref: (ref, site) => this.mapRef(ref, site, warns),
          done: (s) => {
            switch (s.op) {
              case 'spawn': {
                const plan = spawns[nth++];
                if (plan.built) {
                  // a building word builds (v1 did the same)
                  const id = this.allocate(s.ref, s.word);
                  this.known.set(id, { word: plan.built.label, kind: 'object', structure: plan.built.structure });
                  structures[id] = plan.built;
                  return { op: 'build', ref: id, word: s.word, at: s.at, ...(s.delay !== undefined ? { delay: s.delay } : {}) };
                }
                const id = this.allocate(s.ref, s.word);
                this.known.set(id, { word: plan.res.word, kind: plan.res.kind });
                words[s.word] = plan.res;
                return { ...s, ref: id };
              }
              case 'build': {
                const built = this.structures?.forBuild(s.word, s.gen, s.params, s.parts) ?? null;
                if (!built) throw new Drop(`build ${s.ref}: could not build "${s.word}"`);
                const id = this.allocate(s.ref, s.word);
                this.known.set(id, { word: built.label, kind: 'object', structure: built.structure });
                structures[id] = built;
                return { op: 'build', ref: id, word: s.word, at: s.at, ...(s.delay !== undefined ? { delay: s.delay } : {}) };
              }
              case 'detach':
                return this.detach(s);
              case 'set':
                return this.set(s, words, structures, warns);
              case 'say':
                // a say by the player is narration
                if (s.id === 'player') {
                  const { id: _id, ...rest } = s;
                  return rest;
                }
                return s;
              default:
                return s;
            }
          },
        },
        names,
      );
      out.warns.push(...warns);
      if (Object.keys(words).length) res.words = { ...res.words, ...words };
      if (Object.keys(structures).length) res.structures = { ...res.structures, ...structures };
      return mapped;
    } catch (err) {
      if (!(err instanceof Drop)) throw err;
      // what the step allocated is given back
      this.refs.clear();
      for (const [k, v] of refs) this.refs.set(k, v);
      this.known.clear();
      for (const [k, v] of known) this.known.set(k, v);
      out.errors.push(err.message);
      return null;
    }
  }

  /* ----- references ----- */

  private mapRef(ref: string, site: RefSite, warns: string[]): string {
    const r = parseAnchorRef(ref);
    if (!r) throw new Drop(`${site.op} ${site.field}: "${ref}" is not a reference`);
    if (site.names.has(r.role)) return ref;
    // the player is an actor like anyone (their body, a person's anchors), and narration when they say something
    if (r.role === 'player') return ref === 'player' ? ref : this.checked(ref, r, site, warns, PLAYER_KNOWN);
    const id = this.refs.get(r.role) ?? (this.known.has(r.role) ? r.role : null);
    if (!id) throw new Drop(`${site.op} ${site.field}: unknown id "${r.role}"`);
    const mapped = id === r.role ? ref : withRole(ref, id);
    return this.checked(mapped, { ...r, role: id }, site, warns);
  }

  /** A mapped reference checked as the engine will bind it (bind.ts `checkRef`, rel.ts `resolveRef`), repaired, or
   *  the step dropped. */
  private checked(ref: string, r: AnchorRef, site: RefSite, warns: string[], known?: Known): string {
    if (r.name === undefined && r.type === undefined && r.kind === undefined) return ref;
    // test and set fields, fallbacks and guarded branches are resolved when their step starts
    if (site.cls === 'test' || site.cls === 'set' || site.fallback || guarded(r, site.guards)) return ref;
    const e = known ?? this.known.get(r.role)!;
    const what = `${site.op} ${ref}`;
    const got = this.anchorsOf(r.role, e);
    // a building we could not build again: the client checks it
    if (got === 'unknown') return ref;
    if (!got) throw new Drop(`${what}: ${e.word} (${r.role}) has no anchors`);
    const s = got.structure;
    if (s && r.name !== undefined && site.cls === 'part') {
      if (structureNamed(s, r.name, site.op).length) return ref;
      // a building's joints are its parts to operate, its pieces those to take off
      if (site.op === 'operate' && !got.set.list.some((a) => a.name === r.name)) return this.repair(ref, r, site, got, e, warns, `no joint "${r.name}"`);
      if ((site.op === 'detach' || site.op === 'reattach') && !got.set.list.some((a) => a.name === r.name)) {
        throw new Drop(`${what}: ${e.word} (${r.role}) has no piece "${r.name}"; its pieces: ${pieceNames(s).slice(0, LIST_MAX).join(', ') || 'none'}`);
      }
    }
    if (site.cls === 'point' || site.cls === 'part') {
      const res = resolveIn(got.fig, got.set, ref, site.cls, { cls: 'thing', strict: false });
      if (res.ok) return ref;
      if (res.code === 'ANCHOR_MISSING') return this.repair(ref, r, site, got, e, warns, res.msg);
      throw new Drop(`${what}: ${e.word} (${r.role}): ${res.msg}`);
    }
    // place, entity and occupant fields take anchors (a part holds nothing and is no place)
    const res = resolveIn(got.fig, got.set, ref, 'set', { cls: 'thing', strict: false });
    let anchors = res.ok ? res.anchors : [];
    if (r.type === 'top' && site.cls === 'place') anchors = anchors.filter((a) => a.name === 'top');
    if (anchors.length) return ref;
    const desc = r.name !== undefined ? (got.fig?.parts.some((p) => p.name === r.name) ? `"${r.name}" is a part, not a place` : `no anchor "${r.name}"`) : `no ${ref.slice(r.role.length)}`;
    return this.repair(ref, r, site, got, e, warns, desc);
  }

  /** Replace a reference that names nothing when exactly one anchor the field can take fits; a part is never
   *  guessed (§6.4). Else the step is dropped, listing the real anchors. */
  private repair(ref: string, r: AnchorRef, site: RefSite, got: Anchors, e: Known, warns: string[], why: string): string {
    const cands = r.kind === undefined ? this.candidates(site, got) : [];
    if (cands.length === 1) {
      const fixed = `${r.role}.${cands[0]}`;
      warns.push(`${site.op} ${ref}: ${e.word} has ${why.replace(/^no /, 'no ')}; using ${fixed}`);
      return fixed;
    }
    throw new Drop(`${site.op} ${ref}: ${e.word} (${r.role}): ${why}; its anchors: ${anchorList(got)}`);
  }

  /** The anchors a field can take, by name: for operate, those on movers (a building's joints); for a place or an
   *  occupant, the places other than the derived top and base every thing has; for a point, any but those two.
   *  None for other part fields: a part is never guessed. */
  private candidates(site: RefSite, got: Anchors): string[] {
    const list = got.set.list;
    if (site.cls === 'part') {
      if (site.op !== 'operate') return [];
      if (got.structure) return [...new Set(movers(got.structure).map((m) => m.name))];
      return list.filter((a) => MOVER_TYPES.has(a.type)).map((a) => a.name);
    }
    const plain = list.filter((a) => a.name !== 'top' && a.name !== 'base');
    if (site.cls === 'point') return plain.map((a) => a.name);
    return plain.filter((a) => PLACE_TYPES.has(a.type)).map((a) => a.name);
  }

  /** A thing's anchors: a code-drawn figure's, a building's (built again from its params), null for pictures, or
   *  'unknown' when a building cannot be built again here. */
  private anchorsOf(id: string, e: Known): Anchors | null | 'unknown' {
    let s = e.structure;
    if (!s && e.gen) {
      if (!this.rebuilt.has(id)) {
        let made: Structure | null = null;
        try {
          made = this.structures?.forBuild(e.word, e.gen.gen, e.gen.params, undefined)?.structure ?? null;
        } catch {
          made = null;
        }
        this.rebuilt.set(id, made);
      }
      s = this.rebuilt.get(id) ?? undefined;
      if (!s) return 'unknown';
    }
    if (s) return { fig: null, set: structureAnchors(s), structure: s };
    // a generated model this world does not see is its placeholder card here
    if (this.models?.hidden(e.word)) return null;
    const fig = figureFor(e.word);
    return fig ? { fig, set: anchorsOf(fig) } : null;
  }

  /* ----- what steps make ----- */

  /** An id for a spawned or built thing: its ref's stem (or its word's) with the first free number. */
  private allocate(ref: string, word: string): string {
    const stem = (ref || word).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_\d+$/, '') || 'thing';
    let n = 1;
    let id = fit(stem, `_${n}`);
    while (this.known.has(id)) id = fit(stem, `_${++n}`);
    this.refs.set(ref, id);
    return id;
  }

  /** An id the engine's way (Engine.uniqueId): the base if free, else its stem with the first free number from 2. */
  private uniqueId(base: string): string {
    if (!this.known.has(fit(base))) return fit(base);
    const stem = base.replace(/_\d+$/, '');
    for (let n = 2; ; n++) if (!this.known.has(fit(stem, `_${n}`))) return fit(stem, `_${n}`);
  }

  /** A detach: the piece becomes a thing of its own, `<owner>_<part>` like the engine names it, so later steps can
   *  name it by that id or by the step's ref. */
  private detach(s: Extract<Step2, { op: 'detach' }>): Step2 {
    const owner = parseAnchorRef(s.id);
    const e = owner && owner.name === undefined && owner.type === undefined && owner.kind === undefined ? this.known.get(owner.role) : undefined;
    if (!owner || !e) {
      // a bound name or an anchor's occupants: one piece per thing, named when it runs
      if (!s.ref) return s;
      const id = this.allocate(s.ref, s.ref);
      this.known.set(id, { word: s.ref, kind: 'object' });
      return { ...s, ref: id };
    }
    const part = this.pieceOf(owner.role, e, s.part) ?? (parseAnchorRef(s.part)?.name ?? 'piece');
    const id = this.uniqueId(`${owner.role}_${part}`);
    if (s.ref) this.refs.set(s.ref, id);
    // a drawn figure's piece is a figure of its own, `<owner's drawing>#<part>` as the engine makes it, so later
    // calls on it (pick it up, whirl it) bind as they will when it runs
    const got = this.anchorsOf(owner.role, e);
    const word = got && got !== 'unknown' && !got.structure && got.fig ? `${got.fig.key}#${part}` : part.replace(/_/g, ' ');
    this.known.set(id, { word, kind: 'object' });
    return { ...s, ref: id };
  }

  /** The part a detach's part field takes off (as the engine finds it), if it can be told here. */
  private pieceOf(id: string, e: Known, ref: string): string | undefined {
    const got = this.anchorsOf(id, e);
    if (!got || got === 'unknown') return undefined;
    const r = parseAnchorRef(ref);
    if (got.structure) return r?.name !== undefined ? structureNamed(got.structure, r.name, 'detach')[0] : undefined;
    const res = resolveIn(got.fig, got.set, ref, 'part', { cls: 'thing', strict: false });
    return res.ok ? (res.parts?.[0] ?? res.part) : undefined;
  }

  /** A set: a new word is resolved against the drawings, new params build the building again. */
  private set(s: Extract<Step2, { op: 'set' }>, words: Record<string, WordResolution>, structures: NonNullable<StepResolutions['structures']>, warns: string[]): Step2 {
    const target = parseAnchorRef(s.id);
    const id = target && target.name === undefined && target.type === undefined && target.kind === undefined && this.known.has(target.role) ? target.role : undefined;
    const e = id ? this.known.get(id) : undefined;
    if (s.word) {
      const res = this.generated.get(s.word) ?? this.vocab.resolve(s.word, s.alt, e?.kind);
      words[s.word] = res;
      if (id && e) this.known.set(id, { ...e, word: res.word, kind: res.kind });
    }
    if (!s.params) return s;
    const { params, ...rest } = s;
    const gen = e?.structure ? { gen: e.structure.gen, params: e.structure.params as Record<string, unknown> } : e?.gen;
    if (!id || !e || !gen || !this.structures) {
      warns.push(`set ${s.id}: not a building, so its params were left out`);
      return rest;
    }
    const built = this.structures.forBuild(e.word, gen.gen, { ...gen.params, ...params }, undefined);
    if (!built) {
      warns.push(`set ${s.id}: could not build it again with those params, so they were left out`);
      return rest;
    }
    structures[id] = built;
    this.known.set(id, { ...e, structure: built.structure });
    return s;
  }
}

/** A thing's anchors as an error lists them, like the world line: `slot(slot), sliderL(slider, lever), base, top`
 *  (a mover's anchor with its part), then a building's joints. */
function anchorList(got: Anchors): string {
  const one = (a: FigAnchor) => {
    const part = MOVER_TYPES.has(a.type) && a.on ? a.on : '';
    if (a.name === a.type && !part) return a.name;
    return `${a.name}(${a.type}${part ? `, ${part}` : ''})`;
  };
  const list = got.set.list.slice(0, LIST_MAX).map(one);
  if (got.set.list.length > LIST_MAX) list.push('…');
  const joints = got.structure ? [...new Set(movers(got.structure).map((m) => m.name))] : [];
  return (list.join(', ') || 'none') + (joints.length ? `; its joints: ${joints.slice(0, LIST_MAX).join(', ')}` : '');
}
