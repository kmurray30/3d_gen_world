/**
 * Binding (design §3.7): a v2 program made runnable for the things that play its roles. `bindProgram` checks every
 * role against its needs, the class rule (no part names in a shared program) and every reference by the class of
 * the field it is in (§3.2), and returns the steps with their names kept: references are looked up again when
 * each step starts (rel.ts), since occupancy, attachments and scales change while a script runs. Measures stay
 * relative until their task starts.
 *
 * A failure is loud: a coded warning, thrown as an AnchorError under ANCHORS_STRICT for the codes that should never
 * happen (BIND_FAILED, NAME_IN_SHARED, ANCHOR_AMBIGUOUS, ANCHOR_MISSING, STEP_SKIPPED). Exempt from the bind-time
 * checks, and resolved when their step starts: test and set fields, references with fallbacks (a place's anchor
 * with `alt`, `reach.to` with `alt`), references in an `if` branch guarded by a `has`, `fits` or `free` test on the
 * same role and type or kind, and names bound while the program runs (refs of spawned or detached things, `pick`,
 * `use … as`, `each … as`).
 */
import type { Entity } from '../types';
import type { Engine } from '../engine';
import type { Bound } from '../engine/scheduler';
import type { WarnCode } from '../engine/codes';
import { AnchorError, anchorsStrict, isStrictCode, parseAnchorRef, partsOfKind, resolveIn, type AnchorRef, type FieldClass } from '../figure/anchors';
import { figureOfEntity } from '../engine/transform';
import { z } from 'zod';
import { NeedSchema, ProgramSchema, STREAMED_ONLY, Step2Schema, programHash, type Cond, type Len, type Need, type Op2, type Place2, type Program, type Rel, type Step2 } from './schema';
import { anchorSetOf, structureNamed } from './rel';

/** The most bound steps one command may run (§3.9). */
export const MAX_BOUND_STEPS = 200;
/** The deepest a `call` may nest (§3.9). */
export const MAX_CALL_DEPTH = 4;

export interface BindOpts {
  /** Throw strict codes (default: ANCHORS_STRICT=1). */
  strict?: boolean;
  /** Names bound outside the program that its steps may use (refs a thing's earlier clicks kept, §3.7). */
  names?: Iterable<string>;
  /** Role hints a `call` passed (`fridge_1.slider` gives `target` the hint `slider`, §3.3). */
  hints?: Record<string, string>;
  /** What to call it in messages. */
  label?: string;
  /** A streamed step bound as a one-step program (§3.10): its roles are entity ids (the id grammar, up to 64
   *  characters), it needs no `self`, and it may build, change the sky, set a building's params or remove all. */
  streamed?: boolean;
}

/** A streamed step's one-step program: a `thing` program whose roles are the entity ids its step names. */
const StreamedProgramSchema = z
  .object({
    v: z.literal(2),
    class: z.literal('thing'),
    verb: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    roles: z.record(z.string().regex(/^[A-Za-z0-9_]{1,64}$/), NeedSchema),
    steps: z.array(Step2Schema).min(1).max(40),
  })
  .strict();

export interface BoundProgram {
  prog: Program;
  hash: string;
  /** Each role's entities (a `many` role's members), with a call's hint. */
  vars: Map<string, Bound>;
  setup: Step2[];
  steps: Step2[];
}

/** The rig a thing moves as: its figure's, else by kind (a picture of a person is a biped), else a prop. */
export function rigOf(e: Entity): string {
  const fig = e.structure ? null : figureOfEntity(e);
  if (fig) return fig.rig;
  return e.kind === 'human' || e.kind === 'humanoid' ? 'biped' : e.kind === 'animal' ? 'quad' : 'prop';
}

/** What a thing lacks of a role's needs (§3.3), or an empty list when it has them all. Flags and materials come
 *  from the engine's props hook: with none, a flag need is not met. */
