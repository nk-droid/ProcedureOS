import { defineConfig } from 'vitest/config';

// Process-level suites: spawn worker processes against a Testcontainers database (T02-037).
export default defineConfig({
  test: {
    include: ['test/process/**/*.test.ts'],
    testTimeout: 240_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
