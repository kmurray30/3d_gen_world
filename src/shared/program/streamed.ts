/**
 * Streamed commands (design §3.10, §6.4): the v2 steps the command LLM streams, checked one at a time as they
 * arrive. A streamed step declares no roles: every world entity id it names is a role bound to that entity,
 * `player` is the player, and the refs of things the command spawns, builds or takes off are names bound when
 * those steps run. The server's validator maps and checks every reference a step holds (validate.ts) and the
 * client's `Engine.append` binds each arriving step as a one-step program whose roles are the ids it names, so
 * typed commands run through the same v2 path as programs.
 *
 * `walkStep` visits every reference field, the `Id`, `Ref`, `Role` and `RoleValue` fields of §3.5 and §3.4, through
 * `par`, `if`, `each`, `use` and conditions, with its field class (§3.2), the names bound around it (`pick`, `each …
 * as`, `use … as`) and the `if` guards above it (§3.7 step 3), and lets the visitor replace each one.
 */
import type { WordResolution } from '../schema';
import type { Structure } from '../structure/types';
import type { FieldClass } from '../figure/anchors';
import { guardsOf, type Guard } from './bind';
import type { Cond, Len, Op2, Place2, Rel, Step2, StepOf } from './schema';

/** A reference field's class: the anchor field classes of §3.2, plus `entity` (a role, a bound name, or the first
 *  occupant of an anchor reference), `occupant` (an op's `id`: every occupant) and `value` (a `call.roles` value,
 *  `entity` or `entity.hint`). */
export type RefClass = FieldClass | 'entity' | 'occupant' | 'value';

/** Where a reference sits. */
export interface RefSite {
  cls: RefClass;
  /** The op whose field it is (a condition's field is its `if`'s or `wait`'s). */
  op: Op2;
  /** The field: id, face, of, to, where, part, at, anchor, alt, bring, in, from, for, y, fits, into, free, has... */
  field: string;
  /** It has fallbacks (a place's anchor with `alt`, `reach.to` with `alt`): resolved when its step starts. */
  fallback?: boolean;
  /** Names bound around it by `pick`, `each … as` and `use … as`. */
  names: ReadonlySet<string>;
  /** The `if` guards around it (§3.7 step 3). */
  guards: readonly Guard[];
}

/** What the visitor sees and does. Each hook may throw to give up on the step. */
export interface StepVisitor {
  /** A reference: returns what replaces it (the same string to keep it). */
  ref(ref: string, site: RefSite): string;
  /** A step once its own references are mapped (before the steps it holds): returns the step that replaces it.
   *  `orig` is the step as it came in. A spawn, build or detach gets its allocated ref here. */
  done?(step: Step2, orig: Step2): Step2;
}

/** The role part of a reference (`toaster_1` of `toaster_1@slot`). */
export function roleOf(ref: string): string {
  return /^[A-Za-z0-9_]*/.exec(ref)![0];
}

/** A reference with its role part replaced. */
export function withRole(ref: string, role: string): string {
  return role + ref.slice(roleOf(ref).length);
}

interface Ctx {
  names: ReadonlySet<string>;
  guards: readonly Guard[];
}

/** The longest an entity id may be: the role grammar's (§3.2). Allocators cut the stem to fit (§3.10). */
export const MAX_ID = 64;

/** Visit every reference of a step and the steps it holds, in document order; returns the mapped copy. `names` are
 *  bound around it already (the picks of the `par` siblings before it). */
export function walkStep(step: Step2, v: StepVisitor, names: Iterable<string> = []): Step2 {
  return walkList([step], v, { names: new Set(names), guards: [] })[0];
}

function walkList(list: readonly Step2[], v: StepVisitor, ctx: Ctx): Step2[] {
  const names = new Set(ctx.names);
  return list.map((s) => {
    const out = walkNode(s, v, { names, guards: ctx.guards });
    // a pick's name is there for the steps after it in its list (a pick inside a par runs in the same script)
    for (const n of picked(s)) names.add(n);
    return out;
  });
}

/** The names a step binds for the steps after it in its list: a pick's, and those of the picks in a par. */
export function picked(s: Step2): string[] {
  if (s.op === 'pick') return [s.as];
  if (s.op === 'par') return s.do.flatMap(picked);
  return [];
}

