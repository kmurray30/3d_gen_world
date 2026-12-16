import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/server/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
    // anchors that should always resolve throw instead of warning (design §1.6)
    env: { ANCHORS_STRICT: '1' },
  },
});
