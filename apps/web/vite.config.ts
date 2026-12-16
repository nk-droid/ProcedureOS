import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { designTokens } from './vite-plugins/designTokens.js';
import { precompiledMessages, withoutRuntimeParser } from './vite-plugins/messages.js';

/**
 * One SPA, four Custom UI entry points (D-16, S17-DR-001). Each entry builds into its own Forge
 * resource folder `apps/forge/static/<entry>/` because Forge serves every resource from a separate
 * path, so chunks cannot be shared across entries. `pnpm build` runs one build per entry
 * (`scripts/build-entries.mjs`); `POS_WEB_ENTRY` selects the entry for `vite` and `build:entry`.
 * Relative asset URLs (Custom UI serves resources from a sub-path); no inline scripts or styles
 * (the served CSP has no 'unsafe-inline') [VERIFY: SPK-01 Q08].
 */
export const ENTRIES = ['workspace', 'issue-panel', 'macro', 'admin'] as const;
type Entry = (typeof ENTRIES)[number];

const isEntry = (value: string): value is Entry => (ENTRIES as readonly string[]).includes(value);

const requested = process.env['POS_WEB_ENTRY'] ?? 'workspace';
if (!isEntry(requested)) {
  throw new Error(`POS_WEB_ENTRY must be one of ${ENTRIES.join(', ')}; got ${requested}`);
}
const entry: Entry = requested;
const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(({ command }) => ({
  // The entry page loads `../../src/entries/<entry>.tsx`: in dev that path must be inside the root,
  // so the dev server roots at `apps/web` (open `/entries/<entry>/`); builds keep the entry folder
  // as root so the output stays `apps/forge/static/<entry>/index.html`.
  root: command === 'serve' ? here('.') : here(`./entries/${entry}`),
  server: { open: command === 'serve' ? `/entries/${entry}/` : false },
  base: './',
  plugins: [precompiledMessages(), designTokens(), react()],
  resolve: { alias: command === 'build' ? [withoutRuntimeParser()] : [] },
  build: {
    outDir: here(`../forge/static/${entry}`),
    emptyOutDir: true,
    sourcemap: true,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
  },
}));
