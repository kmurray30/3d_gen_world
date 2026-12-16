/**
 * The toaster matrix (design §9): every MVP word into the stock and a re-themed toaster through the shared insert
 * and toast verbs, against the stored outcomes (scripts/lib/toaster-matrix.ts writes them after a deliberate
 * change). The same heat gives the same outcome on any toaster: bread toasts, a cheese slice melts, a sheet of
 * paper burns to ash, a laptop shorts out, and a magnet hops back out.
 */
import { describe, expect, it } from 'vitest';
import { matrix } from '../../scripts/lib/toaster-matrix';
import stored from './toaster-matrix.json';

describe('the toaster matrix (§9)', () => {
  it('every set word ends as stored, in the stock toaster and a re-themed one', () => {
    expect(matrix()).toEqual(stored);
  });

  it('the stored outcomes cover what the kernel must show', () => {
    const m = stored as Record<string, { stock: { in: string; word?: string; states?: string[]; out?: boolean } }>;
    expect(m['slice of bread'].stock).toMatchObject({ in: 'whole', word: 'toast', states: ['toasted'] });
    expect(m.cheese.stock).toMatchObject({ in: 'unit', states: ['melted', 'stuck', 'smouldering'] });
    expect(m.watermelon.stock.in).toBe('no');
    expect(Object.values(m).some((v) => v.stock.out)).toBe(true);
  });
});
