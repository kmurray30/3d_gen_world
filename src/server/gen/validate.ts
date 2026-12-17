/**
 * Validation of written programs (design §4.4): what every rung-4 program passes before it is cached.
 *
 *  1. **Parse** with the strict `ProgramSchema`; a cached program is `shared`.
 *  2. **Static checks** (`staticCheck`): every reference's role is declared or a name the program binds; every
 *     `@type` is one of its role's guaranteed anchors (§3.3), every `%kind` in its role's `needs.kinds`, every
 *     canonical name a body point its role is guaranteed (else `NAME_IN_SHARED`), except in the references §3.7
 *     exempts (test and set fields, fallbacks, guarded branches, bound names); no `build`, `sky`, `set.params` or
 *     `remove all`; no `m` units in part motions; no point field that can be ambiguous (`@hand`, `%arm` with no
 *     side); the step budget; `call` targets that exist, form no cycle and get roles whose guaranteed anchors, flags
 *     and rig cover some callee's needs, unless the call sits in a guarded branch.
 *  3. **Bind** on up to eight subjects: the requester, up to four things of the MVP set with the requester's key
 *     (`peers`), and the requester's three fuzz variants (re-proportioned, mirrored, renamed).
 *  4. **Simulate** each headless in the lab (src/shared/engine/lab.ts): the fixed step, seed 7, `ANCHORS_STRICT`.
 *  5. **Postconditions** (`postconditions`): the `any` row on every subject (none of its warning codes, and it
 *     ends), plus each verb family's that applies, judged from the verb's words: sit (the sitter ends on the seat),
 *     insert/put (the item ends in or on the target), open/close/operate (a mover changed), walk/run/go (the walker
 *     got closer), throw (the item left the hand), an effect word (rain, snow, fire...: that effect played), and
 *     for every program that the actor visibly did something. Geometry checks finer than these live in the
 *     contract test (scripts/lib/contract.ts) for the library's own verbs.
 *
 * The report names the failing subject, the warning codes and the real anchors of the requester's roles, which is
 * what the repair turn is given (§4.4).
 */
import { ProgramSchema, programHash, type Need, type Program, type Step2 } from '../../shared/program/schema';
import { boundNames, countSteps, guardsOf, guarded, stepRefs, type Guard, MAX_BOUND_STEPS, MAX_CALL_DEPTH } from '../../shared/program/bind';
import { parseAnchorRef, anchorsOf } from '../../shared/figure/anchors';
import { getFigure } from '../../shared/figure/items';
import { EFFECTS } from '../../shared/schema';
import { simulate, FUZZ_VARIANTS, type LabRole, type LabRun, type LabVariant } from '../../shared/engine/lab';
import type { WarnCode } from '../../shared/engine/codes';
import { itemExtents } from '../../shared/program/rel';
import type { Vec3 } from '../../shared/types';

/** §4.4's `any` row: codes that fail a program on any subject (TIMEOUT: it did not end). */
export const ANY_FAILS: ReadonlySet<WarnCode> = new Set<WarnCode>(['ANCHOR_MISSING', 'ANCHOR_AMBIGUOUS', 'NAME_IN_SHARED', 'BIND_FAILED', 'STEP_SKIPPED', 'NO_CLIP', 'CLAMPED', 'BUDGET_STEPS', 'BUDGET_REACTIONS', 'BUDGET_DEPTH', 'BUDGET_BURNING', 'BUDGET_SPAWNS', 'TIMEOUT']);

export interface Issue {
  /** Where: 'parse', 'static', or the subject ('man', 'woman', 'man~mirrored'). */
  subject: string;
  code: string;
  msg: string;
}

export interface SubjectResult {
  subject: string;
  ok: boolean;
  codes: string[];
  ms: number;
}

export interface ValidationReport {
  ok: boolean;
  /** How far it got. */
  stage: 'parse' | 'static' | 'simulate';
  hash?: string;
  issues: Issue[];
  subjects: SubjectResult[];
  /** Each role's real anchors on the requester (for the repair turn). */
  anchors: Record<string, string[]>;
  ms: number;
}

