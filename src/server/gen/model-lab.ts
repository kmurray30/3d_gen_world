/**
 * The model job's run in the engine (design §4.4, §4.6): a candidate model is put in a headless world next to a
 * person, under a figure overlay (the shared registry never sees it, §4.4), and every shared verb its offers list
 * for that person, and each of its own click programs, is bound and run to the end. A run that warns anything §4.4
 * forbids (a missing or ambiguous anchor, a name in a shared program, a failed bind, a skipped step, a missing clip,
 * a clamp, a budget) fails the model with the warning, for the repair turn.
 *
 * What this does not do yet: the per-verb postconditions and the fuzz variants of §4.4 (scripts/lib/contract.ts,
 * outside src/) wait for the ladder's validation harness, which moves them into shared code (left to the merge).
 */
import { Engine } from '../../shared/engine/index';
import { queryOffers } from '../../shared/engine/offers';
import { isOutcome, type WarnCode } from '../../shared/engine/codes';
import { getFigure, withFigures } from '../../shared/figure/items';
import type { Model } from '../../shared/figure/model';
import type { Figure } from '../../shared/figure/types';
import { registerModelProps } from '../../shared/props/figureProps';
import type { Entity, World } from '../../shared/types';
import type { Flag } from '../../shared/props/schema';

/** The person who tries the model's offers. */
const TESTER = 'man';
const IT = 'it';
const MAX_S = 12;
const MAX_VERBS = 6;
/** Verbs a class promises (§1.4), tried with the tester as self: [flag, verb, the role the model plays]. */
const CLASS_VERBS: ReadonlyArray<[Flag, string, string]> = [
  ['rideable', 'ride', 'target'],
  ['sittable', 'sit', 'target'],
  ['openable', 'open', 'target'],
  ['holdable', 'pick_up', 'item'],
];

function entity(id: string, fig: Figure, pos: [number, number, number], yaw: number): Entity {
  return {
    id,
    word: fig.key,
    label: fig.key,
    sprite: { file: null, w: 1, h: 1 },
    pos,
    flip: false,
    scale: 1,
    heightM: fig.heightM,
    tilt: 0,
    state: {},
    effects: [],
    kind: fig.rig === 'biped' ? 'human' : fig.rig === 'prop' ? 'object' : 'animal',
    solid: fig.rig === 'prop' && fig.heightM > 0.9,
    massClass: 'light',
    huge: false,
    createdAt: 0,
    yaw,
  };
}

function lab(fig: Figure): Engine {
  const man = getFigure(TESTER)!;
  const d = Math.max(fig.halfD, fig.halfW) + 1.2;
  const world: World = {
    slug: 'model-lab',
    rev: 1,
    player: { pos: [0, 0, d + 6], yaw: 0, pitch: 0 },
    entities: [entity(IT, fig, [0, 0, 0], 0), entity(TESTER, man, [0, 0, d], 180)],
    createdAt: 0,
  };
  const engine = new Engine(world);
  engine.fixedStep = true;
  engine.idle.enabled = false;
  return engine;
}

/** Step until nothing runs (or MAX_S), collecting the warnings §4.4 forbids. */
function runOut(engine: Engine, start: () => unknown): string[] {
  const bad: string[] = [];
  const off = engine.on((ev) => {
    if (ev.type === 'warn' && !isOutcome(ev.code as WarnCode) && ev.code !== 'UNREACHABLE' && ev.code !== 'WORLD_FULL') bad.push(`${ev.code}: ${ev.msg}`);
  });
  try {
    const r = start();
    if (r === null || r === false) bad.push('BIND_FAILED: it did not bind');
    for (let t = 0; t < MAX_S && engine.busy; t += 0.1) engine.update(0.1);
  } catch (e) {
    bad.push((e as Error).message);
  } finally {
    off();
  }
  return [...new Set(bad)];
}

/**
 * Run a built (not registered) model's offers and acts. Returns the verbs tried and what went wrong, in the
 * model's terms. The model's props are its word's only for the length of the run.
 */
export function offerChecks(model: Model, fig: Figure): { verbs: string[]; problems: string[] } {
  const word = fig.key;
  const prev = registerModelProps(word, model.props);
  const problems: string[] = [];
  const verbs: string[] = [];
  try {
    withFigures([fig], () => {
      const offers: Array<{ verb: string; roles: Record<string, string>; offered: boolean }> = queryOffers(lab(fig), TESTER, { target: IT })
        .filter((o) => o.ok)
        .map((o) => ({ verb: o.verb, roles: o.roles, offered: true }));
      // the verbs its classes promise, whether or not the offer table lists them yet (a vehicle is ridden)
      const flags = new Set(model.props.flags);
      for (const [flag, verb, role] of CLASS_VERBS) if (flags.has(flag)) offers.push({ verb, roles: { self: TESTER, [role]: IT }, offered: false });
      const seen = new Set<string>();
      for (const o of offers) {
        if (seen.has(o.verb) || seen.size >= MAX_VERBS) continue;
        seen.add(o.verb);
        verbs.push(o.verb);
        // each verb in a fresh world, so one verb's end state is not the next one's start
        const engine = lab(fig);
        const prog = engine.programs.choose(engine, o.verb, o.roles);
        if (!prog) {
          if (o.offered) problems.push(`offer ${o.verb}: no ${o.verb} program binds to it`);
          else verbs.pop();
          continue;
        }
        for (const w of runOut(engine, () => engine.runProgram(prog, o.roles))) problems.push(`offer ${o.verb}: ${w}`);
      }
      const clicks = fig.act?.v2?.click.length ?? 0;
      for (let i = 0; i < clicks; i++) {
        const engine = lab(fig);
        for (let k = 0; k < i; k++) runOut(engine, () => engine.act(IT));
        for (const w of runOut(engine, () => engine.act(IT))) problems.push(`acts[${i}]: ${w}`);
      }
    });
  } finally {
    registerModelProps(word, prev);
  }
  return { verbs, problems };
}
