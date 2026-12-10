import { defineConfig } from 'vitest/config';

// Unit tests only; integration suites (Testcontainers) run via vitest.integration.config.ts.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], passWithNoTests: true } });
