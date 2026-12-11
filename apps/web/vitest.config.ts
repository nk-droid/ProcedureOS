import { defineConfig } from 'vitest/config';
import { precompiledMessages } from './vite-plugins/messages.js';

/**
 * Unit tests run from the package root; `vite.config.ts` roots builds at `entries/<entry>`. Tests
 * load the same precompiled (AST) messages as the bundle.
 */
export default defineConfig({
  plugins: [precompiledMessages()],
  test: {
    root: import.meta.dirname,
    include: ['src/**/*.test.{ts,tsx}', 'vite-plugins/**/*.test.ts'],
    environment: 'node',
  },
});
