/**
 * The v2 validator for the set's click acts (design §4.4, §8.2), shared by scripts/codemod-1c.ts and
 * tests/unit/set-acts.test.ts: each program parses strictly, binds and runs on the stock figure and the five contract
 * variants (re-proportioned, mirrored, renamed, scale 0.25, scale 3) with no strict warning, and each click ends as
 * the v1 list it came from ended on the stock figure (the same parts posed alike, the same movers on, the same
 * things in the world, the same lines said).
 */
import { withFigures } from '../../src/shared/figure/items';
import type { Figure, FigAct } from '../../src/shared/figure/types';
import { ProgramSchema, Step2Schema } from '../../src/shared/program/schema';
import { mirroredFigure, renamedFigure, renameProgram, reproportioned } from '../../src/shared/figure/variants';
import { withProgram, type ProgramAct } from '../../src/shared/figure/act';
import type { WarnCode } from '../../src/shared/engine/codes';
import { thing, world } from '../../tests/unit/program-helpers';

/** Codes that fail a program (§4.4's `any` row). */
const FAILS = new Set<WarnCode>(['ANCHOR_MISSING', 'ANCHOR_AMBIGUOUS', 'NAME_IN_SHARED', 'BIND_FAILED', 'STEP_SKIPPED', 'NO_CLIP', 'CLAMPED', 'BUDGET_STEPS', 'BUDGET_REACTIONS', 'BUDGET_DEPTH', 'BUDGET_BURNING']);
export const VARIANTS = ['stock', 'reproportioned', 'mirrored', 'renamed', 'scale 0.25', 'scale 3'] as const;
type Variant = (typeof VARIANTS)[number];


interface Snapshot {
  poses: Record<string, string>;
  states: Record<string, unknown>;
  words: string[];
  says: string[];
}

/** Run a figure's act (v1, or v2 when it has one): setup, then each click to its end. A snapshot after each. */
export function play(fig: Figure, scale = 1): { warns: Array<{ code: WarnCode; msg: string; at: string }>; snaps: Snapshot[] } {
  return withFigures([fig], () => {
    const e = world(thing('it', fig.key, [0, 0, 0], { scale }));
    const warns: Array<{ code: WarnCode; msg: string; at: string }> = [];
    let at = 'setup';
    const says: string[] = [];
    e.on((ev) => {
      if (ev.type === 'warn') warns.push({ code: ev.code, msg: ev.msg, at });
      if (ev.type === 'say') says.push(ev.text);
    });
    const settle = () => {
      for (let t = 0; t < 30 && e.busy; t += 1 / 30) e.step();
      for (let k = 0; k < 30; k++) e.step();
    };
    const snap = (): Snapshot => {
      const it = e.world.get('it')!;
      const poses: Record<string, string> = {};
      for (const [p, v] of Object.entries(it.pose ?? {})) poses[p] = JSON.stringify(v, (_k, x) => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x));
      const states = Object.fromEntries(Object.entries(it.state).filter(([k]) => /^op_|^lit_|^off_/.test(k)));
      const words = [...e.world.entities.values()].filter((x) => x.id !== 'it').map((x) => x.word).sort();
      return { poses, states, words, says: says.splice(0) };
    };
    e.setupAct('it');
    settle();
    const snaps = [snap()];
    const n = (fig.act?.v2?.click ?? fig.act?.click ?? []).length;
    for (let i = 0; i < n; i++) {
      at = `click ${i + 1}`;
      e.act('it');
      settle();
      snaps.push(snap());
    }
    return { warns, snaps };
  });
}

function variantFig(stock: Figure, act: ProgramAct, v: Variant): Figure {
  let f = stock;
  let map: Record<string, string> = {};
  if (v === 'reproportioned') f = reproportioned(stock, 7);
  else if (v === 'mirrored') f = mirroredFigure(stock);
  else if (v === 'renamed') ({ fig: f, map } = renamedFigure(stock));
  return { ...withProgram(f, { ...(act.setup ? { setup: renameProgram(act.setup, map) } : {}), click: act.click.map((p) => renameProgram(p, map)) }), key: stock.key };
}

/** What fails a converted act: parse, strict warnings on any variant, or a click that ends unlike v1's. */
/** Words whose v2 clicks say other lines than v1 on purpose, and why: their says are not compared. */
export const SAYS_DIFFER: Record<string, string> = {
  toaster: "1d: both toasting clicks are the shared toast verb (design §10 example 1), which says Tick and Ding; v1's second click coughed",
};

export function validate(word: string, stock: Figure, act: ProgramAct, v1: FigAct | null): string[] {
  const out: string[] = [];
  act.click.forEach((p, i) => {
    const r = ProgramSchema.safeParse(p);
    if (!r.success) out.push(`click ${i + 1} does not parse: ${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
  });
  (act.setup ?? []).forEach((s, i) => {
    const r = Step2Schema.safeParse(s);
    if (!r.success) out.push(`setup ${i + 1} does not parse: ${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`);
  });
  if (out.length) return out;
  for (const v of VARIANTS) {
    const scale = v === 'scale 0.25' ? 0.25 : v === 'scale 3' ? 3 : 1;
    let run;
    try {
      run = play(variantFig(stock, act, v), scale);
    } catch (err) {
      out.push(`${v}: threw ${(err as Error).message}`);
      continue;
    }
    for (const w of run.warns) if (FAILS.has(w.code)) out.push(`${v} ${w.at}: ${w.code} ${w.msg}`);
  }
  if (v1) {
    const { v2: _v2, ...plain } = v1;
    const one = play({ ...stock, act: plain });
    const two = play({ ...stock, act: { ...plain, v2: act } });
    const a = one.snaps, b = two.snaps;
    // an outcome v1 never had (a coin that no longer fits its slot, a socket found empty) is a failure here: the
    // stock figure must play as it did
    const tally = (ws: typeof one.warns) => ws.filter((w) => !FAILS.has(w.code)).map((w) => `${w.at}: ${w.code}`).sort();
    const was = tally(one.warns);
    for (const w of tally(two.warns)) {
      const i = was.indexOf(w);
      if (i >= 0) was.splice(i, 1);
      else out.push(`stock ${w} (v1 had none): ${two.warns.find((x) => `${x.at}: ${x.code}` === w)?.msg}`);
    }
    a.forEach((s, i) => {
      const t = b[i];
      const where = i === 0 ? 'setup' : `click ${i}`;
      if (!t) return out.push(`${where}: v2 has no such click`);
      const parts = new Set([...Object.keys(s.poses), ...Object.keys(t.poses)]);
      for (const p of parts) if (s.poses[p] !== t.poses[p]) out.push(`${where}: ${p} ends ${t.poses[p] ?? 'at rest'}, v1 ${s.poses[p] ?? 'at rest'}`);
      if (JSON.stringify(s.states) !== JSON.stringify(t.states)) out.push(`${where}: states ${JSON.stringify(t.states)}, v1 ${JSON.stringify(s.states)}`);
      if (s.words.join() !== t.words.join()) out.push(`${where}: world ${t.words.join(', ')}, v1 ${s.words.join(', ')}`);
      if (!SAYS_DIFFER[word] && s.says.join('|') !== t.says.join('|')) out.push(`${where}: says ${t.says.join('|')}, v1 ${s.says.join('|')}`);
    });
  }
  return out;
}

