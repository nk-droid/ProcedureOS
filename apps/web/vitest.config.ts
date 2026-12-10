import { defineConfig } from 'vitest/config';

/** Unit tests run from the package root; `vite.config.ts` roots builds at `entries/<entry>`. */
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});
