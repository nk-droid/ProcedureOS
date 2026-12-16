import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Self-tests for .dependency-cruiser.cjs (IF-01 DoD, S01-AC-002/004/007): every R-DEP rule fails
 * on a violating fixture and the clean baseline passes. Runs the real depcruise CLI with the real
 * root config against temporary fixture trees.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
// The package's exports map hides package.json; use the workspace bin shim instead.
const depcruiseBin = join(repoRoot, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs');

type Files = Record<string, string>;
const tmpRoots: string[] = [];

const WORKSPACE = [
  'contracts',
  'pdl',
  'compiler',
  'runtime-core',
  'kernel',
  'extension-sdk',
  'atlassian-gateway',
  'ui-kit',
  'industry-manufacturing',
  'test-kit',
];
const NPM = [
  'lodash',
  'pg',
  'kysely',
  'graphile-worker',
  'fastify',
  'testcontainers',
  'zod',
  'left-pad',
];

function baseline(): Files {
  const files: Files = {
    'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module' }),
    'apps/web/package.json': JSON.stringify({
      name: '@procedureos/web',
      type: 'module',
      dependencies: { '@procedureos/contracts': 'workspace:*' },
      devDependencies: { 'left-pad': '1.0.0' },
    }),
    'packages/atlassian-gateway/package.json': JSON.stringify({
      name: '@procedureos/atlassian-gateway',
      type: 'module',
      exports: { '.': { '@procedureos/source': './src/index.ts' } },
      dependencies: { pg: '8.0.0' },
    }),
    // Clean code that exercises allowed edges.
    'apps/control-plane/src/modules/evidence/index.ts': 'export const evidence = 1;\n',
    'apps/control-plane/src/modules/evidence/db/repository.ts': 'export const repo = 1;\n',
    'apps/control-plane/src/modules/runtime/service.ts':
      "import { evidence } from '../evidence/index.js';\nexport const x = evidence;\n",
    'apps/control-plane/src/composition/industry.ts':
      "import { industry } from '@procedureos/industry-manufacturing';\nexport const i = industry;\n",
    'apps/control-plane/src/kernel/http/server.ts':
      "import f from 'fastify';\nexport const s = f;\n",
    'packages/compiler/src/ok.ts':
      "import { z } from 'zod';\nimport { pdl } from '@procedureos/pdl';\nexport const c = [z, pdl];\n",
    'packages/atlassian-gateway/src/x.test.ts':
      "import { kit } from '@procedureos/test-kit';\nexport const t = kit;\n",
    'packages/kernel/src/testing/db.ts':
      "import * as tc from 'testcontainers';\nexport const db = tc;\n",
  };
  for (const ws of WORKSPACE) {
    if (ws !== 'atlassian-gateway') {
      files[`packages/${ws}/package.json`] = JSON.stringify({
        name: `@procedureos/${ws}`,
        type: 'module',
        exports: { '.': { '@procedureos/source': './src/index.ts' } },
        ...(ws === 'kernel' ? { devDependencies: { testcontainers: '1.0.0' } } : {}),
      });
    }
    const exportName =
      ws === 'industry-manufacturing'
        ? 'industry'
        : ws === 'test-kit'
          ? 'kit'
          : ws.replace(/-./g, (m) => m[1]?.toUpperCase() ?? '');
    files[`packages/${ws}/src/index.ts`] = `export const ${exportName} = '${ws}';\n`;
  }
  for (const pkg of NPM) {
    files[`node_modules/${pkg}/package.json`] = JSON.stringify({
      name: pkg,
      version: '1.0.0',
      main: 'index.js',
    });
    files[`node_modules/${pkg}/index.js`] = 'module.exports = {};\n';
  }
  files['node_modules/@forge/api/package.json'] = JSON.stringify({
    name: '@forge/api',
    version: '1.0.0',
    main: 'index.js',
  });
  files['node_modules/@forge/api/index.js'] = 'module.exports = {};\n';
  return files;
}

function cruise(extra: Files): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'pos-deps-'));
  tmpRoots.push(dir);
  for (const [path, content] of Object.entries({ ...baseline(), ...extra })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  mkdirSync(join(dir, 'node_modules/@procedureos'), { recursive: true });
  for (const ws of WORKSPACE) {
    symlinkSync(join(dir, 'packages', ws), join(dir, 'node_modules/@procedureos', ws), 'dir');
  }
  mkdirSync(join(dir, 'types'));
  copyFileSync(join(repoRoot, 'tsconfig.base.json'), join(dir, 'tsconfig.base.json'));
  copyFileSync(join(repoRoot, 'tsconfig.depcruise.json'), join(dir, 'tsconfig.depcruise.json'));
  copyFileSync(join(repoRoot, 'types/pure-lib.d.ts'), join(dir, 'types/pure-lib.d.ts'));

  const run = spawnSync(
    process.execPath,
    [
      depcruiseBin,
      '--config',
      join(repoRoot, '.dependency-cruiser.cjs'),
      '--output-type',
      'json',
      'apps',
      'packages',
    ],
    { cwd: dir, encoding: 'utf8' },
  );
  if (run.stdout.trim() === '') throw new Error(`depcruise produced no output: ${run.stderr}`);
  const result = JSON.parse(run.stdout) as {
    summary: { violations: { rule: { name: string } }[] };
  };
  return [...new Set(result.summary.violations.map((v) => v.rule.name))].sort();
}

