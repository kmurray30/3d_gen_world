/**
 * The MVP set's props on one sheet, for the owner's spot check (design §2.2 step 4): one compact row a word, with
 * its material, flags, size class, mass, unit, what it becomes, what it emits, and how sure the batch was (conf;
 * `rule` when the batch has no entry, `hand` when an override touches it). Structure words show their typed
 * structure's props on a second line. Corrections go into src/shared/props/props.overrides.json.
 *
 *   npx tsx scripts/props-sheet.ts            (the set)
 *   npx tsx scripts/props-sheet.ts --rules    (what the rules alone say, next to the merged answer's material)
 *   npx tsx scripts/props-sheet.ts toaster cheese#slice   (any keys)
 */
import fs from 'node:fs';
import path from 'node:path';
import '../src/shared/figure/catalog/index';
import { getFigure } from '../src/shared/figure/items';
import { genWords, overrideWords, propsOf } from '../src/shared/props/figureProps';
import { ruleProps } from '../src/shared/props/infer';
import type { Props } from '../src/shared/props/schema';
import { coerceParams, generate, type GenName } from '../src/shared/structure/index';
import { thingProps } from '../src/shared/structure/anchors';

interface SetEntry {
  word: string;
  structure?: { gen: string; params?: Record<string, unknown>; seed?: number };
}
const args = process.argv.slice(2);
const rules = args.includes('--rules');
const keys = args.filter((a) => !a.startsWith('--'));
const SET = JSON.parse(fs.readFileSync(path.resolve('scripts/mvp-set.json'), 'utf8')) as SetEntry[];
const entries: SetEntry[] = keys.length ? keys.map((word) => ({ word })) : SET;
const gen = new Set(genWords());
const hand = new Set(overrideWords());

const SHORT: Record<string, string> = {
  flammable: 'flam', meltable: 'melt', toastable: 'toast', edible: 'edib', drinkable: 'drink', conductive: 'cond', magnetic: 'magn', breakable: 'brk',
  liquid: 'liq', alive: 'alive', container: 'cont', openable: 'open', sittable: 'sit', holdable: 'hold', wearable: 'wear', rideable: 'ride', rollable: 'roll',
  floats: 'float', electric: 'elec', magnet: 'MAGNET', sharp: 'sharp', soft: 'soft', throwable: 'throw', climbable: 'climb', pourable: 'pour', hot: 'hot', cold: 'cold',
};
const mass = (kg: number | undefined) => (kg === undefined ? '-' : kg >= 100 ? kg.toFixed(0) : kg >= 1 ? kg.toFixed(1) : kg >= 0.01 ? kg.toFixed(3) : kg.toExponential(1));
const becomes = (p: Props) =>
  Object.entries(p.becomes ?? {})
    .map(([k, v]) => `${k}>${v}`)
    .join(' ') || '-';
const emits = (p: Props) => (p.emits ?? []).map((e) => `${e.event}${e.at}${e.when ? `?${e.when}` : ''}${e.temp !== undefined ? ` ${e.temp}C` : ''}${e.radius ? ` r${e.radius.v}${e.radius.u}` : ''}`).join('; ') || '-';
const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));

const head = ['word', 'mat', 'size', 'mass kg', 'unit', 'conf', 'flags', 'becomes', 'emits'];
const W = [28, 10, 6, 8, 7, 5, 58, 30, 30];
console.log(head.map((h, i) => pad(h, W[i])).join(' '));
console.log(W.map((n) => '-'.repeat(n)).join(' '));
const row = (word: string, p: Props, src: string, extra = '') =>
  console.log(
    [
      pad(word, W[0]),
      pad(p.mat + (p.parts ? '+' : ''), W[1]),
      pad(p.size, W[2]),
      pad(mass(p.mass), W[3]),
      pad(p.unit ?? '-', W[4]),
      pad(src, W[5]),
      pad(p.flags.map((f) => SHORT[f] ?? f).join(' '), W[6]),
      pad(becomes(p), W[7]),
      emits(p) + extra,
    ].join(' '),
  );
let n = 0;
for (const en of entries) {
  const p = propsOf(en.word);
  if (!p) {
    console.log(`${pad(en.word, W[0])} (no figure)`);
    continue;
  }
  const src = hand.has(en.word) ? 'hand' : gen.has(en.word) ? (p.conf ?? 1).toFixed(2) : 'rule';
  const parts = p.parts ? `   parts: ${Object.entries(p.parts).map(([k, v]) => `${k}=${v}`).join(' ')}` : '';
  row(en.word, p, src, parts);
  if (rules) {
    const fig = getFigure(en.word)!;
    const r = ruleProps(fig);
    console.log(`${pad('  (rules)', W[0])} ${pad(r.mat, W[1])} ${pad('', W[2])} ${pad('', W[3])} ${pad(r.unit ?? '-', W[4])} ${pad('', W[5])} ${r.flags.map((f) => SHORT[f] ?? f).join(' ')}`);
  }
  if (en.structure) {
    const s = generate(en.structure.gen, coerceParams(en.structure.gen as GenName, en.structure.params ?? {}), en.structure.seed ?? 7, () => null);
    if (s) row(`  typed: ${en.structure.gen}`, thingProps(s), 'rule');
  }
  n++;
}
console.log(`\n${n} words; flags: ${Object.entries(SHORT).map(([k, v]) => `${v}=${k}`).join(', ')}`);
console.log('conf: agreement of the batch passes (1 = both agreed on everything); rule = rules only; hand = an override applies. Mass + parts: a per-part material list follows.');