export function needsMissing(engine: Engine, e: Entity | null, need: Need): string[] {
  const miss: string[] = [];
  if (!e) return need.anchors?.length || need.flags?.length || need.rig?.length || need.kinds?.length ? ['a thing (the player has no anchors or props)'] : [];
  const list = anchorSetOf(e)?.set.list ?? [];
  for (const sel of need.anchors ?? []) {
    const [type, side] = sel.split(':');
    if (!list.some((a) => a.type === type && (!side || a.side === side))) miss.push(`anchor ${sel}`);
  }
  const props = engine.props(e);
  for (const f of need.flags ?? []) if (!props?.flags?.includes(f)) miss.push(props ? `flag ${f}` : `flag ${f} (no props)`);
  // a thing melted into a slot is stuck there: nobody lifts it out
  if (need.flags?.includes('holdable') && e.state.stuck === true) miss.push('not stuck');
  for (const f of need.not ?? []) if (props?.flags?.includes(f)) miss.push(`not ${f}`);
  if (need.rig?.length && !need.rig.includes(rigOf(e) as never)) miss.push(`rig ${need.rig.join('|')} (is ${rigOf(e)})`);
  const fig = e.structure ? null : figureOfEntity(e);
  for (const k of need.kinds ?? []) if (!fig || !partsOfKind(fig, k).length) miss.push(`kind ${k}`);
  return miss;
}

/* ----- the reference table (§3.2) ----- */

/** A reference field's class: the anchor field classes, plus entity (a role, a bound name, or the first occupant
 *  of an anchor reference) and occupant (an op's `id`: every occupant). */
type RefClass = FieldClass | 'entity' | 'occupant';
interface RefUse {
  ref: string;
  cls: RefClass;
  /** Has fallbacks: resolved when its step starts. */
  fallback?: boolean;
  /** A part field's op: a structure's joints are named for `operate`, its pieces for `detach` and `reattach` (§1.9). */
  op?: Op2;
}

function lenRefs(len: Len | undefined, out: RefUse[]): void {
  if (len === undefined || len === 0) return;
  if ('y' in len) out.push({ ref: len.y, cls: 'point' });
  else relRefs(len, out);
}
function relRefs(rel: Rel | undefined, out: RefUse[]): void {
  if (rel?.of) out.push({ ref: rel.of, cls: 'point' });
}
function placeRefs(p: Place2 | undefined, out: RefUse[]): void {
  if (!p) return;
  if ('rel' in p) {
    if (p.of) out.push({ ref: p.of, cls: 'entity' });
    if (p.dist !== undefined && typeof p.dist !== 'string') lenRefs(p.dist, out);
    return;
  }
  const fb = !!p.alt?.length;
  out.push({ ref: p.anchor, cls: 'point', fallback: fb });
  for (const a of p.alt ?? []) out.push({ ref: a, cls: 'point', fallback: true });
  lenRefs(p.dist, out);
}
/** The references a condition reads (all test or entity fields, but measures are point fields). */
export function condRefs(c: Cond, out: RefUse[] = []): RefUse[] {
  if ('not' in c) condRefs(c.not, out);
  else if ('all' in c) c.all.forEach((x) => condRefs(x, out));
  else if ('any' in c) c.any.forEach((x) => condRefs(x, out));
  else if ('fits' in c) out.push({ ref: c.fits, cls: 'entity' }, { ref: c.into, cls: 'test' });
  else if ('free' in c) out.push({ ref: c.free, cls: 'test' });
  else if ('has' in c) out.push({ ref: c.has, cls: 'entity' });
  else if ('mat' in c) out.push({ ref: c.mat, cls: 'entity' });
  else if ('held' in c) out.push({ ref: c.held, cls: 'entity' }, { ref: c.by, cls: 'entity' });
  else if ('liftable' in c) out.push({ ref: c.liftable, cls: 'entity' }, { ref: c.by, cls: 'entity' });
  else if ('state' in c) out.push({ ref: c.state, cls: 'entity' });
  else if ('meter' in c) out.push({ ref: c.meter, cls: 'entity' });
  else if ('cmp' in c) c.cmp.forEach((x) => typeof x === 'object' && lenRefs(x as Len, out));
  else if ('near' in c) {
    out.push({ ref: c.near[0], cls: 'entity' }, { ref: c.near[1], cls: 'entity' });
    relRefs(c.within, out);
  } else if ('handfree' in c) {
    out.push({ ref: c.handfree, cls: 'entity' });
    if (c.for !== undefined) out.push({ ref: c.for, cls: 'entity' });
  } else if ('standing' in c) out.push({ ref: c.standing, cls: 'entity' });
  else if ('mounted' in c) out.push({ ref: c.mounted, cls: 'entity' });
  else if ('open' in c) out.push({ ref: c.open, cls: 'entity' });
  else if ('loose' in c) out.push({ ref: c.loose, cls: 'entity' });
  else if ('idle' in c) out.push({ ref: c.idle, cls: 'entity' });
  return out;
}