/* ----- guaranteed anchors (§3.3) ----- */

const BIPED_TYPES = ['hand:l', 'hand:r', 'foot:l', 'foot:r', 'hip', 'chest', 'head', 'mouth', 'face'];
const BIPED_NAMES = ['handL', 'handR', 'footL', 'footR', 'hip', 'chest', 'head', 'mouth', 'face', 'brow', 'templeL', 'templeR', 'chin'];
const QUAD_TYPES = ['foot', 'hip', 'head', 'mouth'];
const QUAD_NAMES = ['hip', 'head', 'mouth'];

export interface Guaranteed {
  types: Set<string>;
  names: Set<string>;
  flags: Set<string>;
  rigs: Set<string> | null;
}

/** What every thing a role's needs admit is guaranteed to have: the types its needs list, base and top, a grip when
 *  holdable, and a biped's (or a four-legged body's) body points when the needs restrict the rig to it. */
export function guaranteedOf(need: Need | undefined): Guaranteed {
  const types = new Set<string>(['base', 'top']);
  const names = new Set<string>(['base', 'top']);
  for (const a of need?.anchors ?? []) types.add(a);
  if (need?.flags?.includes('holdable')) types.add('grip');
  const rigs = need?.rig?.length ? new Set<string>(need.rig) : null;
  if (rigs && [...rigs].every((r) => r === 'biped')) {
    BIPED_TYPES.forEach((t) => types.add(t));
    BIPED_NAMES.forEach((n) => names.add(n));
  } else if (rigs && [...rigs].every((r) => r === 'quad' || r === 'dragon')) {
    QUAD_TYPES.forEach((t) => types.add(t));
    QUAD_NAMES.forEach((n) => names.add(n));
  }
  return { types, names, flags: new Set(need?.flags ?? []), rigs };
}

/** Whether a guaranteed set covers an anchor selector (`hand:r` covers `hand:r` and `hand`; `foot` covers
 *  `foot:l` too, the needs promising one at least). */
function covers(g: Guaranteed, type: string, side?: string): boolean {
  if (g.types.has(side ? `${type}:${side}` : type)) return true;
  if (side) return g.types.has(type);
  return [...g.types].some((t) => t.startsWith(`${type}:`));
}

/** Kinds that come in pairs: a point field naming one with no side is ambiguous on most bodies. */
const PAIRED_KINDS = new Set(['arm', 'leg', 'hand', 'foot', 'ear', 'eye', 'wing', 'horn', 'antenna', 'shoe', 'glove']);
const PAIRED_TYPES = new Set(['hand', 'foot']);

/* ----- static checks ----- */

/** The steps a step holds, with the guards each branch adds. */
function children(s: Step2): Array<{ steps: Step2[]; guards: Guard[]; branch: boolean }> {
  switch (s.op) {
    case 'par':
    case 'each':
      return [{ steps: s.do, guards: [], branch: false }];
    case 'use':
      return [
        { steps: s.do, guards: [], branch: false },
        { steps: s.else ?? [], guards: [], branch: true },
      ];
    case 'if':
      return [
        { steps: s.then, guards: guardsOf(s.cond, true), branch: true },
        { steps: s.else ?? [], guards: guardsOf(s.cond, false), branch: true },
      ];
    default:
      return [];
  }
}

const metres = (l: unknown) => !!l && typeof l === 'object' && (l as { u?: string }).u === 'm';

/**
 * The static checks of §4.4 step 2. `callables(verb)` lists the programs a `call` to that verb may run (the
 * library's and the cache's). Returns the issues; none means it passed.
 */
