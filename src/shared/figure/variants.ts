/**
 * Figure variants for the contract test and the validation harness (design §1.7, §4.4, §9): the same figure k
 * times the size, mirrored, re-proportioned and renamed. A shared program that passes on all of them cannot
 * depend on an author's sizes, sides or part names. Each returns a new figure under the same key (a harness
 * overlays it with `withFigures`, so the word's props and acts stay the word's); nothing here touches the shared
 * figure registry.
 */
import type { Figure, FigPart, Socket, Vec3 } from './types';
import { measure } from './math';
import { partKinds } from './kinds';
import { anchorLocal, anchorsOf } from './anchors';
import { hash32, makeRng } from '../engine/math';
import type { Program, Step2 } from '../program/schema';

const mul = (v: Vec3, k: Vec3): Vec3 => [v[0] * k[0], v[1] * k[1], v[2] * k[2]];

/** The same figure k times the size (every length, the slide movers' travel and the sockets with it). */
export function scaledFigure(f: Figure, k: number): Figure {
  const sc = (v: Vec3): Vec3 => [v[0] * k, v[1] * k, v[2] * k];
  const parts: FigPart[] = f.parts.map((p) => ({
    ...p,
    at: sc(p.at),
    size: sc(p.size),
    ...(p.off ? { off: sc(p.off) } : {}),
    ...(p.mover?.kind === 'slide' ? { mover: { ...p.mover, amount: (p.mover.amount ?? 0.3) * k } } : {}),
  }));
  const sockets: Socket[] | undefined = f.sockets?.map((s) => ({ ...s, at: sc(s.at), ...(s.size !== undefined ? { size: s.size * k } : {}) }));
  return measure({ ...f, parts, ...(sockets ? { sockets } : {}) });
}

/** The figure's mirror image across its centre plane (its left is now its right). */
export function mirroredFigure(f: Figure): Figure {
  const mx = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
  const mr = (v?: Vec3): Vec3 | undefined => (v ? [v[0], -v[1], -v[2]] : undefined);
  const parts: FigPart[] = f.parts.map((p) => {
    const m = p.mover;
    const ax = m?.axis ?? (m?.kind === 'slide' || m?.kind === 'spin' ? 'z' : 'x');
    // a turn about y or z, or a slide along x, goes the other way in the mirror
    const flip = m && ((m.kind !== 'slide' && ax !== 'x') || (m.kind === 'slide' && ax === 'x'));
    return {
      ...p,
      at: mx(p.at),
      ...(p.off ? { off: mx(p.off) } : {}),
      ...(p.rot ? { rot: mr(p.rot) } : {}),
      ...(p.srot ? { srot: mr(p.srot) } : {}),
      ...(m && flip && m.amount !== undefined ? { mover: { ...m, amount: -m.amount } } : {}),
    };
  });
  const sockets = f.sockets?.map((s) => ({ ...s, at: mx(s.at) }));
  return measure({ ...f, parts, ...(sockets ? { sockets } : {}) });
}

/**
 * Re-proportioning, as §1.7 defines it once: each part's size is multiplied per axis by a seeded factor in
 * 0.7-1.3 (its solid's offset from the joint with it); a child's `at` is multiplied by its parent's factors, so it
 * stays where it was on its parent; a root-level part's `at` is scaled about the base centre by one figure-level
 * factor per axis, so root-level movers stay where the body puts them. A slide mover's travel follows its part's
 * factor along the slide axis; a socket keeps its place on the part box its anchor is stored against.
 * A left part and its right twin (`armL`, `armR`; `leg0L1`, `leg0R1`) draw the same factors, as a re-themed model
 * keeps its pairs alike: an asymmetric body would put a two-handed reach out of one arm's reach by design.
 */
export function reproportioned(f: Figure, seed = 1): Figure {
  const draw = (...salt: Array<string | number>): Vec3 => {
    const r = makeRng(hash32('reproportion', f.key, seed, ...salt));
    return [0.7 + 0.6 * r(), 0.7 + 0.6 * r(), 0.7 + 0.6 * r()];
  };
  const fig = draw('figure');
  const twin = (name: string) => name.replace(/(?<=[a-zA-Z0-9])[LR](?=[A-Z0-9_]|$)/g, '~');
  const own = new Map(f.parts.map((p) => [p.name, draw('part', twin(p.name))]));
  const AX = { x: 0, y: 1, z: 2 } as const;
  const parts: FigPart[] = f.parts.map((p) => {
    const k = own.get(p.name)!;
    const at = p.parent ? mul(p.at, own.get(p.parent) ?? fig) : mul(p.at, fig);
    const m = p.mover;
    // a slide moves the joint in its parent's frame: its travel goes with the parent's (or the figure's) factor
    const along = p.parent ? (own.get(p.parent) ?? fig) : fig;
    return {
      ...p,
      at,
      size: mul(p.size, k),
      ...(p.off ? { off: mul(p.off, k) } : {}),
      ...(m?.kind === 'slide' ? { mover: { ...m, amount: (m.amount ?? 0.3) * along[AX[m.axis ?? 'z']] } } : {}),
    };
  });
  // a socket keeps its place on the part box its anchor is stored against (§1.2: host-relative, re-hosted off the
  // root), so a seat stays on its cushion's top and a slot in its opening however the boxes stretch
  const body = measure({ ...f, parts, sockets: [] });
  const hosts = new Map(anchorsOf(f).list.filter((a) => a.sock !== undefined).map((a) => [a.sock!, a]));
  const sockets: Socket[] | undefined = f.sockets?.map((s) => {
    const a = hosts.get(s.name);
    if (!a) return { ...s, at: mul(s.at, s.part ? (own.get(s.part) ?? fig) : fig) };
    return { ...s, at: anchorLocal(body, a), ...(a.on ? { part: a.on } : {}) };
  });
  return measure({ ...f, parts, ...(sockets ? { sockets } : {}) });
}

/** A renamed figure and the rename map from the old part names to the new. */
export interface Renamed {
  fig: Figure;
  map: Record<string, string>;
}

/**
 * Every part renamed, kinds kept (§4.4): part `i` becomes `piece_<i>` with the kind it had written on it, so
 * anchors, limbs and gaits still find it by kind, and nothing can find it by its old name. The map renames a
 * `thing` program's part names too (`renameProgram`); a shared program names no parts and needs none.
 */
export function renamedFigure(f: Figure): Renamed {
  const kinds = partKinds(f);
  const map: Record<string, string> = {};
  f.parts.forEach((p, i) => (map[p.name] = `piece_${i}`));
  const parts: FigPart[] = f.parts.map((p) => {
    const k = kinds.get(p.name)?.kind;
    return { ...p, name: map[p.name], ...(p.parent ? { parent: map[p.parent] ?? p.parent } : {}), ...(k ? { kind: k } : {}) };
  });
  const sockets: Socket[] | undefined = f.sockets?.map((s) => ({ ...s, ...(s.part ? { part: map[s.part] ?? s.part } : {}) }));
  return { fig: measure({ ...f, parts, ...(sockets ? { sockets } : {}) }), map };
}

/** A program with its part names (`role.part` in any reference) put through a rename map. */
export function renameProgram<T extends Program | Step2[]>(prog: T, map: Record<string, string>): T {
  const ref = /^([a-z][a-z0-9_]{0,15})\.([A-Za-z0-9_]+)((?:\.[A-Za-z0-9_]+)?)$/;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const m = ref.exec(v);
      return m && map[m[2]] ? `${m[1]}.${map[m[2]]}${m[3]}` : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(prog) as T;
}
