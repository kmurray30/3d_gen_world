/**
 * Cache keys for shared programs (design §4.2): `ProgramKey = verb | sig(role) for every declared role, in role-name
 * order`, where each role's signature is its thing projected on the program's **read set**: only what the
 * program's needs and steps can tell apart.
 *
 * As built (1e), simplified but deterministic:
 *  - the read set is program-wide (every role is projected on the same set), not per role;
 *  - anchor types (with a side where a step names one) and part kinds are counted, capped at `2+`; canonical names
 *    the steps use are present or not; flags its needs and `has` tests read are present or not;
 *  - the rig is in it when the program plays clips, reaches, calls another verb or restricts a rig (clips, reach and
 *    the callee a `call` chooses all depend on the body plan);
 *  - a size class (a log scale of height) only when the program reads size: a `fits`, a `cmp`, an `m` measure, a
 *    `liftable` test, or a place field (`attach.where`, `use.at`) that can resolve to an opening;
 *  - a material, when a `mat` test reads it.
 * So "rain dance" for a man and a woman share a key (both bipeds), and a dog's is another.
 */
import type { Engine } from '../engine';
import type { Entity } from '../types';
import { parseAnchorRef, partsOfKind } from '../figure/anchors';
import type { PartKind } from '../figure/kinds';
import { figureOfEntity } from '../engine/transform';
import { anchorSetOf } from './rel';
import { rigOf, stepRefs } from './bind';
import { eachStep } from './streamed';
import type { Cond, Len, Program, Step2 } from './schema';

export interface ReadSet {
  /** Anchor selectors, `type` or `type:side`. */
  types: string[];
  kinds: string[];
  /** Canonical names the steps use. */
  names: string[];
  flags: string[];
  rig: boolean;
  size: boolean;
  mat: boolean;
}

const usesMetres = (l: Len | undefined): boolean => !!l && typeof l === 'object' && 'u' in l && l.u === 'm';

function condReads(c: Cond, rs: Sets): void {
  if ('not' in c) return condReads(c.not, rs);
  if ('all' in c) return c.all.forEach((x) => condReads(x, rs));
  if ('any' in c) return c.any.forEach((x) => condReads(x, rs));
  if ('has' in c) {
    if (c.flag) rs.flags.add(c.flag);
    if (c.anchor) rs.types.add(c.anchor);
    if (c.kind) rs.kinds.add(c.kind);
  } else if ('fits' in c || 'cmp' in c || 'liftable' in c) rs.size = true;
  else if ('mat' in c) rs.mat = true;
  else if ('near' in c && c.within.u === 'm') rs.size = true;
}

interface Sets {
  types: Set<string>;
  kinds: Set<string>;
  names: Set<string>;
  flags: Set<string>;
  rig: boolean;
  size: boolean;
  mat: boolean;
}

/** What a program can tell apart about the things playing its roles (§4.2). */
export function readSetOf(prog: Program): ReadSet {
  const rs: Sets = { types: new Set(), kinds: new Set(), names: new Set(), flags: new Set(), rig: false, size: false, mat: false };
  for (const need of Object.values(prog.roles)) {
    for (const a of need.anchors ?? []) rs.types.add(a);
    for (const f of [...(need.flags ?? []), ...(need.not ?? [])]) rs.flags.add(f);
    for (const k of need.kinds ?? []) rs.kinds.add(k);
    if (need.rig?.length) rs.rig = true;
  }
  const visit = (s: Step2) => {
    for (const use of stepRefs(s)) {
      const r = parseAnchorRef(use.ref);
      if (!r) continue;
      if (r.type) rs.types.add(r.side ? `${r.type}:${r.side}` : r.type);
      if (r.kind) rs.kinds.add(r.kind);
      if (r.name) rs.names.add(r.name);
      if (use.cls === 'place') rs.size = true;
    }
    switch (s.op) {
      case 'anim':
      case 'reach':
      case 'call':
        rs.rig = true;
        break;
      case 'if':
        condReads(s.cond, rs);
        break;
      case 'wait':
        if (s.until) condReads(s.until, rs);
        break;
      case 'move':
        if (s.by?.some(usesMetres) || (s.to && 'dist' in s.to && usesMetres(s.to.dist as Len))) rs.size = true;
        break;
      case 'roll':
        if (usesMetres(s.by)) rs.size = true;
        break;
    }
  };
  for (const s of [...(prog.setup ?? []), ...prog.steps]) eachStep(s, visit);
  const sorted = (x: Set<string>) => [...x].sort();
  return { types: sorted(rs.types), kinds: sorted(rs.kinds), names: sorted(rs.names), flags: sorted(rs.flags), rig: rs.rig, size: rs.size, mat: rs.mat };
}

/** A read set as one string, to tell distinct read sets apart. */
export function readSetId(rs: ReadSet): string {
  return JSON.stringify(rs);
}

/** A size class: a log scale of height in metres. */
export function sizeClass(h: number): string {
  return h < 0.1 ? 'xs' : h < 0.4 ? 's' : h < 1.2 ? 'm' : h < 3 ? 'l' : 'xl';
}

const cap = (n: number) => (n >= 2 ? '2+' : String(n));

/** A role's signature: its thing projected on the read set (`player` for the player). */
export function roleSig(engine: Engine, e: Entity | null, rs: ReadSet): string {
  if (!e) return 'player';
  const got = anchorSetOf(e);
  const list = got?.set.list ?? [];
  const fig = e.structure ? null : figureOfEntity(e);
  const out: string[] = [];
  if (rs.rig) out.push(`rig:${rigOf(e)}`);
  for (const sel of rs.types) {
    const [type, side] = sel.split(':');
    out.push(`@${sel}:${cap(list.filter((a) => a.type === type && (!side || a.side === side)).length)}`);
  }
  for (const k of rs.kinds) out.push(`%${k}:${cap(fig ? partsOfKind(fig, k as PartKind).length : 0)}`);
  for (const n of rs.names) out.push(`.${n}:${list.some((a) => a.name === n) ? 1 : 0}`);
  if (rs.flags.length) {
    const flags = engine.props(e)?.flags ?? [];
    out.push(`f:${rs.flags.filter((f) => (flags as readonly string[]).includes(f)).join(',')}`);
  }
  if (rs.mat) out.push(`mat:${engine.props(e)?.mat ?? '-'}`);
  if (rs.size) out.push(`sz:${sizeClass(e.heightM * e.scale)}`);
  return out.join(';');
}

/** The ProgramKey of a verb done by these things, projected on a read set (§4.2). */
export function programKey(engine: Engine, verb: string, roles: Record<string, string>, rs: ReadSet): string {
  const parts = Object.keys(roles)
    .sort()
    .map((r) => {
      const id = roles[r];
      const e = id === 'player' ? null : (engine.world.get(id) ?? null);
      return `${r}=${roleSig(engine, e, rs)}`;
    });
  return [verb, ...parts].join('|');
}

/** The key prefix every program cached for a verb has (rung 1 lists a verb's read sets through it). */
export function keyPrefix(verb: string): string {
  return `${verb}|`;
}