/** A step's own references (not those of the steps it holds), with their field classes. */
export function stepRefs(s: Step2): RefUse[] {
  const out: RefUse[] = [];
  const id = (ref: string | undefined) => ref !== undefined && out.push({ ref, cls: 'occupant' });
  const ent = (ref: string | undefined) => ref !== undefined && out.push({ ref, cls: 'entity' });
  switch (s.op) {
    case 'spawn':
      placeRefs(s.at, out);
      ent(s.face);
      break;
    case 'move':
      id(s.id);
      placeRefs(s.to, out);
      s.by?.forEach((l) => lenRefs(l, out));
      ent(s.face);
      break;
    case 'set':
      id(s.id);
      ent(s.face);
      break;
    case 'anim':
    case 'drop':
      id(s.id);
      break;
    case 'remove':
      // `remove all` (streamed commands only) names no one
      if (s.id !== 'all') id(s.id);
      break;
    case 'attach':
      id(s.id);
      ent(s.to);
      if (s.where) out.push({ ref: s.where, cls: 'place' });
      break;
    case 'detach':
      id(s.id);
      out.push({ ref: s.part, cls: 'part', op: s.op });
      break;
    case 'reattach':
      id(s.id);
      if (s.part) out.push({ ref: s.part, cls: 'part', op: s.op });
      break;
    case 'operate':
      id(s.id);
      for (const p of Array.isArray(s.part) ? s.part : [s.part]) out.push({ ref: p, cls: 'part', op: s.op });
      break;
    case 'pose':
      id(s.id);
      out.push({ ref: s.part, cls: 'part' });
      if (s.move && !Array.isArray(s.move)) {
        out.push({ ref: s.move.to, cls: 'point' });
        s.move.off?.forEach((l) => lenRefs(l, out));
      } else s.move?.forEach((l) => lenRefs(l, out));
      break;
    case 'say':
      id(s.id);
      break;
    case 'effect':
      id(s.id);
      placeRefs(s.at, out);
      break;
    case 'wait':
      if (s.until) condRefs(s.until, out);
      break;
    case 'if':
      condRefs(s.cond, out);
      break;
    case 'each':
      out.push({ ref: s.in, cls: 'set' });
      break;
    case 'pick':
      out.push({ ref: s.from, cls: 'set' });
      if (s.to) out.push({ ref: s.to, cls: 'point' });
      break;
    case 'reach': {
      id(s.id);
      const fb = !!s.alt?.length;
      if (s.to) out.push({ ref: s.to, cls: 'point', fallback: fb });
      for (const a of s.alt ?? []) out.push({ ref: a, cls: 'point', fallback: true });
      if (s.bring) out.push({ ref: s.bring, cls: 'point' });
      s.off?.forEach((l) => lenRefs(l, out));
      break;
    }
    case 'roll':
      id(s.id);
      lenRefs(s.by, out);
      placeRefs(s.to, out);
      break;
    case 'emit':
      id(s.id);
      if (s.at) out.push({ ref: s.at, cls: 'point' });
      break;
    case 'use':
      id(s.id);
      out.push({ ref: s.at, cls: 'place' });
      ent(s.for);
      break;
    case 'call':
      // role values have their own grammar (entity or entity.hint) and bind when the call starts
      for (const v of Object.values(s.roles)) out.push({ ref: v.split('.')[0], cls: 'entity' });
      break;
    case 'build':
      placeRefs(s.at, out);
      break;
    case 'goal':
      id(s.id);
      if (s.when) condRefs(s.when, out);
      if (s.until) condRefs(s.until, out);
      ent(s.after);
      break;
  }
  return out;
}

/** The steps a step holds, each list with the guards its branch adds (§3.7 step 3). */
function childLists(s: Step2): Array<{ key: 'do' | 'then' | 'else'; steps: Step2[]; guards: Guard[] }> {
  switch (s.op) {
    case 'par':
    case 'each':
      return [{ key: 'do', steps: s.do, guards: [] }];
    case 'use':
      return [
        { key: 'do', steps: s.do, guards: [] },
        ...(s.else ? [{ key: 'else' as const, steps: s.else, guards: [] }] : []),
      ];
    case 'if':
      return [
        { key: 'then', steps: s.then, guards: guardsOf(s.cond, true) },
        ...(s.else ? [{ key: 'else' as const, steps: s.else, guards: guardsOf(s.cond, false) }] : []),
      ];
    case 'goal':
      return s.do ? [{ key: 'do', steps: s.do, guards: [] }] : [];
    default:
      return [];
  }
}