export function staticCheck(prog: Program, callables: (verb: string) => Program[]): Issue[] {
  const issues: Issue[] = [];
  const bad = (code: string, msg: string) => issues.push({ subject: 'static', code, msg });
  const g = new Map(Object.entries(prog.roles).map(([r, n]) => [r, guaranteedOf(n)]));
  const bound = boundNames([...(prog.setup ?? []), ...prog.steps]);
  const walk = (steps: readonly Step2[], guards: Guard[], inBranch: boolean, path: string) => {
    steps.forEach((s, i) => {
      const where = `${path}${i} (${s.op})`;
      if (s.op === 'build' || s.op === 'sky' || s.op === 'goal' || (s.op === 'set' && s.params) || (s.op === 'remove' && s.id === 'all')) bad('STREAMED_ONLY', `${where}: only typed commands may ${s.op === 'set' ? 'set params' : s.op === 'remove' ? 'remove all' : s.op}`);
      if (s.op === 'pose' && (Array.isArray(s.move) ? s.move.some(metres) : s.move?.off?.some(metres))) bad('METRES', `${where}: a part motion in metres (use a measure of the part: u "s", "h", "w" or "d")`);
      if (s.op === 'reach' && s.off?.some(metres)) bad('METRES', `${where}: a reach offset in metres`);
      for (const use of stepRefs(s)) {
        const r = parseAnchorRef(use.ref);
        if (!r) {
          bad('ANCHOR_MISSING', `${where}: "${use.ref}" is not a reference`);
          continue;
        }
        const role = g.get(r.role);
        if (!role) {
          if (!bound.has(r.role)) bad('STEP_SKIPPED', `${where}: "${r.role}" is not a role (roles: ${[...g.keys()].join(', ')}) or a name the program binds`);
          continue;
        }
        const exempt = use.cls === 'test' || use.cls === 'set' || use.fallback || guarded(r, guards);
        if (r.name !== undefined && !role.names.has(r.name)) {
          bad('NAME_IN_SHARED', `${where}: ${use.ref} names "${r.name}", which is not a body point ${r.role} is guaranteed (${[...role.names].join(', ')}); name anchors by type (@slot) or parts by kind (%tail)`);
          continue;
        }
        if (exempt) continue;
        if (r.type !== undefined && !covers(role, r.type, r.side)) bad('BIND_FAILED', `${where}: ${use.ref}: ${r.role} is not guaranteed a ${r.type}${r.side ? `:${r.side}` : ''} anchor (its needs guarantee ${[...role.types].join(', ')}); add it to the role's needs.anchors`);
        if (r.kind !== undefined && !prog.roles[r.role]?.kinds?.includes(r.kind)) bad('BIND_FAILED', `${where}: ${use.ref}: kind ${r.kind} is not in ${r.role}'s needs.kinds`);
        if ((use.cls === 'point' || use.cls === 'part') && !r.side && ((r.type && PAIRED_TYPES.has(r.type)) || (r.kind && PAIRED_KINDS.has(r.kind)))) {
          bad('ANCHOR_AMBIGUOUS', `${where}: ${use.ref} can match two (left and right); give a side (${use.ref}:r) or use pick`);
        }
      }
      if (s.op === 'call') checkCall(s, where, guards.length > 0 || inBranch);
      for (const c of children(s)) walk(c.steps, [...guards, ...c.guards], inBranch || c.branch, `${path}${i}.`);
    });
  };
  const checkCall = (s: Extract<Step2, { op: 'call' }>, where: string, guardedCall: boolean) => {
    if (s.verb === prog.verb) return bad('BIND_FAILED', `${where}: calls itself`);
    const cands = callables(s.verb);
    if (!cands.length) return bad('BIND_FAILED', `${where}: there is no verb "${s.verb}" to call`);
    if (!('self' in s.roles)) return bad('BIND_FAILED', `${where}: a call needs a self role`);
    // a cycle, or calls nested deeper than the budget
    const depth = (verb: string, seen: string[]): number => {
      if (seen.includes(verb)) return Infinity;
      let d = 0;
      for (const p of callables(verb)) {
        const inner: string[] = [];
        for (const st of [...(p.setup ?? []), ...p.steps]) collectCalls(st, inner);
        for (const v of inner) d = Math.max(d, 1 + depth(v, [...seen, verb]));
      }
      return d;
    };
    const d = 1 + depth(s.verb, [prog.verb]);
    if (!Number.isFinite(d)) return bad('BIND_FAILED', `${where}: call ${s.verb} leads back to ${prog.verb} (a cycle)`);
    if (d > MAX_CALL_DEPTH) return bad('BUDGET_DEPTH', `${where}: calls nest ${d} deep (at most ${MAX_CALL_DEPTH})`);
    if (guardedCall) return;
    // some callee's needs are covered by what the roles passed are guaranteed
    const ok = cands.some((c) =>
      Object.entries(c.roles).every(([role, need]) => {
        const v = s.roles[role];
        if (v === undefined) return false;
        const from = g.get(v.split('.')[0]);
        if (!from) return true; // a bound name: checked when it runs
        if (need.rig?.length && !(from.rigs && [...from.rigs].every((r) => need.rig!.includes(r as never)))) return false;
        if (!(need.anchors ?? []).every((a) => covers(from, ...(a.split(':') as [string, string?])))) return false;
        return (need.flags ?? []).every((f) => from.flags.has(f));
      }),
    );
    if (!ok) bad('BIND_FAILED', `${where}: call ${s.verb}: no ${s.verb} program's needs are covered by the roles given (${cands.map((c) => JSON.stringify(c.roles)).join(' or ')}); add those needs to the roles, or guard the call with an if`);
  };
  walk(prog.setup ?? [], [], false, 'setup.');
  walk(prog.steps, [], false, '');
  const n = countSteps([...(prog.setup ?? []), ...prog.steps]);
  if (n > MAX_BOUND_STEPS) bad('BUDGET_STEPS', `${n} steps (at most ${MAX_BOUND_STEPS})`);
  return issues;
}

