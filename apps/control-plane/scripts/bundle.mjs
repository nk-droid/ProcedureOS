// Bundles the api, worker, migrate and ops entry points into single ESM files (S01 design §2.2).
import { build } from 'esbuild';

await build({
  entryPoints: {
    'main-api': 'src/main-api.ts',
    'main-worker': 'src/main-worker.ts',
    migrate: 'src/migrate.ts',
    'ops-cli': 'src/ops-cli.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  legalComments: 'linked',
  // CJS dependencies bundled into ESM need a require shim.
  banner: {
    js: "import { createRequire as __posCreateRequire } from 'node:module'; const require = __posCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