function walkNode(orig: Step2, v: StepVisitor, ctx: Ctx): Step2 {
  const s = structuredClone(orig) as Step2 & Record<string, unknown>;
  const at = (cls: RefClass, field: string, fallback = false): RefSite => ({ cls, op: s.op, field, names: ctx.names, guards: ctx.guards, ...(fallback ? { fallback } : {}) });
  const one = (ref: string | undefined, cls: RefClass, field: string, fallback = false): string | undefined => (ref === undefined ? undefined : v.ref(ref, at(cls, field, fallback)));
  const rel = (r: Rel | undefined): void => {
    if (r?.of !== undefined) r.of = v.ref(r.of, at('point', 'of'));
  };
  const len = (l: Len | undefined): void => {
    if (l === undefined || l === 0) return;
    if ('y' in l) l.y = v.ref(l.y, at('point', 'y'));
    else rel(l);
  };
  const place = (p: Place2 | undefined): void => {
    if (!p) return;
    if ('rel' in p) {
      if (p.of !== undefined) p.of = v.ref(p.of, at('entity', 'of'));
      if (p.dist !== undefined && typeof p.dist !== 'string') len(p.dist);
      return;
    }
    const fb = !!p.alt?.length;
    p.anchor = v.ref(p.anchor, at('point', 'anchor', fb));
    if (p.alt) p.alt = p.alt.map((a) => v.ref(a, at('point', 'alt', true)));
    len(p.dist);
  };
  const cond = (c: Cond): void => {
    const role = (r: string, field: string) => v.ref(r, at('entity', field));
    if ('not' in c) cond(c.not);
    else if ('all' in c) c.all.forEach(cond);
    else if ('any' in c) c.any.forEach(cond);
    else if ('fits' in c) {
      c.fits = role(c.fits, 'fits');
      c.into = v.ref(c.into, at('test', 'into'));
    } else if ('free' in c) c.free = v.ref(c.free, at('test', 'free'));
    else if ('has' in c) c.has = role(c.has, 'has');
    else if ('mat' in c) c.mat = role(c.mat, 'mat');
    else if ('held' in c) {
      c.held = role(c.held, 'held');
      c.by = role(c.by, 'by');
    } else if ('liftable' in c) {
      c.liftable = role(c.liftable, 'liftable');
      c.by = role(c.by, 'by');
    } else if ('state' in c) c.state = role(c.state, 'state');
    else if ('meter' in c) c.meter = role(c.meter, 'meter');
    else if ('cmp' in c) c.cmp.forEach((x) => typeof x === 'object' && len(x as Len));
    else if ('near' in c) {
      c.near = [role(c.near[0], 'near'), role(c.near[1], 'near')];
      rel(c.within);
    } else if ('handfree' in c) {
      c.handfree = role(c.handfree, 'handfree');
      if (c.for !== undefined) c.for = role(c.for, 'for');
    } else if ('standing' in c) c.standing = role(c.standing, 'standing');
    else if ('mounted' in c) c.mounted = role(c.mounted, 'mounted');
    else if ('open' in c) c.open = role(c.open, 'open');
    else if ('loose' in c) c.loose = role(c.loose, 'loose');
    else if ('idle' in c) c.idle = role(c.idle, 'idle');
  };
  const id = (field = 'id') => {
    if (typeof s[field] === 'string') s[field] = v.ref(s[field] as string, at(field === 'id' ? 'occupant' : 'entity', field));
  };
  switch (s.op) {
    case 'spawn':
      place(s.at);
      s.face = one(s.face, 'entity', 'face');
      break;
    case 'build':
      place(s.at);
      break;
    case 'move':
      id();
      place(s.to);
      s.by?.forEach(len);
      s.face = one(s.face, 'entity', 'face');
      break;
    case 'set':
      id();
      s.face = one(s.face, 'entity', 'face');
      break;
    case 'anim':
    case 'drop':
      id();
      break;
    case 'remove':
      // `remove all` names no one
      if (s.id !== 'all') id();
      break;
    case 'attach':
      id();
      s.to = v.ref(s.to, at('entity', 'to'));
      s.where = one(s.where, 'place', 'where');
      break;
    case 'detach':
      id();
      s.part = v.ref(s.part, at('part', 'part'));
      break;
    case 'reattach':
      id();
      s.part = one(s.part, 'part', 'part');
      break;
    case 'operate':
      id();
      s.part = Array.isArray(s.part) ? s.part.map((p) => v.ref(p, at('part', 'part'))) : v.ref(s.part, at('part', 'part'));
      break;
    case 'pose':
      id();
      s.part = v.ref(s.part, at('part', 'part'));
      if (s.move && !Array.isArray(s.move)) {
        s.move.to = v.ref(s.move.to, at('point', 'move.to'));
        s.move.off?.forEach(len);
      } else s.move?.forEach(len);
      break;
    case 'say':
      id();
      break;
    case 'effect':
      id();
      place(s.at);
      break;
    case 'wait':
      if (s.until) cond(s.until);
      break;
    case 'if':
      cond(s.cond);
      break;
    case 'each':
      s.in = v.ref(s.in, at('set', 'in'));
      break;
    case 'pick':
      s.from = v.ref(s.from, at('set', 'from'));
      s.to = one(s.to, 'point', 'to');
      break;
    case 'reach': {
      id();
      const fb = !!s.alt?.length;
      s.to = one(s.to, 'point', 'to', fb);
      if (s.alt) s.alt = s.alt.map((a) => v.ref(a, at('point', 'alt', true)));
      s.bring = one(s.bring, 'point', 'bring');
      s.off?.forEach(len);
      break;
    }
    case 'roll':
      id();
      len(s.by);
      place(s.to);
      break;
    case 'emit':
      id();
      s.at = one(s.at, 'point', 'at');
      break;
    case 'use':
      id();
      s.at = v.ref(s.at, at('place', 'at'));
      s.for = one(s.for, 'entity', 'for');
      break;
    case 'call':
      for (const k of Object.keys(s.roles)) s.roles[k] = v.ref(s.roles[k], at('value', k));
      break;
    case 'goal':
      id();
      if (s.when) cond(s.when);
      if (s.until) cond(s.until);
      s.after = one(s.after, 'entity', 'after');
      break;
    case 'par':
    case 'sky':
      break;
  }
  for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
  const out = (v.done ? v.done(s, orig) : s) as Step2 & Record<string, unknown>;
  // then the steps it holds, with the names and guards their lists add
  switch (out.op) {
    case 'par':
      out.do = walkList(out.do, v, ctx);
      break;
    case 'if':
      out.then = walkList(out.then, v, { names: ctx.names, guards: [...ctx.guards, ...guardsOf(out.cond, true)] });
      if (out.else) out.else = walkList(out.else, v, { names: ctx.names, guards: [...ctx.guards, ...guardsOf(out.cond, false)] });
      break;
    case 'each':
      out.do = walkList(out.do, v, { names: new Set([...ctx.names, out.as]), guards: ctx.guards });
      break;
    case 'use':
      out.do = walkList(out.do, v, { names: out.as ? new Set([...ctx.names, out.as]) : ctx.names, guards: ctx.guards });
      if (out.else) out.else = walkList(out.else, v, ctx);
      break;
    case 'goal':
      if (out.do) out.do = walkList(out.do, v, { names: ctx.names, guards: [] });
      break;
  }
  return out;
}

