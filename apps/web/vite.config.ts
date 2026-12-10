import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * One SPA, multiple Custom UI entry points (D-16). Each entry builds into the Forge resource
 * folder `apps/forge/static/<entry>/` with relative asset URLs (Custom UI serves resources from a
 * sub-path) and no inline scripts (Forge CSP) [VERIFY: SPK-01 Q08].
 * S01 ships `workspace`; S17 adds issue-panel, macro and admin.
 */
const entry = process.env['POS_WEB_ENTRY'] ?? 'workspace';
const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here(`./entries/${entry}`),
  base: './',
  plugins: [react()],
  build: {
    outDir: here(`../forge/static/${entry}`),
    emptyOutDir: true,
    sourcemap: true,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
});
