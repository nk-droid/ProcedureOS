import { defineConfig } from 'vitest/config';

/** Component tests run in jsdom; `test/setup.ts` wires Testing Library cleanup. */
export default defineConfig({
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
  },
});