/** A guard: a test that, when its branch runs, proves a role has an anchor type, kind or name. */
export interface Guard {
  role: string;
  type?: string;
  side?: string;
  kind?: string;
  name?: string;
}
function refGuard(ref: string): Guard[] {
  const r = parseAnchorRef(ref);
  if (!r) return [];
  return [{ role: r.role, ...(r.type ? { type: r.type } : {}), ...(r.side ? { side: r.side } : {}), ...(r.kind ? { kind: r.kind } : {}), ...(r.name ? { name: r.name } : {}) }];
}
/** The guards a condition gives the branch that runs when it `holds` (or, false, the else branch). */
export function guardsOf(c: Cond, holds: boolean): Guard[] {
  if ('not' in c) return guardsOf(c.not, !holds);
  if (!holds) return [];
  if ('all' in c) return c.all.flatMap((x) => guardsOf(x, true));
  if ('has' in c) {
    const out: Guard[] = [];
    if (c.anchor) {
      const [type, side] = c.anchor.split(':');
      out.push({ role: c.has, type, ...(side ? { side } : {}) });
    }
    if (c.kind) out.push({ role: c.has, kind: c.kind });
    return out;
  }
  if ('fits' in c) return refGuard(c.into);
  if ('free' in c) return refGuard(c.free);
  return [];
}
/** Whether a reference is in a branch guarded by a test on the same role and type, kind or name. */
export function guarded(r: AnchorRef, guards: readonly Guard[]): boolean {
  return guards.some(
    (g) =>
      g.role === r.role &&
      ((r.type !== undefined && g.type === r.type && (!g.side || !r.side || g.side === r.side)) ||
        (r.kind !== undefined && g.kind === r.kind) ||
        (r.name !== undefined && g.name === r.name)),
  );
}

/** Every name a program binds as it runs: refs of things it spawns or takes off, and pick/use/each names. */
export function boundNames(steps: readonly Step2[], out = new Set<string>()): Set<string> {
  for (const s of steps) {
    if ((s.op === 'spawn' || s.op === 'build') && s.ref) out.add(s.ref);
    if (s.op === 'detach' && s.ref) out.add(s.ref);
    if ((s.op === 'pick' || s.op === 'each') && s.as) out.add(s.as);
    if (s.op === 'use' && s.as) out.add(s.as);
    for (const c of childLists(s)) boundNames(c.steps, out);
  }
  return out;
}

/** How many steps a list holds, every nested one counted (§3.9). */
export function countSteps(steps: readonly Step2[]): number {
  let n = 0;
  for (const s of steps) {
    n++;
    for (const c of childLists(s)) n += countSteps(c.steps);
  }
  return n;
}

class BindError extends Error {
  constructor(
    readonly code: WarnCode,
    msg: string,
  ) {
    super(msg);
  }
}

/**
 * Bind a program to the things playing its roles (`roles`: role -> entity id, or a `many` role's ids). Returns
 * null after a coded warning when it cannot run (thrown under strict); a step that names an unknown role is
 * dropped with STEP_SKIPPED.
 */