afterAll(() => {
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
});

const imp = (spec: string): string => `import * as m from '${spec}';\nexport const v = m;\n`;

describe('dependency rules', { timeout: 120_000 }, () => {
  it('clean baseline has zero violations', () => {
    expect(cruise({})).toEqual([]);
  });

  const cases: [rule: string, files: Files][] = [
    [
      'R-DEP-01-module-isolation',
      { 'apps/control-plane/src/modules/runtime/bad.ts': imp('../evidence/db/repository.js') },
    ],
    [
      'R-DEP-02-no-circular',
      {
        'packages/pdl/src/a.ts': "import type { B } from './b.js';\nexport type A = B | 1;\n",
        'packages/pdl/src/b.ts': "import type { A } from './a.js';\nexport type B = A | 2;\n",
      },
    ],
    ['R-DEP-03a-pure-no-core', { 'packages/compiler/src/bad.ts': imp('node:fs') }],
    ['R-DEP-03b-pure-npm-allowlist', { 'packages/compiler/src/bad.ts': imp('lodash') }],
    [
      'R-DEP-03c-pure-direction-contracts',
      { 'packages/contracts/src/bad.ts': imp('@procedureos/pdl') },
    ],
    ['R-DEP-03c-pure-direction-pdl', { 'packages/pdl/src/bad.ts': imp('@procedureos/compiler') }],
    [
      'R-DEP-03c-pure-direction-compiler',
      { 'packages/compiler/src/bad.ts': imp('@procedureos/runtime-core') },
    ],
    [
      'R-DEP-03c-pure-direction-runtime-core',
      { 'packages/runtime-core/src/bad.ts': imp('@procedureos/compiler') },
    ],
    [
      'R-DEP-03d-pure-no-impure-workspace',
      { 'packages/runtime-core/src/bad.ts': imp('@procedureos/atlassian-gateway') },
    ],
    [
      'R-DEP-04-industry-isolation',
      {
        'apps/control-plane/src/modules/runtime/bad.ts': imp('@procedureos/industry-manufacturing'),
      },
    ],
    // D-24: the context engine reads industry profiles as data only (T05-006).
    [
      'R-DEP-04-industry-isolation',
      {
        'apps/control-plane/src/modules/context/registry/bad.ts': imp(
          '@procedureos/industry-manufacturing',
        ),
      },
    ],
    ['R-DEP-05-web-layering', { 'apps/web/src/bad.ts': imp('@procedureos/compiler') }],
    ['R-DEP-06-forge-layering', { 'apps/forge/src/bad.ts': imp('@procedureos/runtime-core') }],
    ['R-DEP-07-kernel-layering', { 'packages/kernel/src/bad.ts': imp('@procedureos/ui-kit') }],
    [
      'R-DEP-07b-extension-sdk-contracts-only',
      { 'packages/extension-sdk/src/bad.ts': imp('@procedureos/test-kit') },
    ],
    ['R-DEP-08-db-access', { 'packages/atlassian-gateway/src/bad.ts': imp('pg') }],
    [
      'R-DEP-09-test-kit-tests-only',
      { 'packages/atlassian-gateway/src/bad.ts': imp('@procedureos/test-kit') },
    ],
    [
      'R-DEP-09b-kernel-test-kit-tests-only',
      { 'packages/kernel/src/bad.ts': imp('./testing/db.js') },
    ],
    ['R-DEP-09-test-kit-tests-only', { 'packages/kernel/src/bad.ts': imp('testcontainers') }],
    [
      'R-DEP-09c-gateway-test-kit-tests-only',
      {
        'packages/atlassian-gateway/src/testing/fake-transport.ts': 'export const fake = 1;\n',
        'packages/atlassian-gateway/src/bad.ts': imp('./testing/fake-transport.js'),
      },
    ],
    [
      'R-DEP-09d-test-code-tests-only',
      {
        'apps/control-plane/test/runtime/stubs/hold-query.stub.ts': 'export const stub = 1;\n',
        'apps/control-plane/src/modules/runtime/bad.ts': imp(
          '../../../test/runtime/stubs/hold-query.stub.js',
        ),
      },
    ],
    [
      'R-DEP-09d-test-code-tests-only',
      {
        'apps/control-plane/test/runtime/contract/hold-query.contract.ts': 'export const s = 1;\n',
        'apps/control-plane/src/main-api.ts': imp(
          '../test/runtime/contract/hold-query.contract.js',
        ),
      },
    ],
    ['R-DEP-10-not-to-dev-dep', { 'apps/web/src/bad.ts': imp('left-pad') }],
    [
      'R-DEP-10b-no-unresolvable',
      { 'apps/control-plane/src/kernel/bad.ts': imp('./does-not-exist.js') },
    ],
    ['R-DEP-10c-no-deprecated-core', { 'apps/control-plane/src/kernel/bad.ts': imp('punycode') }],
    [
      'R-DEP-11-boundary-registration',
      { 'apps/control-plane/src/modules/runtime/routes.ts': imp('fastify') },
    ],
  ];

  it.each(cases)('%s fails on a violating fixture', (rule, files) => {
    expect(cruise(files)).toContain(rule);
  });

  it('web importing @forge/api is a layering violation', () => {
    expect(cruise({ 'apps/web/src/bad.ts': imp('@forge/api') })).toContain('R-DEP-05-web-layering');
  });
});
