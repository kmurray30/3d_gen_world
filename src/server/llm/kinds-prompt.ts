/**
 * The kinds batch (design §1.1, §1.3): the part-kind questions the tagger leaves open, asked of the model.
 *
 *  - **Opening candidates**: yes or no on parts the old colour rule would have called openings (dark, thin and
 *    flush with a face of the part they sit on), which the kinds no longer do by colour: the toaster's slot
 *    plates are openings, the box of chocolates' sweets are not.
 *  - **Named parts with no kind**: which of the kinds a hand-named part the lexicon does not know is (`ream`,
 *    `cueball`, `pommel`), or none.
 *
 * Two passes and a tie-break on disagreements, as for props; agreed answers are reviewed before they go into
 * kinds.overrides.json (scripts/gen-props.ts --kinds).
 */
import { z } from 'zod';
import { getFigure } from '../../shared/figure/items';
import { AUTO_NAME, KIND_FAMILIES, PART_KINDS, boxSize, partKinds, restGeometry } from '../../shared/figure/kinds';

export interface KindQuestion {
  /** `word|part`, the answer's key. */
  id: string;
  word: string;
  part: string;
  q: 'opening' | 'kind';
  /** What the model is shown about the part. */
  about: string;
}

const luma = (hex: string | undefined): number => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
};

/** The questions for a word's figure. */
export function kindQuestions(word: string): KindQuestion[] {
  const fig = getFigure(word);
  if (!fig) return [];
  const g = restGeometry(fig);
  const kinds = partKinds(fig);
  const out: KindQuestion[] = [];
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  for (const p of fig.parts) {
    if (p.scale === 0 || p.only === 'paper' || kinds.has(p.name)) continue;
    const b = g.world.get(p.name)!;
    const s = boxSize(b);
    const sorted = [...s].sort((x, y) => x - y);
    const size = `${s.map(r3).join(' x ')} m`;
    // its host: its parent, else the biggest part whose box holds its centre
    let parent = p.parent ? byName.get(p.parent) : undefined;
    if (!parent) {
      const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      let most = 0;
      for (const q of fig.parts) {
        if (q === p || q.scale === 0) continue;
        const qb = g.world.get(q.name)!;
        const qs = boxSize(qb);
        const vol = qs[0] * qs[1] * qs[2];
        if (vol > most && [0, 1, 2].every((i) => c[i] >= qb.min[i] - 1e-3 && c[i] <= qb.max[i] + 1e-3)) {
          most = vol;
          parent = q;
        }
      }
    }
    const pb = parent ? g.world.get(parent.name) : undefined;
    // the old colour rule: dark, thin and flush with a face of the part it sits on (its top, or a side)
    const thin = [0, 1, 2].find((i) => s[i] === sorted[0])!;
    const flush = !!pb && (Math.abs(b.max[thin] - pb.max[thin]) <= 0.05 * Math.max(boxSize(pb)[thin], 1e-6) || Math.abs(b.min[thin] - pb.min[thin]) <= 0.05 * Math.max(boxSize(pb)[thin], 1e-6));
    if (pb && luma(p.color) < 0.3 && sorted[0] <= 0.35 * sorted[1] && flush) {
      out.push({ id: `${word}|${p.name}`, word, part: p.name, q: 'opening', about: `part "${p.name}" (${p.shape}, ${size}, colour ${p.color}) on "${parent!.name}"${kinds.get(parent!.name) ? ` (${kinds.get(parent!.name)!.kind})` : ''}` });
      continue;
    }
    if (!AUTO_NAME.test(p.name)) out.push({ id: `${word}|${p.name}`, word, part: p.name, q: 'kind', about: `part "${p.name}" (${p.shape}, ${size}${parent ? `, on "${parent.name}"` : ''})` });
  }
  return out;
}

export function kindsSystem(): string {
  return [
    'You label the parts of code-drawn 3D figures of things in a toy world, so an engine knows what each part is.',
    'Two kinds of question, each about one part of one thing:',
    '- "opening": is this part an opening into the thing (a slot, a hole, a pocket, the mouth of something you put things into), drawn as a dark patch? Answer "yes" or "no". Sweets in a box, spots, stripes, eyes, buttons and decorations are not openings.',
    '- "kind": which kind of part is it? Answer one kind from the list, or "none" when none fits.',
    'Kinds, by family:',
    ...Object.entries(KIND_FAMILIES).map(([fam, list]) => `  ${fam}: ${list.join(', ')}`),
    'Answer with one JSON object mapping each question id to its answer: {"<id>": "yes" | "no" | "<kind>" | "none", ...}, every id given.',
  ].join('\n');
}

export function kindsUser(qs: readonly KindQuestion[]): string {
  return [`${qs.length} questions:`, ...qs.map((q) => `- ${q.id} [${q.q}] the ${q.word}: ${q.about}`), '', 'Answer with the JSON object only.'].join('\n');
}

export function kindsTieBreakUser(items: ReadonlyArray<{ q: KindQuestion; a: string; b: string }>): string {
  return [
    `Two earlier answers disagreed on these ${items.length} questions. Decide each one (same JSON object format).`,
    ...items.map(({ q, a, b }) => `- ${q.id} [${q.q}] the ${q.word}: ${q.about}; answer A: ${a}, answer B: ${b}`),
    '',
    'Answer with the JSON object only.',
  ].join('\n');
}

const KINDS = new Set<string>(PART_KINDS);
const Answer = z.record(z.string(), z.string());

/** Parse answers: yes/no for openings, a kind or none for kinds; anything else is dropped. */
export function parseKinds(text: string, qs: readonly KindQuestion[]): Map<string, string> {
  const out = new Map<string, string>();
  let obj: Record<string, string> = {};
  try {
    const r = Answer.safeParse(JSON.parse(text));
    if (r.success) obj = r.data;
  } catch {
    return out;
  }
  for (const q of qs) {
    const v = obj[q.id]?.trim().toLowerCase();
    if (!v) continue;
    if (q.q === 'opening' ? v === 'yes' || v === 'no' : v === 'none' || KINDS.has(v)) out.set(q.id, v);
  }
  return out;
}
