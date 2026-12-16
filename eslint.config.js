// @ts-check
/**
 * ESLint 9 flat config (S01-DR-006/007, design §2.3). Layers: base · pure · server · web · forge ·
 * tests · tools. Warnings fail CI (`--max-warnings 0`).
 */
import { builtinModules } from 'node:module';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import vitest from '@vitest/eslint-plugin';
import designSystem from '@atlaskit/eslint-plugin-design-system';
import globals from 'globals';
import pos from './tools/dev/eslint-plugin-pos/index.js';

const PURE = [
  'packages/contracts/src/**',
  'packages/pdl/src/**',
  'packages/compiler/src/**',
  'packages/runtime-core/src/**',
];
const TESTS = ['**/*.test.ts', '**/*.test.tsx', '**/test/**', '**/*.contract.ts'];

/** S01-DR-007: nondeterminism and I/O banned in pure packages. */
const PURE_SYNTAX = [
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
    message: 'Pure package: inject a Clock instead of Date.now() (S01-DR-007).',
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length=0]",
    message: 'Pure package: inject a Clock instead of new Date() (S01-DR-007).',
  },
  {
    selector: "MemberExpression[object.name='Math'][property.name='random']",
    message: 'Pure package: randomness must be injected (S01-DR-007).',
  },
  {
    selector: "MemberExpression[object.name='performance'][property.name='now']",
    message: 'Pure package: performance.now() is banned (S01-DR-007).',
  },
  {
    selector: "MemberExpression[object.name='globalThis'][property.name='crypto']",
    message: 'Pure package: globalThis.crypto is banned (S01-DR-007).',
  },
  {
    selector: "MemberExpression[object.name='crypto'][property.name='randomUUID']",
    message: 'Pure package: crypto.randomUUID() is banned; inject an IdGenerator (S01-DR-007).',
  },
  {
    selector: 'ImportExpression',
    message: 'Pure package: dynamic import() is banned (S01-DR-007).',
  },
  {
    selector: "CallExpression[callee.name='require']",
    message: 'Pure package: require() is banned (S01-DR-007).',
  },
];
const PURE_GLOBALS = [
  'process',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'require',
  'crypto',
  'performance',
  'window',
  'document',
  'localStorage',
  'sessionStorage',
  'navigator',
  'Buffer',
].map((name) => ({ name, message: `Pure package: \`${name}\` is banned (S01-DR-007).` }));

