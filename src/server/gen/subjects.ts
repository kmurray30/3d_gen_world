/**
 * Validation subjects (design §4.4 step 3): up to four things of the MVP set with the requester's `ProgramKey`,
 * sampled deterministically (the set's anchors are reviewed; the whole catalog after scale-out). The set's words
 * are the code-drawn figures of its lock file (src/shared/figure/anchors.lock.json).
 */
import LOCK from '../../shared/figure/anchors.lock.json';
import { getFigure } from '../../shared/figure/items';
import { labEngine, labThing, type LabRole } from '../../shared/engine/lab';
import { hash32 } from '../../shared/engine/math';
import { readSetOf, roleSig } from '../../shared/program/key';
import type { Engine } from '../../shared/engine/index';
import type { Program } from '../../shared/program/schema';

/** The MVP set's code-drawn words, in a fixed order. */
export const SET_WORDS: readonly string[] = Object.keys((LOCK as { figures: Record<string, unknown> }).figures)
  .filter((w) => !!getFigure(w))
  .sort();

let probe: Engine | null = null;
/** One engine holding every set word once (built on first use), to read their signatures from. */
function probeEngine(): Engine {
  probe ??= labEngine(SET_WORDS.map((w, i) => labThing(`s${i}`, w, [i * 4, 0, 0])));
  return probe;
}

/** Up to `max` set words whose signature on the program's read set equals the requester's `self` (§4.2), in an
 *  order fixed by the verb, so a verb's peers are the same every time. */
export function peersFor(prog: Program, self: LabRole, max = 4): LabRole[] {
  if (!getFigure(self.word)) return [];
  const rs = readSetOf(prog);
  const one = labEngine([labThing('req', self.word, [0, 0, 0], { scale: self.scale ?? 1 })]);
  const want = roleSig(one, one.world.get('req')!, rs);
  const e = probeEngine();
  const out: Array<{ word: string; h: number }> = [];
  SET_WORDS.forEach((w, i) => {
    if (w === self.word) return;
    if (roleSig(e, e.world.get(`s${i}`)!, rs) === want) out.push({ word: w, h: hash32('peers', prog.verb, w) });
  });
  return out
    .sort((a, b) => a.h - b.h)
    .slice(0, max)
    .map((p) => ({ word: p.word }));
}