export function bindProgram(engine: Engine, raw: unknown, roles: Record<string, string | readonly string[]>, opts: BindOpts = {}): BoundProgram | null {
  const strict = opts.strict ?? anchorsStrict();
  const loud = (code: WarnCode, msg: string): void => {
    engine.warn(code, msg);
    if (strict && isStrictCode(code)) throw new AnchorError(code, msg);
  };
  const parsed = (opts.streamed ? StreamedProgramSchema : ProgramSchema).safeParse(raw);
  const verb = (raw as { verb?: unknown })?.verb;
  const label = opts.label ?? `program ${typeof verb === 'string' ? verb : '?'}`;
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    loud('BIND_FAILED', `${label} does not parse: ${issue?.path.join('.') ?? ''} ${issue?.message ?? 'invalid'}`);
    return null;
  }
  const prog = parsed.data as Program;
  try {
    // 1. every role's things meet its needs
    const vars = new Map<string, Bound>();
    const members = new Map<string, Array<Entity | null>>();
    for (const [role, need] of Object.entries(prog.roles)) {
      const v = roles[role];
      const ids = v === undefined ? [] : typeof v === 'string' ? [v] : [...v];
      if (!ids.length) throw new BindError('BIND_FAILED', `${label}: role ${role} is not bound`);
      if (ids.length > 1 && !need.many) throw new BindError('BIND_FAILED', `${label}: role ${role} is one thing, given ${ids.length}`);
      const list: Array<Entity | null> = [];
      for (const id of ids) {
        const e = id === 'player' ? null : engine.world.get(id);
        if (e === undefined) throw new BindError('BIND_FAILED', `${label}: role ${role}: no thing "${id}"`);
        const miss = needsMissing(engine, e, need);
        if (miss.length) throw new BindError('BIND_FAILED', `${label}: ${role} (${e?.word ?? 'player'}) lacks ${miss.join(', ')}`);
        list.push(e);
      }
      members.set(role, list);
      const hint = opts.hints?.[role];
      vars.set(role, { k: 'ent', ids, ...(hint ? { hint } : {}) });
    }
    // 2-4. the class rule and every reference, by its field's class
    const deferred = boundNames([...(prog.setup ?? []), ...prog.steps]);
    for (const n of opts.names ?? []) deferred.add(n);
    const checkRef = (use: RefUse, guards: Guard[], where: string): 'ok' | 'unknown' => {
      const r = parseAnchorRef(use.ref);
      if (!r) throw new BindError('ANCHOR_MISSING', `${where}: "${use.ref}" is not a reference`);
      const list = members.get(r.role);
      if (!list) return deferred.has(r.role) || r.role === 'player' ? 'ok' : 'unknown';
      const suffix = r.name !== undefined || r.type !== undefined || r.kind !== undefined;
      if (!suffix) return 'ok';
      for (const e of list) {
        const what = `${where}: ${use.ref} on ${e?.word ?? 'the player'}`;
        const got = e ? anchorSetOf(e) : null;
        if (!got) {
          if (use.cls === 'test' || use.cls === 'set' || use.fallback || guarded(r, guards)) continue;
          throw new BindError('BIND_FAILED', `${what}: it has no anchors`);
        }
        // a part name in a shared program fails wherever it is
        if (r.name !== undefined && prog.class === 'shared' && !got.set.list.some((a) => a.name === r.name) && got.fig?.parts.some((p) => p.name === r.name)) {
          throw new BindError('NAME_IN_SHARED', `${what}: names the part "${r.name}"`);
        }
        if (use.cls === 'test' || use.cls === 'set' || use.fallback || guarded(r, guards)) continue;
        // a building's joints by name for operate, its pieces for detach and reattach (§1.9)
        if (e?.structure && r.name !== undefined && use.cls === 'part' && structureNamed(e.structure, r.name, use.op).length) continue;
        // a type or kind reference must match something (after the static check, only a broken contract fails)
        if (r.type !== undefined || r.kind !== undefined) {
          const all = resolveIn(got.fig, got.set, use.ref, 'set', { cls: prog.class, strict: false });
          const n = all.ok ? all.anchors.length + (all.parts?.length ?? 0) : 0;
          if (!n) throw new BindError('BIND_FAILED', `${what}: matches nothing`);
        }
        if (use.cls === 'point' || use.cls === 'part') {
          const res = resolveIn(got.fig, got.set, use.ref, use.cls, { cls: prog.class, strict: false });
          if (!res.ok) throw new BindError(res.code, `${what}: ${res.msg}`);
        } else if (r.name !== undefined) {
          const res = resolveIn(got.fig, got.set, use.ref, 'set', { cls: prog.class, strict: false });
          if (!res.ok) throw new BindError(res.code, `${what}: ${res.msg}`);
        }
      }
      return 'ok';
    };
    const walk = (steps: readonly Step2[], guards: Guard[], path: string): Step2[] => {
      const out: Step2[] = [];
      steps.forEach((s, i) => {
        const where = `${label} ${path}${i} (${s.op})`;
        if (!opts.streamed && (STREAMED_ONLY.has(s.op) || (s.op === 'set' && s.params) || (s.op === 'remove' && s.id === 'all'))) {
          throw new BindError('BIND_FAILED', `${where}: only streamed commands may do this`);
        }
        if (s.op === 'call' && s.verb === prog.verb) throw new BindError('BIND_FAILED', `${where}: calls itself`);
        let unknown: string | null = null;
        for (const use of stepRefs(s)) if (checkRef(use, guards, where) === 'unknown') unknown ??= use.ref;
        if (unknown !== null) {
          loud('STEP_SKIPPED', `${where}: "${unknown}" is not one of its roles or names`);
          return;
        }
        const lists = childLists(s);
        if (!lists.length) {
          out.push(s);
          return;
        }
        const copy = { ...s } as Record<string, unknown>;
        for (const l of lists) copy[l.key] = walk(l.steps, [...guards, ...l.guards], `${path}${i}.${l.key}.`);
        out.push(copy as unknown as Step2);
      });
      return out;
    };
    const setup = walk(prog.setup ?? [], [], 'setup.');
    for (const [i, c] of (prog.pre ?? []).entries()) {
      for (const use of condRefs(c)) {
        const role = parseAnchorRef(use.ref)?.role;
        if (role && !members.has(role) && role !== 'player') throw new BindError('BIND_FAILED', `${label} pre.${i}: "${use.ref}" is not one of its roles`);
      }
    }
    let steps = walk(prog.steps, [], '');
    // 6. the step budget: at most 200 bound steps run (§3.9)
    const total = countSteps(steps) + countSteps(setup);
    if (total > MAX_BOUND_STEPS) {
      engine.warn('BUDGET_STEPS', `${label} has ${total} steps; it runs the first ${MAX_BOUND_STEPS}`);
      const kept: Step2[] = [];
      let n = countSteps(setup);
      for (const s of steps) {
        const c = countSteps([s]);
        if (n + c > MAX_BOUND_STEPS) break;
        kept.push(s);
        n += c;
      }
      steps = kept;
    }
    return { prog, hash: programHash(prog), vars, setup, steps };
  } catch (err) {
    if (!(err instanceof BindError)) throw err;
    loud(err.code, err.message);
    return null;
  }
}

