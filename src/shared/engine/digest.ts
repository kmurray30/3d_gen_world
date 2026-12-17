/**
 * The world digest (§7.6): FNV-1a over the shared (non-local) entities in id order, quantised so that it says
 * whether two runs reached the same world: position to 1 mm, yaw, tilt and part-pose angles to 0.01°, part-pose
 * offsets to 1 mm, scale and opacity to 1e-4, then the word, state, effects, attachment and the rest of what
 * a player could see differ. Digests are only compared on one engine build (any clip or rule change rightly
 * changes them), so the build's id leads the digest. A turn to fit an opening (`rot`) counts to 0.01°; meters
 * and occupancy join when they exist. Actors' goals join while there are any, with the clock (agenda.ts).
 */
import { NEED_KEYS } from '../mind/types';
import type { Entity, World } from '../types';
import type { WorldModel } from './world';

declare const __ENGINE_BUILD__: string | undefined;

/** The engine build: a hash of the shared sources, set by the client and server builds; 'dev' elsewhere. */
export const ENGINE_BUILD: string = typeof __ENGINE_BUILD__ === 'string' ? __ENGINE_BUILD__ : 'dev';

/** Streaming FNV-1a (32-bit, over UTF-16 code units). */
class Fnv {
  h = 0x811c9dc5;
  str(s: string): void {
    let h = this.h;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    // a separator after each field, so "ab","c" and "a","bc" differ
    this.h = Math.imul(h ^ 0x1f, 0x01000193);
  }
  /** A number rounded to steps of 1/k (0 and -0 alike); absent is its own value. */
  num(v: number | undefined, k: number): void {
    this.str(v === undefined ? '~' : String(Math.round(v * k) + 0));
  }
}

const MM = 1000;
const CENTIDEG = 100;
const FINE = 10000;

function entity(f: Fnv, e: Entity): void {
  f.str(e.id);
  f.str(e.word);
  for (const v of e.pos) f.num(v, MM);
  f.num(e.yaw, CENTIDEG);
  f.str(e.flip ? 'f' : '-');
  f.num(e.scale, FINE);
  f.num(e.tilt, CENTIDEG);
  if (e.rot) for (const v of e.rot) f.num(v, CENTIDEG);
  else f.str('~');
  f.num(e.alpha, FINE);
  f.str(e.hidden ? 'h' : '-');
  f.str(e.parent ?? '~');
  f.str(e.anchor ?? '~');
  f.str(e.facing ?? '~');
  if (e.pose) {
    for (const part of Object.keys(e.pose).sort()) {
      const p = e.pose[part];
      f.str(part);
      for (const v of p.r ?? []) f.num(v, CENTIDEG);
      f.str('t');
      for (const v of p.t ?? []) f.num(v, MM);
      f.num(p.s, FINE);
      for (const v of p.w ?? []) f.num(v, CENTIDEG);
    }
  }
  f.str('state');
  for (const k of Object.keys(e.state).sort()) {
    const v = e.state[k];
    f.str(k);
    f.str(typeof v === 'number' ? `n${v + 0}` : typeof v === 'boolean' ? (v ? 'T' : 'F') : `s${v}`);
  }
  if (e.sim) {
    f.str('sim');
    for (const k of Object.keys(e.sim).sort()) {
      f.str(k);
      f.num(e.sim[k as keyof typeof e.sim], 4096);
    }
  }
  f.str('fx');
  for (const name of e.effects) f.str(name);
  f.str(e.structure ? `${e.structure.gen}:${e.structure.parts.length}` : '~');
}

/** The digest of a world (a live model or a snapshot): `<build>:<8 hex digits>`. */
export function digest(world: WorldModel | World, build = ENGINE_BUILD): string {
  const list = (Array.isArray((world as World).entities) ? (world as World).entities : (world as WorldModel).list()).filter((e) => !e.local);
  list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const f = new Fnv();
  f.str(build);
  f.num(list.length, 1);
  for (const e of list) entity(f, e);
  // actors' goals and, while there are any, the clock they keep time by (agenda.ts)
  const agenda = (world as World).agenda ?? [];
  if (agenda.length) {
    f.str('agenda');
    f.num((world as World).clock, 1);
    for (const g of agenda) {
      f.str(`${g.id}:${g.who}:${g.state}:${g.runs}:${g.resume ? 'r' : '-'}`);
      f.num(g.due, 1);
    }
  }
  // living things' needs (shared/mind), while there are any
  const minds = Array.isArray((world as World).entities) ? Object.entries((world as World).minds ?? {}) : [...(world as WorldModel).minds];
  if (minds.length) {
    f.str('minds');
    for (const [id, m] of minds.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      f.str(id);
      for (const k of NEED_KEYS) f.num(m[k], 1000);
      f.num(m.snub, 10);
      f.num(m.payback, 10);
      f.num(m.warm, 10);
    }
  }
  // what living things remember (shared/mind/memory.ts), while anything is remembered
  const mem = (Array.isArray((world as World).entities) ? Object.entries((world as World).memories ?? {}) : [...(world as WorldModel).memories]).filter(([, l]) => l.length);
  if (mem.length) {
    f.str('mem');
    for (const [id, list] of mem.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      f.str(id);
      for (const ep of list) {
        f.str(`${ep.kind}:${ep.who ?? '~'}:${ep.what ?? '~'}:${ep.seen ? 's' : '-'}${ep.did ? 'd' : '-'}:${ep.n}:${ep.text}`);
        f.num(ep.t, 10);
        f.num(ep.last, 10);
        f.num(ep.v, 1000);
        f.num(ep.i, 1000);
      }
    }
  }
  return `${build}:${(f.h >>> 0).toString(16).padStart(8, '0')}`;
}

/** Each shared entity's own digest, by id: for finding where two runs parted. */
export function digestEntities(world: WorldModel | World): Map<string, string> {
  const list = (Array.isArray((world as World).entities) ? (world as World).entities : (world as WorldModel).list()).filter((e) => !e.local);
  const out = new Map<string, string>();
  for (const e of list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const f = new Fnv();
    entity(f, e);
    out.set(e.id, (f.h >>> 0).toString(16).padStart(8, '0'));
  }
  return out;
}
