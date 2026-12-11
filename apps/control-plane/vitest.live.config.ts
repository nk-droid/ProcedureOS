import { defineConfig } from 'vitest/config';

// Live suites against an Atlassian dev site; each skips unless POS_LIVE=1 (test/live/*.live.test.ts).
export default defineConfig({
  test: {
    include: ['test/live/**/*.live.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
