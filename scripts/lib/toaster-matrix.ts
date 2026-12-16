/**
 * The toaster matrix (design §9): every MVP word goes into the stock toaster and into a re-themed one (mirrored,
 * every part renamed and reproportioned), through the shared verbs alone: `insert` puts it (or one unit of it) in
 * a free slot or turns it away, `toast` works the lever, and the kernel's heat decides what happens. Each word's
 * outcome is compared with the stored one (tests/unit/toaster-matrix.json); `npx tsx scripts/lib/toaster-matrix.ts
 * --write` stores them again after a deliberate change.
 */
import { writeFileSync } from 'node:fs';
import '../../src/shared/figure/catalog/index';
import { getFigure, withFigures } from '../../src/shared/figure/items';
import { mirroredFigure, renamedFigure, reproportioned } from '../../src/shared/figure/variants';
import { INSERT, TOAST } from '../../src/shared/program/library';
import { run, settle, thing, world } from '../../tests/unit/program-helpers';
import set from '../mvp-set.json';

export const MATRIX_TOASTERS = ['stock', 'rethemed'] as const;
export type MatrixToaster = (typeof MATRIX_TOASTERS)[number];

/** What happened to one word: turned away, or in (whole or one unit), what it is after a toasting, its states,
 *  and whether it hopped back out. */
export interface MatrixOutcome {
  in: 'no' | 'whole' | 'unit';
  word?: string;
  states?: string[];
  out?: boolean;
}

const STATES = ['toasted', 'burnt', 'melted', 'stuck', 'smouldering', 'broken', 'on_fire', 'knocked_out', 'burned', 'frozen'];

function rethemed(): ReturnType<typeof getFigure> {
  const stock = getFigure('toaster')!;
  const r = renamedFigure(reproportioned(mirroredFigure(stock), 7));
  return { ...r.fig, key: 'toaster' };
}

/** One word's outcome in one toaster. */
export function outcome(word: string, toaster: MatrixToaster): MatrixOutcome {
  const play = (): MatrixOutcome => {
    const fig = getFigure(word);
    if (!fig) return { in: 'no' };
    const e = world(thing('toaster_1', 'toaster', [0, 0, 0]), thing('item_1', word, [0, 0, 0.3 + Math.max(fig.halfD, 0.05)]));
    e.runProgram(INSERT, { self: 'toaster_1', item: 'item_1' });
    settle(e, 10);
    const inside = e.world.children('toaster_1').filter((c) => c.anchor?.startsWith('@slot'));
    if (!inside.length) return { in: 'no' };
    const it = inside[0];
    const how = it.id === 'item_1' ? 'whole' : 'unit';
    e.runProgram(TOAST, { self: 'toaster_1' });
    settle(e, 15);
    run(e, 1);
    const now = e.world.get(it.id);
    if (!now) return { in: how, word: '(gone)' };
    return { in: how, word: now.word, states: STATES.filter((k) => now.state[k] === true), out: now.parent !== 'toaster_1' };
  };
  return toaster === 'stock' ? play() : withFigures([rethemed()!], play);
}

export function matrix(): Record<string, Record<MatrixToaster, MatrixOutcome>> {
  const out: Record<string, Record<MatrixToaster, MatrixOutcome>> = {};
  for (const { word } of set as Array<{ word: string; structure?: unknown }>) {
    if (!getFigure(word)) continue;
    out[word] = { stock: outcome(word, 'stock'), rethemed: outcome(word, 'rethemed') };
  }
  return out;
}

if (process.argv[1]?.endsWith('toaster-matrix.ts')) {
  const m = matrix();
  if (process.argv.includes('--write')) {
    const lines = Object.entries(m).map(([w, v]) => `  ${JSON.stringify(w)}: ${JSON.stringify(v)}`);
    writeFileSync(new URL('../../tests/unit/toaster-matrix.json', import.meta.url), `{\n${lines.join(',\n')}\n}\n`);
  }
  for (const [w, v] of Object.entries(m)) if (v.stock.in !== 'no' || v.rethemed.in !== 'no') console.log(w.padEnd(24), JSON.stringify(v.stock), JSON.stringify(v.rethemed));
}
