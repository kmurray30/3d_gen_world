import { defineConfig } from 'vitest/config';

/** The catalog-wide sweeps: minutes each. `npm run test:fast` (FAST=1) skips them while working; `npm test` and CI
 *  run everything, so nothing ships without them. */
const SWEEPS = [
  'tests/unit/animated.test.ts',
  'tests/unit/held-poses.test.ts',
  'tests/unit/arm-stance.test.ts',
  'tests/unit/held-orientation.test.ts',
  'tests/unit/first-person-arms.test.ts',
];

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/server/**/*.test.ts'],
    exclude: ['**/node_modules/**', ...(process.env.FAST ? SWEEPS : [])],
    environment: 'node',
    // the catalog-wide geometry tests (roads, held things, arm stance) take 5-20 s alone and far longer when the
    // machine is busy; a timeout here is a slow machine, not a bug
    testTimeout: 60000,
    // anchors that should always resolve throw instead of warning (design §1.6)
    env: { ANCHORS_STRICT: '1' },
  },
});
