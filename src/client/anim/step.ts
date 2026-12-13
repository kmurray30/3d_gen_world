/**
 * Where Space goes in the animation viewer: the next (or previous) animation the filter wants, through every click
 * of every word, wrapping round. Kept apart from the viewer (no DOM, no WebGL) so it can be tested on its own.
 */

/** What the stepper needs to know about the words (by index) and the filter. */
export interface StepWorld {
  /** How many words there are. */
  size: number;
  /** How many click entries a word has. */
  clicks(i: number): number;
  /** Whether the filter wants a word at all: for one of its clicks' motion, or for its look. */
  matches(i: number): boolean;
  /** Whether the filter is about this click's motion vote. */
  clickWanted(i: number, c: number): boolean;
}

export interface Stop {
  idx: number;
  click: number;
}

/**
 * The next stop from word `idx`, click `click` in `dir`, or null when there is nowhere else to go (stay put).
 * - the clicks of this word after (before) this one that the filter wants;
 * - then the other words the filter wants, wrapping round: on the first (last) click it wants, or, for a word wanted
 *   for its look alone, on its first click in both directions (the look is the same on every click);
 * - then, with no other word, round this word again to a wanted click before (after) this one. A word wanted for its
 *   look alone is already where it should be: it stays.
 */
export function nextStop(w: StepWorld, idx: number, click: number, dir: 1 | -1): Stop | null {
  const n = w.clicks(idx);
  for (let c = click + dir; c >= 0 && c < n; c += dir) if (w.clickWanted(idx, c)) return { idx, click: c };
  for (let k = 1; k < w.size; k++) {
    const i = (((idx + dir * k) % w.size) + w.size) % w.size;
    if (!w.matches(i)) continue;
    const m = w.clicks(i);
    for (let j = 0; j < m; j++) {
      const c = dir > 0 ? j : m - 1 - j;
      if (w.clickWanted(i, c)) return { idx: i, click: c };
    }
    return { idx: i, click: 0 };
  }
  for (let c = dir > 0 ? 0 : n - 1; c >= 0 && c < n && c !== click; c += dir) if (w.clickWanted(idx, c)) return { idx, click: c };
  return null;
}