/** Every reference a step tree holds, with its site (for tests, and for whatever only reads). */
export function stepSites(step: Step2): Array<{ ref: string; site: RefSite }> {
  const out: Array<{ ref: string; site: RefSite }> = [];
  walkStep(step, {
    ref: (ref, site) => {
      out.push({ ref, site });
      return ref;
    },
  });
  return out;
}

/** The refs a step tree gives the things it spawns, builds or takes off (in a streamed step, their allocated ids). */
export function madeRefs(step: Step2, out = new Set<string>()): Set<string> {
  const visit = (s: Step2) => {
    if ((s.op === 'spawn' || s.op === 'build' || s.op === 'detach') && s.ref) out.add(s.ref);
    if (s.op === 'par' || s.op === 'each') s.do.forEach(visit);
    if (s.op === 'use') [...s.do, ...(s.else ?? [])].forEach(visit);
    if (s.op === 'if') [...s.then, ...(s.else ?? [])].forEach(visit);
  };
  visit(step);
  return out;
}

/**
 * The roles a streamed step binds when it arrives (§3.10): the role part of each reference it holds that is not
 * `player`, nor a name bound inside the step, nor one of `made` (refs of things this command spawns, builds or takes
 * off: names bound when those steps run, since they may not exist yet).
 */
export function streamedRoles(step: Step2, made: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  const own = madeRefs(step);
  for (const { ref, site } of stepSites(step)) {
    const role = roleOf(ref);
    if (role === 'player' || site.names.has(role) || made.has(role) || own.has(role)) continue;
    // `remove all` was never visited; a call's role value names its entity first
    out.add(role);
  }
  return [...out].sort();
}

/** The ops whose `id` acts on a thing: naming the player there gives them a body to do it (engine/body.ts; a say by
 *  the player is narration). */
export const ACTS_ON_THING: ReadonlySet<Op2> = new Set<Op2>(['move', 'set', 'anim', 'attach', 'drop', 'detach', 'reattach', 'operate', 'pose', 'remove', 'effect', 'reach', 'roll', 'emit', 'use']);

/**
 * What the server resolved for a streamed step that the client cannot (§3.10): the vocabulary's drawing for each
 * word it spawns or turns something into, by the word as written, and the structure each build (or a building's
 * `set` with params) makes, by the id it builds or rebuilds. Tasks look them up when their step starts.
 */
export interface StepResolutions {
  words?: Record<string, WordResolution>;
  structures?: Record<string, { structure: Structure; label: string }>;
}

/** Every step a step tree holds, itself first. */
export function eachStep(step: Step2, fn: (s: Step2) => void): void {
  fn(step);
  const kids: Step2[] =
    step.op === 'par' || step.op === 'each'
      ? step.do
      : step.op === 'if'
        ? [...step.then, ...(step.else ?? [])]
        : step.op === 'use'
          ? [...step.do, ...(step.else ?? [])]
          : step.op === 'goal'
            ? (step.do ?? [])
            : [];
  for (const k of kids) eachStep(k, fn);
}

/** Whether a step tree holds a step of this op. */
export function holdsOp(step: Step2, op: Op2): boolean {
  let hit = false;
  eachStep(step, (s) => (hit ||= s.op === op));
  return hit;
}

export type { StepOf };
