import { defineConfig } from 'vitest/config';

// Unit tests; integration suites (Testcontainers) run via vitest.integration.config.ts.
export default defineConfig({
  test: { exclude: ['**/node_modules/**', 'dist/**', 'test/integration/**'] },
});