function collectCalls(s: Step2, out: string[]): void {
  if (s.op === 'call') out.push(s.verb);
  for (const c of children(s)) for (const k of c.steps) collectCalls(k, out);
}

/** The verbs a program calls, every nested call included. */
export function callsOf(prog: Program): string[] {
  const out: string[] = [];
  for (const s of [...(prog.setup ?? []), ...prog.steps]) collectCalls(s, out);
  return [...new Set(out)];
}

/* ----- postconditions (§4.4 step 5) ----- */

const flat = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** The verb families whose postconditions apply, from the verb's words. */
export function familiesOf(verb: string): string[] {
  const words = verb.split('_');
  const out: string[] = [];
  const has = (...w: string[]) => w.some((x) => words.includes(x));
  if (has('sit', 'seat')) out.push('sit');
  if (has('insert', 'put', 'load', 'stuff') && !has('down', 'away', 'out')) out.push('insert');
  if (has('open', 'close', 'operate', 'press', 'toggle', 'switch', 'pull', 'turn')) out.push('operate');
  if (has('walk', 'run', 'go', 'approach', 'stroll', 'jog', 'march')) out.push('walk');
  if (has('throw', 'toss', 'hurl', 'lob')) out.push('throw');
  for (const fx of EFFECTS) if (words.includes(fx) && !out.includes(`effect:${fx}`)) out.push(`effect:${fx}`);
  return out;
}

/** The other role a family acts on: the first non-self role, item before target. */
function otherRole(ids: Record<string, string>, ...prefer: string[]): string | undefined {
  for (const r of prefer) if (ids[r]) return ids[r];
  return Object.entries(ids).find(([r]) => r !== 'self')?.[1];
}

/**
 * The postconditions of §4.4 step 5 that apply to a verb, as a `before`/`after` pair for `simulate`: each returns
 * what failed. Every program must make its actor do something visible.
 */
