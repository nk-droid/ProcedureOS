import { defineConfig } from 'vitest/config';

// Property suites (10,000 runs) and the 200,000-node limits take seconds when the full gate
// runs every package in parallel, so the per-test budget is generous; tests assert behaviour,
// not speed, except where a bound is the requirement itself.
export default defineConfig({ test: { testTimeout: 60_000 } });
