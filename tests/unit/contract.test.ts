/**
 * The contract test's vitest half (design §9; scripts/check-contract.ts runs the whole of it): every program fixture
 * bound and simulated with its §4.4 postconditions on the stock figures and the five variants, the fixtures no case
 * covers through the generic case, and clip coverage per rig on the MVP set. The set's lock and class contracts are
 * anchors.test.ts's.
 */
import { describe, expect, it } from 'vitest';
import { CASES, CONTRACT_VARIANTS, genericCase, runCase, setClipCoverage, uncovered } from '../../scripts/lib/contract';

describe('the contract: every program on the stock figures and five variants (§4.4)', () => {
  describe.each(CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    for (const v of CONTRACT_VARIANTS) {
      const todo = c.todo?.[v];
      if (todo) it.todo(`${v}: ${todo}`);
      else it(v, () => expect(runCase(c, v).failures).toEqual([]));
    }
  });

  it('runs every fixture no case covers through the generic case: it binds, ends and warns nothing §4.4 forbids', () => {
    for (const [name, prog] of uncovered()) {
      const c = genericCase(name, prog);
      expect('unbound' in c ? c.unbound : '', name).toBe('');
      if ('unbound' in c) continue;
      for (const v of CONTRACT_VARIANTS) expect(runCase(c, v).failures, `${c.name} [${v}]`).toEqual([]);
    }
  });

  // reaches the IK does not do yet play their declared fallback clip (engine/reach.ts), which §4.4 accepts and the
  // cases check; these are the contacts themselves
  it.todo('clap: the palms meet three times by IK (a reach with times above one plays the clap clip)');
  it.todo('handshake: the right hands meet by IK (a meet reach plays the wave clip)');
  it.todo("drink: the cup's rim is brought to the lips by IK (a bring reach plays the point clip)");

  it('knows its todos still fail (a todo that passes is dropped)', () => {
    for (const c of CASES) for (const v of CONTRACT_VARIANTS) if (c.todo?.[v]) expect(runCase(c, v).failures.length, `${c.name} [${v}]`).toBeGreaterThan(0);
  });
});

describe('clip coverage per rig on the MVP set', () => {
  it('has every reaction, gait, wing and program gesture clip each set figure needs, and each one moves', () => {
    expect(setClipCoverage()).toEqual([]);
  });
});