/** S06-DR-034/073: pdl and compiler never evaluate code and build for browsers. */
const PDL_COMPILER_SRC = ['packages/pdl/src/**', 'packages/compiler/src/**'];
const PDL_COMPILER_ZOD = ['packages/pdl/src/common/zod.ts', 'packages/compiler/src/zod.ts'];
const PDL_COMPILER_GLOBALS = [
  ...PURE_GLOBALS,
  ...['eval', 'Function', 'Intl'].map((name) => ({
    name,
    message: `pdl/compiler: \`${name}\` is banned (no code evaluation, deterministic output; S06-DR-034).`,
  })),
];
const NODE_BUILTINS = {
  paths: builtinModules
    .filter((name) => !name.startsWith('_'))
    .map((name) => ({
      name,
      message: 'pdl/compiler build for browsers: Node built-ins are banned (S06-DR-073).',
    })),
  patterns: [
    {
      group: ['node:*'],
      message: 'pdl/compiler build for browsers: Node built-ins are banned (S06-DR-073).',
    },
  ],
};
const JITLESS_ZOD = {
  name: 'zod',
  allowTypeImports: true,
  message: 'Import `z` from the package zod module, which configures jitless mode (S06-DR-034).',
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      'apps/forge/static/**',
      'types/**',
      'tools/dev/test/fixtures/**',
    ],
  },
  // base
  {
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    extends: [js.configs.recommended],
    plugins: { pos },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      // S02-DR-144: no code evaluation anywhere.
      'no-eval': 'error',
      'no-new-func': 'error',
      'pos/no-atlassian-url': 'error',
      // S02-DR-144: raw SQL fragments only inside the kernel's db layer.
      'pos/no-raw-sql': 'error',
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Interfaces are the convention for ports (S00 §19.4).
    files: [
      'apps/control-plane/src/kernel/**',
      'packages/kernel/src/**',
      'packages/extension-sdk/src/**',
      'packages/contracts/src/ports.ts',
      'packages/contracts/src/runtime/ports.ts',
    ],
    rules: { '@typescript-eslint/consistent-type-definitions': 'off' },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
  },
  // pure
  {
    files: PURE,
    ignores: TESTS,
    rules: {
      'no-restricted-syntax': ['error', ...PURE_SYNTAX],
      'no-restricted-globals': ['error', ...PURE_GLOBALS],
    },
  },
  // pdl and compiler: no code evaluation, browser-safe, jitless Zod (S06-DR-034, S06-DR-073)
  {
    files: PDL_COMPILER_SRC,
    ignores: TESTS,
    rules: {
      'no-restricted-globals': ['error', ...PDL_COMPILER_GLOBALS],
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { paths: [...NODE_BUILTINS.paths, JITLESS_ZOD], patterns: NODE_BUILTINS.patterns },
      ],
    },
  },
  {
    files: PDL_COMPILER_ZOD,
    rules: { '@typescript-eslint/no-restricted-imports': ['error', NODE_BUILTINS] },
  },
  // contract schemas (S02-DR-102, S02-DR-143)
  {
    files: ['packages/contracts/src/**/*.ts', 'apps/control-plane/src/modules/*/contracts/**/*.ts'],
    ignores: TESTS,
    rules: { 'pos/event-schema': 'error', 'pos/zod-bounded-strings': 'error' },
  },
  // server
  {
    files: ['apps/control-plane/**/*.ts', 'packages/kernel/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'pos/log-literal-message': 'error',
    },
  },
  {
    files: [
      'apps/control-plane/**/*.ts',
      'packages/kernel/**/*.ts',
      'packages/atlassian-gateway/**/*.ts',
    ],
    rules: {
      // S02-DR-144: no vm or dynamic require in server packages.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...['vm', 'node:vm'].map((name) => ({
              name,
              message: 'vm is banned in server packages (S02-DR-144).',
            })),
            ...['module', 'node:module'].map((name) => ({
              name,
              importNames: ['createRequire'],
              message: 'Dynamic require is banned in server packages (S02-DR-144).',
            })),
          ],
        },
      ],
    },
  },
  {
    files: ['apps/control-plane/src/modules/**/*.ts'],
    rules: {
      'pos/kysely-type-only': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='JSON'][callee.property.name='parse']",
          message:
            'Parse request data through the kernel secure parser / Zod schemas, not JSON.parse.',
        },
      ],
    },
  },
  // handlers and consumers run inside a transaction (S02-DR-022)
  {
    files: [
      'apps/control-plane/src/modules/*/commands/**/*.ts',
      'apps/control-plane/src/modules/*/consumers/**/*.ts',
    ],
    ignores: TESTS,
    rules: { 'pos/no-io-in-handlers': 'error' },
  },
  {
    files: ['packages/kernel/src/db/**'],
    rules: { 'pos/no-raw-sql': 'off' },
  },
  // web
  {
    files: ['apps/web/**/*.{ts,tsx}', 'packages/ui-kit/**/*.{ts,tsx}'],
    extends: [
      react.configs.flat.recommended,
      react.configs.flat['jsx-runtime'],
      reactHooks.configs.flat['recommended-latest'],
      jsxA11y.flatConfigs.recommended,
    ],
    settings: { react: { version: '18.3' } },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'react/no-danger': 'error',
    },
  },
  // ui-kit: design tokens only, no hard-coded colors or spacing (S17-DR-057)
  {
    files: ['packages/ui-kit/src/**/*.{ts,tsx}'],
    plugins: { '@atlaskit/design-system': designSystem },
    rules: { '@atlaskit/design-system/ensure-design-token-usage': 'error' },
  },
  // web: the bridge client is the only gateway to the control plane (S17-DR-003)
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/app/bridge/**', ...TESTS],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@forge/bridge',
              message:
                'Only apps/web/src/app/bridge/ may use @forge/bridge (S17-DR-003); call the control plane through posClient.',
            },
          ],
        },
      ],
    },
  },
  // web: user-facing text comes from the message catalog (S17-DR-062, S17-AC-034)
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: TESTS,
    rules: {
      'react/jsx-no-literals': ['error', { noStrings: true, ignoreProps: true }],
    },
  },
  // forge
  {
    files: ['apps/forge/**/*.ts'],
    ignores: ['apps/forge/src/lib/gateway/**'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='asApp']",
          message:
            'asApp() only inside src/lib/gateway/** (principal policy is centralized, D-10).',
        },
      ],
    },
  },
  // atlassian gateway may hold Atlassian URLs
  {
    files: ['packages/atlassian-gateway/src/**', 'apps/forge/src/lib/gateway/**'],
    rules: { 'pos/no-atlassian-url': 'off' },
  },
  // tests
  {
    files: TESTS,
    plugins: { vitest },
    languageOptions: { globals: { ...globals.node } },
    rules: {
      ...vitest.configs.recommended.rules,
      // RuleTester.run and fast-check's fc.assert assert internally.
      'vitest/expect-expect': [
        'error',
        { assertFunctionNames: ['expect', 'expectTypeOf', '*.run', 'fc.assert'] },
      ],
      '@typescript-eslint/no-non-null-assertion': 'off',
      'pos/no-atlassian-url': 'off',
    },
  },
  // tools and scripts
  {
    files: ['tools/**', '**/scripts/**'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },
);
