import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/server/**/*.test.ts'],
    environment: 'node',
    // the catalog-wide geometry tests (roads, held things, arm stance) take 5-20 s alone and far longer when the
    // machine is busy; a timeout here is a slow machine, not a bug
    testTimeout: 60000,
    // anchors that should always resolve throw instead of warning (design §1.6)
    env: { ANCHORS_STRICT: '1' },
  },
});