export function postconditions(verb: string): { before: (run: LabRun) => void; after: (run: LabRun) => string[] } {
  const fams = familiesOf(verb);
  let start: { self: Vec3; other?: Vec3; states?: string; held: string[] } = { self: [0, 0, 0], held: [] };
  const pos = (run: LabRun, id: string | undefined): Vec3 | undefined => (id && run.engine.world.has(id) ? run.engine.world.worldPos(run.engine.world.get(id)!) : undefined);
  const states = (run: LabRun, id: string | undefined) => (id && run.engine.world.has(id) ? JSON.stringify(Object.entries(run.engine.world.get(id)!.state).filter(([k]) => k.startsWith('op_') || k.startsWith('open_'))) : '');
  return {
    before: (run) => {
      const other = otherRole(run.ids, 'target', 'item');
      const held = [...run.engine.world.entities.values()].filter((e) => e.parent === run.ids.self).map((e) => e.id);
      start = { self: pos(run, run.ids.self)!, other: pos(run, other), states: states(run, other), held };
    },
    after: (run) => {
      const fails: string[] = [];
      const w = run.engine.world;
      const self = run.ids.self;
      // something attached to it counts too: a toaster that takes a slice in does something (§8.4 1f)
      const touched = run.events.some((ev) => ('id' in ev && ev.id === self && ev.type !== 'scriptDone') || (ev.type === 'stateChange' && ev.id === self) || (ev.type === 'attach' && ev.to === self));
      const moved = w.has(self) && flat(pos(run, self)!, start.self) > 0.01;
      // letting go of what it held counts too (drop)
      const letGo = start.held.some((id) => w.get(id)?.parent !== self);
      if (!touched && !moved && !letGo) fails.push('the actor did nothing visible');
      for (const f of fams) {
        if (f === 'sit') {
          const seat = otherRole(run.ids, 'target', 'seat');
          if (!seat || w.get(self)?.parent !== seat) fails.push(`sit: ${self} did not end on ${seat ?? 'a seat'}`);
        } else if (f === 'insert') {
          const item = otherRole(run.ids, 'item');
          const host = run.ids.target ?? self;
          if (item && w.get(item)?.parent !== host && w.get(item)?.parent !== self) fails.push(`insert: ${item} did not end in or on ${host}`);
        } else if (f === 'operate') {
          const t = otherRole(run.ids, 'target');
          if (states(run, t ?? self) === (t ? start.states : '')) fails.push(`operate: no mover of ${t ?? self} changed`);
        } else if (f === 'walk') {
          // measured to the target's footprint, so walking up to a big thing (a plane, a tree) counts
          const t = otherRole(run.ids, 'target');
          const a = t ? pos(run, t) : undefined;
          const ext = t && w.has(t) ? itemExtents(w.get(t)!) : [0, 0, 0];
          const r = Math.max(ext[0], ext[2]) / 2;
          const gap0 = start.other ? flat(start.self, start.other) - r : 0;
          if (a && start.other && gap0 > 0.5) {
            const gap = flat(pos(run, self)!, a) - r;
            if (gap > 0.6 * gap0 && gap > 0.5) fails.push(`walk: ${self} did not get much closer to ${t}`);
          }
        } else if (f === 'throw') {
          const item = otherRole(run.ids, 'item');
          if (item && w.get(item)?.parent === self) fails.push(`throw: ${item} is still held`);
        } else if (f.startsWith('effect:')) {
          const fx = f.slice(7);
          if (!run.events.some((ev) => ev.type === 'effect' && ev.name === fx)) fails.push(`${fx}: no ${fx} effect played`);
        }
      }
      return fails;
    },
  };
}

/* ----- the whole of it ----- */

export interface ValidateOpts {
  /** Each role's thing on the requester (the request's world). */
  cast: Record<string, LabRole>;
  /** Other things with the requester's key, each playing `self` in turn (up to four). */
  peers?: LabRole[];
  /** Programs calls may reach beyond the verb library (the cache's). */
  programs?: Program[];
  /** The programs a call to a verb may run (library and cache), for the static check. */
  callables: (verb: string) => Program[];
  /** Run the fuzz variants (default true). */
  fuzz?: boolean;
  /** Seconds a subject may run (default 30). */
  limit?: number;
  /** Set each run up before it starts (the offers' coverage: a rider on the mount, a thing in the hand). */
  prepare?: (run: LabRun) => void;
}

/** Each role's real anchors on the requester, as the repair turn shows them. */
function anchorsOfCast(cast: Record<string, LabRole>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [role, r] of Object.entries(cast)) {
    const f = getFigure(r.word);
    out[role] = f ? anchorsOf(f).list.map((a) => (a.name === a.type ? a.name : `${a.name}(${a.type})`)).slice(0, 24) : [];
  }
  return out;
}

