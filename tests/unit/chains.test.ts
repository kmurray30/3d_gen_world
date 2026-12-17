/**
 * Chains of actions (design "As built (chains, preconditions and agendas)"): each sentence of chains-cases.ts, with
 * the program a model would write for it in goal style, run on the engine and checked; then the agenda's saving,
 * digest and replay.
 */
import { describe, expect, it } from 'vitest';
import { digest } from '../../src/shared/engine/digest';
import { labEngine } from '../../src/shared/engine/lab';
import { replayOnto } from '../../src/shared/engine/log';
import { LIBRARY } from '../../src/shared/program/library';
import { CASES, play } from './chains-cases';

describe('chains: sentences run with implied steps', () => {
  for (const c of CASES) {
    it(c.text, () => {
      const { e, log } = play(c);
      try {
        c.check(e, log, expect);
      } catch (err) {
        if (process.env.CHAIN_DEBUG) console.log(JSON.stringify({ says: log.says, fails: log.fails, warns: log.warns, where: e.world.list().map((x) => `${x.id}<${x.parent ?? ''}${x.anchor ?? ''}`) }, null, 1));
        throw err;
      }
      const allow = new Set(c.allow ?? []);
      expect(log.warns.filter((w) => !allow.has(w.split(':')[0]))).toEqual([]);
    });
  }

  it('has fifty sentences', () => expect(CASES.length).toBeGreaterThanOrEqual(50));

  it('the agenda and clock are saved, loaded and in the digest', () => {
    const c = CASES.find((x) => x.text.startsWith('every 5 seconds'))!;
    const { e } = play({ ...c, run: 3 });
    const w = e.world.toWorld();
    expect(w.agenda?.length).toBe(1);
    expect(w.clock).toBeGreaterThan(720);
    const before = digest(e.world);
    const e2 = labEngine(w.entities, { programs: LIBRARY });
    e2.world.load(w);
    expect(e2.world.agenda[0].id).toBe('g1');
    expect(digest(e2.world)).toBe(before);
    e.world.agenda[0].runs++;
    expect(digest(e.world)).not.toBe(before);
  });

  for (const start of ['the woman whirls the sword; after', 'at sunset', 'every 5 seconds', 'stop barking', 'the man spawns a ball', 'the woman grabs the sword', 'the girl whirls the anvil, then']) {
    it(`a replay of the command log runs the same: ${start}`, () => {
      const c = CASES.find((x) => x.text.startsWith(start))!;
      const a = play(c, true);
      const log = a.e.log!;
      const b = replayOnto(labEngine(c.things, { programs: LIBRARY }), log);
      expect(b.tick).toBe(a.e.tick);
      expect(digest(b.world)).toBe(digest(a.e.world));
      expect(JSON.stringify(b.world.agenda)).toBe(JSON.stringify(a.e.world.agenda));
    });
  }
});