/**
 * The programs the engine knows by verb (the verb library: shared programs, built in or cached). When several share
 * a verb, the first whose needs bind wins, rig-restricted before general (§3.6).
 */
/** Programs as parsed, and their hashes, by the object added. */
const PARSED = new WeakMap<Program, { p: Program; h: string }>();

export class ProgramLibrary {
  private readonly verbs = new Map<string, Program[]>();
  private readonly hashes = new Map<string, Program>();
  /** Bumped on every change, so tables compiled from the library (offers, §2.6) know when to rebuild. */
  version = 0;

  constructor(programs: Iterable<Program> = []) {
    for (const p of programs) this.add(p);
  }

  /** Add a program (parsed loudly); returns its hash. Adding one the library has already is a no-op. */
  add(raw: Program): string {
    // every engine starts with the same library objects: each is parsed and hashed once (they are never changed)
    let got = PARSED.get(raw);
    if (!got) PARSED.set(raw, (got = { p: ProgramSchema.parse(raw), h: '' }));
    const p = got.p;
    const h = (got.h ||= programHash(p));
    if (this.hashes.has(h)) return h;
    const list = this.verbs.get(p.verb) ?? [];
    list.push(p);
    this.verbs.set(p.verb, list);
    this.hashes.set(h, p);
    this.version++;
    return h;
  }

  /** Whether any program does the verb. */
  has(verb: string): boolean {
    return !!this.verbs.get(verb)?.length;
  }

  /** The programs for a verb, rig-restricted before general, else in the order they were added. */
  candidates(verb: string): Program[] {
    const list = this.verbs.get(verb) ?? [];
    const rigged = (p: Program) => (p.roles.self?.rig?.length ? 0 : 1);
    return [...list].sort((a, b) => rigged(a) - rigged(b));
  }

  byHash(hash: string): Program | undefined {
    return this.hashes.get(hash);
  }

  /** The first program for the verb whose needs the roles meet (no warning for those that do not). The player meets
   *  them as the body a command would give them (Engine.playerStandIn). */
  choose(engine: Engine, verb: string, roles: Record<string, string | readonly string[]>): Program | null {
    for (const p of this.candidates(verb)) {
      const ok = Object.entries(p.roles).every(([role, need]) => {
        const v = roles[role];
        const ids = v === undefined ? [] : typeof v === 'string' ? [v] : [...v];
        return ids.length > 0 && ids.every((id) => (id === 'player' ? needsMissing(engine, engine.playerStandIn(), need) : engine.world.has(id) ? needsMissing(engine, engine.world.get(id)!, need) : ['thing']).length === 0);
      });
      if (ok) return p;
    }
    return null;
  }

  clear(): void {
    this.verbs.clear();
    this.hashes.clear();
    this.version++;
  }
}
