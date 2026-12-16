/**
 * The MVP set's clicks in v2 (design §8.2, §8.4 1c): every word with an act has its click programs in
 * src/shared/figure/set-acts.ts, the registry's figure runs them, and each passes the v2 validator (scripts/lib/
 * set-acts.ts): strict parse, a run on the stock figure and the five contract variants with no §4.4 code, and every
 * click ending as its v1 list ended. And the same clicks end the same way twice (determinism on the fixed step).
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { getFigure } from '../../src/shared/figure/items';
import { SET_ACTS } from '../../src/shared/figure/set-acts';
import { play, validate } from '../../scripts/lib/set-acts';
import set from '../../scripts/mvp-set.json';

const WORDS = (set as Array<{ word: string }>).map((x) => x.word);
const v1Of = (word: string) => {
  const { v2: _v2, ...v1 } = getFigure(word)!.act!;
  return v1;
};

describe("the set's click acts in v2 (§8.2)", () => {
  it('every set word with an act has its v2 programs, and the registry figure carries them', () => {
    const withAct = WORDS.filter((w) => getFigure(w)?.act);
    expect(withAct.filter((w) => !SET_ACTS[w])).toEqual([]);
    expect(Object.keys(SET_ACTS).filter((w) => !WORDS.includes(w))).toEqual([]);
    for (const w of withAct) expect(getFigure(w)!.act!.v2?.click.length, w).toBe(SET_ACTS[w].click.length);
    // 158 click lists, as 1c counted them
    expect(Object.values(SET_ACTS).reduce((n, a) => n + a.click.length, 0)).toBe(158);
  });

  it.each(Object.keys(SET_ACTS))('%s: parses, runs clean on six variants, and ends as v1 did', (word) => {
    const v1 = v1Of(word);
    const stock = { ...getFigure(word)!, act: v1 };
    expect(validate(word, stock, SET_ACTS[word], v1)).toEqual([]);
  });

  it('runs every click the same way twice', () => {
    for (const word of Object.keys(SET_ACTS)) {
      const fig = getFigure(word)!;
      expect(JSON.stringify(play(fig).snaps), word).toBe(JSON.stringify(play(fig).snaps));
    }
  });
});
