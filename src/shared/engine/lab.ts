/**
 * The validation lab (design §4.4 steps 3 and 4): a program bound and simulated headless on a cast of things, on
 * the fixed 1/30 s logic step with seed 7 and `ANCHORS_STRICT`, on the stock figures or one of the fuzz variants
 * (re-proportioned, mirrored, renamed). The server validates rung-4 programs with it (src/server/gen/validate.ts);
 * tests build their worlds with its `labThing` and `labEngine`.
 *
 * The lab never touches the shared figure registry: a variant's figures are overlaid with `withFigures` for the
 * synchronous run only, under the word's own key (so its props and acts stay the word's), and the overlay goes in
 * a `finally`.
 */
import '../figure/catalog/index';
import { getFigure, withFigures } from '../figure/items';
import { mirroredFigure, renamedFigure, reproportioned } from '../figure/variants';
import type { Figure } from '../figure/types';
import { AnchorError } from '../figure/anchors';
import type { Program } from '../program/schema';
import type { Entity, Kind, Vec3, World } from '../types';
import type { WarnCode } from './codes';
import { Engine, STEP_S, type EngineEvent } from './index';

/** The fuzz variants a program is validated on beside its stock subjects (§4.4 step 3). */
export const FUZZ_VARIANTS = ['reproportioned', 'mirrored', 'renamed'] as const;
export type LabVariant = 'stock' | (typeof FUZZ_VARIANTS)[number];

/** The seed the lab's worlds run with (act-lab's, §4.4). */
export const LAB_SEED = 7;

/** A code-drawn thing standing at `pos`, facing +z (yaw 0); people and animals get their kinds. */
export function labThing(id: string, word: string, pos: Vec3 = [0, 0, 0], o: Partial<Entity> = {}): Entity {
  const f = getFigure(word);
  if (!f) throw new Error(`lab: no figure for "${word}"`);
  const kind: Kind = f.rig === 'biped' ? 'human' : f.rig === 'prop' ? 'object' : 'animal';
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale: 1, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind, solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0, ...o };
}

/** An engine on the fixed step with idle life off, the verb library and any `programs` given in its library. */
export function labEngine(entities: Entity[], o: { programs?: Iterable<Program>; player?: Vec3; seed?: number } = {}): Engine {
  const w: World = { slug: 'lab', rev: 1, player: { pos: o.player ?? [0, 1.6, 9], yaw: 0, pitch: 0 }, entities, createdAt: 0, seed: o.seed ?? LAB_SEED };
  const e = new Engine(w);
  e.fixedStep = true;
  e.idle.enabled = false;
  for (const p of o.programs ?? []) e.programs.add(p);
  return e;
}

/** A word's figure as a variant draws it, under the word's own key. */
export function variantFigure(word: string, v: LabVariant): Figure | null {
  const stock = getFigure(word);
  if (!stock || v === 'stock') return stock;
  const f = v === 'reproportioned' ? reproportioned(stock, LAB_SEED) : v === 'mirrored' ? mirroredFigure(stock) : renamedFigure(stock).fig;
  return { ...f, key: word };
}

/** Run `fn` with ANCHORS_STRICT on (the lab always runs strict; the server may not). Synchronous only. */
export function strictly<T>(fn: () => T): T {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  if (!env) return fn();
  const prev = env.ANCHORS_STRICT;
  env.ANCHORS_STRICT = '1';
  try {
    return fn();
  } finally {
    if (prev === undefined) delete env.ANCHORS_STRICT;
    else env.ANCHORS_STRICT = prev;
  }
}

/** One thing a role is played by in a lab run. */
export interface LabRole {
  word: string;
  /** The entity's scale (default 1). */
  scale?: number;
  state?: Entity['state'];
}

export interface LabRun {
  /** The program bound and ran to its end within the limit. */
  ran: boolean;
  /** Every coded warning, in order; a strict code thrown at bind or run time is here too. */
  warns: Array<{ code: WarnCode; msg: string }>;
  events: EngineEvent[];
  /** Seconds simulated. */
  seconds: number;
  /** Each role's entity id. */
  ids: Record<string, string>;
  engine: Engine;
  ms: number;
}

/**
 * Bind and run a program with each role played by a fresh thing, in a row in front of the player (the first role
 * in the middle), to its end or `limit` seconds. `before` sees the engine and the role ids before the program
 * starts (a postcondition's starting measures); `after` after it ends (still inside the variant's overlay).
 */
export function simulate(
  prog: Program,
  cast: Record<string, LabRole>,
  o: { variant?: LabVariant; programs?: Iterable<Program>; limit?: number; before?: (run: LabRun) => void; after?: (run: LabRun) => void } = {},
): LabRun {
  const t0 = performance.now();
  const v = o.variant ?? 'stock';
  const words = [...new Set(Object.values(cast).map((r) => r.word))];
  const figs = v === 'stock' ? [] : words.map((w) => variantFigure(w, v)).filter((f): f is Figure => !!f);
  return withFigures(figs, () =>
    strictly(() => {
      const roles = Object.keys(cast);
      const ids: Record<string, string> = {};
      const ents = roles.map((r, i) => {
        ids[r] = `${r}_lab`;
        const k = cast[r].scale ?? 1;
        const x = i === 0 ? 0 : (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 2.5 * Math.max(1, k);
        return labThing(ids[r], cast[r].word, [x, 0, i % 2 ? 1.5 : 0], { scale: k, ...(cast[r].state ? { state: { ...cast[r].state } } : {}) });
      });
      const engine = labEngine(ents, { programs: o.programs });
      const run: LabRun = { ran: false, warns: [], events: [], seconds: 0, ids, engine, ms: 0 };
      engine.on((ev) => {
        run.events.push(ev);
        if (ev.type === 'warn') run.warns.push({ code: ev.code, msg: ev.msg });
      });
      o.before?.(run);
      const limit = o.limit ?? 30;
      try {
        const s = engine.runProgram(prog, ids);
        if (s) {
          while (engine.busy && run.seconds < limit) {
            engine.step();
            run.seconds += STEP_S;
          }
          run.ran = !engine.busy;
          if (!run.ran) run.warns.push({ code: 'TIMEOUT', msg: `${prog.verb} still running after ${limit} s` });
        }
      } catch (err) {
        // a strict code thrown at bind or run time: the engine warned it first, unless it came from elsewhere
        if (!(err instanceof AnchorError)) run.warns.push({ code: 'STEP_SKIPPED', msg: `threw: ${(err as Error).message}` });
        else if (!run.warns.some((w) => w.code === err.code)) run.warns.push({ code: err.code, msg: err.message });
      }
      try {
        o.after?.(run);
      } finally {
        run.ms = performance.now() - t0;
      }
      return run;
    }),
  );
}
