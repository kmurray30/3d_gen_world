/**
 * Helpers for the act language v2 tests: worlds of set things, a stand-in props table (props/ lands separately),
 * scaled and mirrored figure variants, and a warning collector.
 */
import '../../src/shared/figure/catalog/index';
import { getFigure, withFigures } from '../../src/shared/figure/items';
import { setTraitSource, type AnchorTraits } from '../../src/shared/figure/anchors';
import { measure } from '../../src/shared/figure/math';
import type { Figure, FigPart, Socket } from '../../src/shared/figure/types';
import { Engine, STEP_S, type EngineEvent } from '../../src/shared/engine/index';
import type { ThingProps } from '../../src/shared/program/rel';
import type { WarnCode } from '../../src/shared/engine/codes';
import type { Entity, Kind, Vec3, World } from '../../src/shared/types';
import { EXAMPLES } from './programs.fixtures';

export const fig = (word: string): Figure => getFigure(word)!;

/** A set thing standing at `pos`, facing +z (yaw 0); people and animals get their kinds. */
export function thing(id: string, word: string, pos: Vec3 = [0, 0, 0], o: Partial<Entity> = {}): Entity {
  const f = getFigure(word)!;
  const kind: Kind = f.rig === 'biped' ? 'human' : f.rig === 'prop' ? 'object' : 'animal';
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind, solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0, ...o };
}

/** Props for the words these tests use (MERGE: props/ infers them, §2.1). */
export const PROPS: Record<string, ThingProps> = {
  'slice of bread': { flags: ['edible', 'toastable', 'holdable', 'flammable'], mat: 'food' },
  toast: { flags: ['edible', 'holdable'], mat: 'food' },
  cheese: { flags: ['edible', 'holdable', 'meltable'], mat: 'food', unit: 'cheese#slice' },
  watermelon: { flags: ['edible'], mat: 'food' },
  cup: { flags: ['drinkable', 'holdable', 'container'], mat: 'ceramic' },
  'tennis ball': { flags: ['holdable', 'throwable', 'rollable'], mat: 'rubber' },
  football: { flags: ['holdable', 'throwable', 'rollable'], mat: 'leather' },
  hat: { flags: ['holdable', 'throwable', 'wearable'], mat: 'cloth' },
  sword: { flags: ['holdable'], mat: 'metal' },
  door: { flags: ['openable'], mat: 'wood' },
  refrigerator: { flags: ['openable', 'container', 'electric'], mat: 'metal' },
  laptop: { flags: ['openable', 'electric', 'holdable'], mat: 'plastic' },
  'kick scooter': { flags: ['rideable', 'rollable'], mat: 'metal' },
  sofa: { flags: ['sittable', 'soft'], mat: 'cloth' },
  chair: { flags: ['sittable'], mat: 'wood' },
  bench: { flags: ['sittable'], mat: 'wood' },
  stool: { flags: ['sittable'], mat: 'wood' },
  'bunk bed': { flags: ['sittable'], mat: 'wood' },
  rock: { flags: ['sittable'], mat: 'stone' },
  toaster: { flags: ['electric'], mat: 'metal' },
};

/** The props that change which anchors a thing has (MERGE: props/ sets the trait source from inferred props):
 *  a rock's top is a seat, a horse's back. Things with seats of their own (a sofa, a chair) need none. */
export const TRAITS: Record<string, AnchorTraits> = { rock: { sittable: true }, horse: { rideable: true, alive: true } };
setTraitSource((f) => TRAITS[f.key] ?? {});

/** An engine on the fixed step with idle life off, the test props, and the §10 shared verbs in its library. */
export function world(...entities: Entity[]): Engine {
  const w: World = { slug: 't', rev: 1, player: { pos: [0, 1.6, 9], yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: 3 };
  const e = new Engine(w);
  e.fixedStep = true;
  e.idle.enabled = false;
  e.props = (x) => PROPS[x.word] ?? null;
  for (const p of Object.values(EXAMPLES)) if (p.class === 'shared') e.programs.add(p);
  return e;
}

/** Let seconds pass in whole logic steps. */
export function run(e: Engine, seconds: number): void {
  const n = Math.round(seconds / STEP_S);
  for (let i = 0; i < n; i++) e.step();
}

/** Run until no command is playing (at most `limit` seconds); returns the seconds it took. */
export function settle(e: Engine, limit = 30): number {
  let t = 0;
  while (e.busy && t < limit) {
    e.step();
    t += STEP_S;
  }
  return t;
}

/** Every warning an engine emits, by code. */
export function warnings(e: Engine): { all: Array<{ code: WarnCode; msg: string }>; codes: () => WarnCode[]; of: (c: WarnCode) => string[] } {
  const all: Array<{ code: WarnCode; msg: string }> = [];
  e.on((ev: EngineEvent) => {
    if (ev.type === 'warn') all.push({ code: ev.code, msg: ev.msg });
  });
  return { all, codes: () => all.map((w) => w.code), of: (c) => all.filter((w) => w.code === c).map((w) => w.msg) };
}

/** The same figure k times the size (every length, the slide movers' travel and the sockets with it). */
export function scaled(f: Figure, k: number): Figure {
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
export function mirrored(f: Figure): Figure {
  const mx = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
  const mr = (v?: Vec3): Vec3 | undefined => (v ? [v[0], -v[1], -v[2]] : undefined);
  const parts: FigPart[] = f.parts.map((p) => {
    const m = p.mover;
    const ax = m?.axis ?? (m?.kind === 'slide' || m?.kind === 'spin' ? 'z' : 'x');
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

/** A variant of the words' figures for one run: 'base' (as drawn), 'scale 0.25' and 'scale 3' (the entity's scale,
 *  the figure as drawn), 'figure x3' (the figure itself drawn three times bigger), or 'mirror'. */
export type Variant = 'base' | 'scale 0.25' | 'scale 3' | 'figure x3' | 'mirror';
export const VARIANTS: Variant[] = ['base', 'scale 0.25', 'scale 3', 'figure x3', 'mirror'];

/** Run `fn` with the variant's figures for `words` overlaid; `k` is the entity scale to give the things. */
export function inVariant<T>(v: Variant, words: string[], fn: (k: number) => T): T {
  if (v === 'base') return fn(1);
  if (v === 'scale 0.25') return fn(0.25);
  if (v === 'scale 3') return fn(3);
  const figs = words.map((w) => ({ ...(v === 'mirror' ? mirrored(fig(w)) : scaled(fig(w), 3)), key: w }));
  return withFigures(figs, () => fn(1));
}
