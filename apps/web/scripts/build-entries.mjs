// Builds every Custom UI entry (S17-DR-001): one `vite build` per entry, each into its own Forge
// resource folder `apps/forge/static/<entry>/` (see vite.config.ts). Sequential, fail-fast.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENTRIES = ['workspace', 'issue-panel', 'macro', 'admin'];
const require = createRequire(import.meta.url);
const viteBin = join(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const cwd = fileURLToPath(new URL('..', import.meta.url));

for (const entry of ENTRIES) {
  console.log(`\n▶ building ${entry}`);
  const result = spawnSync(process.execPath, [viteBin, 'build'], {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, POS_WEB_ENTRY: entry },
  });
  if (result.status !== 0) {
    console.error(`build failed for entry ${entry}`);
    process.exit(result.status ?? 1);
  }
}
console.log(`\nBuilt ${String(ENTRIES.length)} Custom UI entries.`);
