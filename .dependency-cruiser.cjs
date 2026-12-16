// @ts-check
/**
 * Architecture rules (S01-DR-010..021, design §2.4). Zero violations allowed; no baseline file.
 * Rule names are stable IDs (R-DEP-nn) reported in CI output. Self-tests:
 * tools/dev/test/deps-rules.test.ts proves every rule fails on a violating fixture.
 */
const PURE = '^packages/(contracts|pdl|compiler|runtime-core)/src/';
const TESTS = ['\\.test\\.tsx?$', '/test/', '\\.contract\\.ts$'];
/** `@procedureos/kernel/testing` (S02 design §2.3): test support shipped from src, tests only. */
const KERNEL_TEST_KIT = '^packages/kernel/src/testing/';
/** `@procedureos/atlassian-gateway/testing` (S15 design §2.1, T15-011): fake transport, contract suite. */
const GATEWAY_TEST_KIT = '^packages/atlassian-gateway/src/testing/';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'R-DEP-01-module-isolation',
      comment: 'A module may import another module only through its index.ts (S00 §6 rule 1).',
      severity: 'error',
      from: { path: '^apps/control-plane/src/modules/([^/]+)/' },
      to: {
        path: '^apps/control-plane/src/modules/([^/]+)/',
        pathNot: [
          '^apps/control-plane/src/modules/$1/',
          '^apps/control-plane/src/modules/[^/]+/index\\.ts$',
        ],
      },
    },
    {
      name: 'R-DEP-02-no-circular',
      comment: 'No cycles between modules or packages, including type-only edges (S01-DR-012).',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'R-DEP-03a-pure-no-core',
      comment: 'Pure packages must not import Node built-ins (S01-DR-013).',
      severity: 'error',
      from: { path: PURE },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'R-DEP-03b-pure-npm-allowlist',
      comment:
        'Pure packages may import only zod, decimal.js, yaml, @noble/hashes, ulid (S01-DR-013).',
      severity: 'error',
      from: { path: PURE },
      to: {
        dependencyTypes: [
          'npm',
          'npm-dev',
          'npm-optional',
          'npm-peer',
          'npm-bundled',
          'npm-no-pkg',
          'npm-unknown',
        ],
        pathNot: ['node_modules/(zod|decimal\\.js|yaml|@noble/hashes|ulid)/'],
      },
    },
    {
      name: 'R-DEP-03c-pure-direction-contracts',
      comment:
        'contracts is the root of the pure graph: contracts ← pdl ← compiler, contracts ← runtime-core, pdl ← runtime-core (S01-DR-013).',
      severity: 'error',
      from: { path: '^packages/contracts/' },
      to: { path: '^packages/(pdl|compiler|runtime-core|kernel)/' },
    },
    {
      name: 'R-DEP-03c-pure-direction-pdl',
      severity: 'error',
      from: { path: '^packages/pdl/' },
      to: { path: '^packages/(compiler|runtime-core)/' },
    },
    {
      name: 'R-DEP-03c-pure-direction-compiler',
      severity: 'error',
      from: { path: '^packages/compiler/' },
      to: { path: '^packages/runtime-core/' },
    },
    {
      name: 'R-DEP-03c-pure-direction-runtime-core',
      comment:
        'runtime-core executes compiled plans as data; it may not import the compiler (S01-DR-013).',
      severity: 'error',
      from: { path: '^packages/runtime-core/' },
      to: { path: '^packages/compiler/' },
    },
    {
      name: 'R-DEP-03d-pure-no-impure-workspace',
      comment: 'Pure packages may import only each other among workspace code (S01-DR-013).',
      severity: 'error',
      from: { path: PURE },
      to: {
        path: '^(apps|tools|fixtures)/|^packages/',
        pathNot: ['^packages/(contracts|pdl|compiler|runtime-core)/'],
      },
    },
    {
      name: 'R-DEP-04-industry-isolation',
      comment: 'Core must not import the industry package (D-24, S01-DR-014).',
      severity: 'error',
      from: {
        pathNot: [
          '^packages/industry-manufacturing/',
          '^apps/control-plane/src/composition/industry\\.ts$',
          '^tools/(seed|acceptance)/',
          '^fixtures/',
        ],
      },
      to: { path: '^packages/industry-manufacturing/' },
    },
    {
      name: 'R-DEP-05-web-layering',
      comment: 'apps/web imports only contracts, pdl, ui-kit and @forge/bridge (S00 §6 rule 5).',
      severity: 'error',
      from: { path: '^apps/web/', pathNot: TESTS },
      to: {
        path: [
          '^packages/(kernel|compiler|runtime-core|atlassian-gateway|extension-sdk|industry-manufacturing|test-kit)/',
          '^apps/(control-plane|forge)/',
          'node_modules/@forge/api/',
        ],
      },
    },
    {
      name: 'R-DEP-06-forge-layering',
      comment: 'apps/forge holds no domain logic (S00 §6 rule 4, S01-DR-016).',
      severity: 'error',
      from: { path: '^apps/forge/' },
      to: {
        path: [
          '^packages/(kernel|pdl|compiler|runtime-core|industry-manufacturing|ui-kit|test-kit)/',
          '^apps/(control-plane|web)/src/',
        ],
      },
    },
    {
      name: 'R-DEP-07-kernel-layering',
      severity: 'error',
      from: { path: '^packages/kernel/' },
      to: {
        path: [
          '^apps/',
          '^packages/(pdl|compiler|runtime-core|atlassian-gateway|industry-manufacturing|ui-kit|extension-sdk)/',
        ],
      },
    },
    {
      name: 'R-DEP-07b-extension-sdk-contracts-only',
      severity: 'error',
      from: { path: '^packages/extension-sdk/' },
      to: { path: '^(apps|tools)/|^packages/', pathNot: ['^packages/(contracts|extension-sdk)/'] },
    },
    {
      name: 'R-DEP-08-db-access',
      comment:
        'pg, kysely and graphile-worker only in kernel, control-plane and tools (S01-DR-018).',
      severity: 'error',
      from: { pathNot: ['^packages/kernel/', '^apps/control-plane/src/', '^tools/'] },
      to: { path: 'node_modules/(pg|kysely|graphile-worker)/' },
    },
    {
      name: 'R-DEP-09-test-kit-tests-only',
      comment:
        'test-kit and Testcontainers only from tests, contract tests and tools (S01-DR-019).',
      severity: 'error',
      from: { pathNot: [...TESTS, '^tools/', '^packages/test-kit/', KERNEL_TEST_KIT] },
      to: { path: ['^packages/test-kit/', 'node_modules/(testcontainers|@testcontainers)/'] },
    },
    {
      name: 'R-DEP-09b-kernel-test-kit-tests-only',
      comment: 'The kernel test kit is imported only by tests, the test-kit and tools (DL-009).',
      severity: 'error',
      from: { pathNot: [...TESTS, '^tools/', '^packages/test-kit/', KERNEL_TEST_KIT] },
      to: { path: KERNEL_TEST_KIT },
    },
    {
      name: 'R-DEP-09c-gateway-test-kit-tests-only',
      comment: 'The gateway test kit is imported only by tests, the test-kit and tools (T15-011).',
      severity: 'error',
      from: { pathNot: [...TESTS, '^tools/', '^packages/test-kit/', GATEWAY_TEST_KIT] },
      to: { path: GATEWAY_TEST_KIT },
    },
    {
      name: 'R-DEP-09d-test-code-tests-only',
      comment:
        'Stubs, fakes and contract suites under test/ stay out of production code (T10-015).',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: TESTS },
      to: { path: ['^(apps|packages|tools)/[^/]+/test/', '\\.contract\\.ts$'] },
    },
    {
      name: 'R-DEP-10-not-to-dev-dep',
      comment: 'Production code must not import devDependencies (S01-DR-020).',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: [...TESTS, KERNEL_TEST_KIT] },
      to: { dependencyTypes: ['npm-dev'] },
    },
    {
      name: 'R-DEP-10b-no-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'R-DEP-10c-no-deprecated-core',
      severity: 'error',
      from: {},
      to: {
        dependencyTypes: ['core'],
        path: '^(node:)?(punycode|domain|constants|sys|_linklist|_stream_wrap|_stream_readable|_stream_writable)$',
      },
    },
    {
      name: 'R-DEP-11-boundary-registration',
      comment:
        'Fastify is used only under kernel/http; everything else registers via defineCommand/defineQuery (S01-DR-021).',
      severity: 'error',
      from: { pathNot: ['^apps/control-plane/src/kernel/http/'] },
      to: { path: 'node_modules/fastify/' },
    },
  ],
  options: {
    doNotFollow: { path: ['node_modules'] },
    exclude: { path: ['/dist/', '/coverage/', '^apps/forge/static/', '\\.turbo/', '\\.d\\.ts$'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.depcruise.json' },
    combinedDependencies: false,
    moduleSystems: ['es6', 'cjs'],
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      // Workspace packages resolve to source via a custom condition, so `deps` runs without a build.
      conditionNames: ['@procedureos/source', 'import', 'require', 'node', 'default'],
      mainFields: ['module', 'main', 'types', 'typings'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
    },
    reporterOptions: {
      dot: { collapsePattern: 'node_modules/(?:@[^/]+/[^/]+|[^/]+)' },
    },
  },
};