/** Validate a written program (§4.4): parse, static checks, then bind, simulate and postconditions on every
 *  subject. */
export function validateProgram(raw: unknown, o: ValidateOpts): { program: Program | null; report: ValidationReport } {
  const t0 = performance.now();
  const report: ValidationReport = { ok: false, stage: 'parse', issues: [], subjects: [], anchors: anchorsOfCast(o.cast), ms: 0 };
  const done = () => {
    report.ms = performance.now() - t0;
    return report;
  };
  const parsed = ProgramSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 6)) report.issues.push({ subject: 'parse', code: 'PARSE', msg: `${issue.path.join('.') || '(program)'}: ${issue.message}` });
    return { program: null, report: done() };
  }
  const prog = parsed.data;
  report.hash = programHash(prog);
  if (prog.class !== 'shared') report.issues.push({ subject: 'parse', code: 'PARSE', msg: 'a cached program is class "shared"' });
  for (const role of Object.keys(prog.roles)) if (!o.cast[role]) report.issues.push({ subject: 'parse', code: 'BIND_FAILED', msg: `role ${role} is not one the request gives (${Object.keys(o.cast).join(', ')})` });
  if (report.issues.length) return { program: null, report: done() };
  report.stage = 'static';
  report.issues.push(...staticCheck(prog, o.callables));
  if (report.issues.length) return { program: null, report: done() };
  report.stage = 'simulate';
  const runs: Array<{ subject: string; cast: Record<string, LabRole>; variant: LabVariant }> = [{ subject: o.cast.self.word, cast: o.cast, variant: 'stock' }];
  for (const p of (o.peers ?? []).slice(0, 4)) runs.push({ subject: p.word, cast: { ...o.cast, self: p }, variant: 'stock' });
  if (o.fuzz ?? true) for (const v of FUZZ_VARIANTS) runs.push({ subject: `${o.cast.self.word}~${v}`, cast: o.cast, variant: v });
  for (const r of runs) {
    const post = postconditions(prog.verb);
    let fails: string[] = [];
    const before = (x: LabRun) => {
      o.prepare?.(x);
      post.before(x);
    };
    const run = simulate(prog, r.cast, { variant: r.variant, programs: o.programs, limit: o.limit, before, after: (x) => (fails = post.after(x)) });
    const codes: string[] = [];
    for (const w of run.warns) {
      // a re-proportioned body may be out of reach where the stock one reaches: its fallback is fine (§4.4)
      if (ANY_FAILS.has(w.code) || (w.code === 'UNREACHABLE' && r.variant !== 'reproportioned')) {
        codes.push(w.code);
        report.issues.push({ subject: r.subject, code: w.code, msg: w.msg.slice(0, 300) });
      }
    }
    if (!run.ran && !codes.length) {
      codes.push('BIND_FAILED');
      report.issues.push({ subject: r.subject, code: 'BIND_FAILED', msg: 'it did not run' });
    }
    if (run.ran) for (const f of fails) {
      codes.push('POSTCONDITION');
      report.issues.push({ subject: r.subject, code: 'POSTCONDITION', msg: f });
    }
    report.subjects.push({ subject: r.subject, ok: !codes.length, codes: [...new Set(codes)], ms: Math.round(run.ms * 10) / 10 });
  }
  report.ok = !report.issues.length;
  return { program: report.ok ? prog : null, report: done() };
}

/** A report as the repair turn reads it: what failed where, and the real anchors (§4.4). */
export function reportText(r: ValidationReport): string {
  const lines = [`Validation failed at the ${r.stage} stage.`];
  for (const i of r.issues.slice(0, 12)) lines.push(`- [${i.subject}] ${i.code}: ${i.msg}`);
  if (r.issues.length > 12) lines.push(`- ... and ${r.issues.length - 12} more`);
  for (const [role, list] of Object.entries(r.anchors)) lines.push(`${role}'s anchors on the requester: ${list.join(', ') || 'none'}`);
  return lines.join('\n');
}
