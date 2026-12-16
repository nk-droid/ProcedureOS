import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import pos from '../eslint-plugin-pos/index.js';

/**
 * Self-tests for eslint.config.js layers (S01-AC-004, S01-DR-007) and eslint-plugin-pos rules.
 * Type-aware rules are disabled here so virtual file paths can be linted with the real config.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const eslint = new ESLint({ cwd: repoRoot, overrideConfig: [tseslint.configs.disableTypeChecked] });

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(repoRoot, filePath) });
  return (result?.messages ?? []).map((m) => m.ruleId ?? `fatal:${m.message}`);
}

describe('pure-package layer (S01-DR-007)', { timeout: 60_000 }, () => {
  const banned: [string, string][] = [
    ['Date.now()', 'export const t = Date.now();'],
    ['new Date()', 'export const t = new Date();'],
    ['Math.random', 'export const r = Math.random();'],
    ['performance.now', 'export const p = performance.now();'],
    ['process', "export const e = process.env['X'];"],
    ['fetch', "export const f = fetch('https://example.test');"],
    ['setTimeout', 'setTimeout(() => undefined, 1);'],
    ['setInterval', 'setInterval(() => undefined, 1);'],
    ['crypto.randomUUID', 'export const id = crypto.randomUUID();'],
    ['globalThis.crypto', 'export const c = globalThis.crypto;'],
    ['XMLHttpRequest', 'export const x = new XMLHttpRequest();'],
    ['require', "export const m = require('x');"],
    ['dynamic import()', "export const m = import('x');"],
  ];

  for (const pkg of ['contracts', 'pdl', 'compiler', 'runtime-core']) {
    it.each(banned)(`${pkg}: rejects %s`, async (_name, code) => {
      const ids = await ruleIds(code, `packages/${pkg}/src/fixture.ts`);
      expect(
        ids.some((id) => id === 'no-restricted-syntax' || id === 'no-restricted-globals'),
      ).toBe(true);
    });
  }

  it('allows deterministic Date construction from injected values', async () => {
    expect(
      await ruleIds(
        'export const d = (ms: number) => new Date(ms);',
        'packages/compiler/src/fixture.ts',
      ),
    ).toEqual([]);
  });

  it('does not apply purity rules to the control plane or to tests', async () => {
    expect(
      await ruleIds('export const t = Date.now();', 'apps/control-plane/src/kernel/fixture.ts'),
    ).toEqual([]);
    expect(
      await ruleIds('export const t = Date.now();', 'packages/compiler/src/fixture.test.ts'),
    ).toEqual([]);
  });
});

describe('pdl and compiler layer (S06-DR-034, S06-DR-073)', { timeout: 60_000 }, () => {
  const banned: [string, string, string][] = [
    ["eval('1')", "export const v: unknown = eval('1');", 'no-eval'],
    ['aliased eval', 'const e = eval;\nexport const v: unknown = e;', 'no-restricted-globals'],
    ['new Function', "export const f = new Function('return 1');", 'no-new-func'],
    ['Function()', "export const f = Function('return 1');", 'no-new-func'],
    ['aliased Function', 'const F = Function;\nexport const f = F;', 'no-restricted-globals'],
    ['Intl', "export const c = new Intl.Collator('en');", 'no-restricted-globals'],
    ['node:fs', "import { readFileSync } from 'node:fs';\nexport const r = readFileSync;", 'nri'],
    ['bare fs', "import { readFileSync } from 'fs';\nexport const r = readFileSync;", 'nri'],
    [
      'node:vm',
      "import { runInThisContext } from 'node:vm';\nexport const r = runInThisContext;",
      'nri',
    ],
    ['zod value import', "import { z } from 'zod';\nexport const s = z.string();", 'nri'],
  ];

  for (const pkg of ['pdl', 'compiler']) {
    it.each(banned)(`${pkg}: rejects %s`, async (_name, code, rule) => {
      const ids = await ruleIds(code, `packages/${pkg}/src/fixture.ts`);
      expect(ids).toContain(rule === 'nri' ? '@typescript-eslint/no-restricted-imports' : rule);
    });
  }

  it('allows zod type imports, and zod values only in the jitless zod modules', async () => {
    const typeOnly = "import type { ZodType } from 'zod';\nexport type T = ZodType;";
    expect(await ruleIds(typeOnly, 'packages/pdl/src/fixture.ts')).toEqual([]);
    const config = "import { z } from 'zod';\nz.config({ jitless: true });\nexport { z };";
    expect(await ruleIds(config, 'packages/pdl/src/common/zod.ts')).toEqual([]);
    expect(await ruleIds(config, 'packages/compiler/src/zod.ts')).toEqual([]);
    expect(
      await ruleIds(
        "import { readFileSync } from 'node:fs';\nexport const r = readFileSync;",
        'packages/pdl/src/common/zod.ts',
      ),
    ).toContain('@typescript-eslint/no-restricted-imports');
  });
});

describe('layer rules', { timeout: 60_000 }, () => {
  it('forge: asApp() only inside src/lib/gateway', async () => {
    const code = 'declare const api: { asApp(): unknown };\nexport const a = api.asApp();';
    expect(await ruleIds(code, 'apps/forge/src/resolvers/fixture.ts')).toContain(
      'no-restricted-syntax',
    );
    expect(await ruleIds(code, 'apps/forge/src/lib/gateway/fixture.ts')).toEqual([]);
  });

  it('contracts: event data schemas are linted, tests are not', async () => {
    const code = [
      "import { z } from 'zod';",
      "import { defineEvent } from '../events.js';",
      "export const E = defineEvent({ type: 'SourceImported', schemaVersion: 1, producer: 'S04', data: z.strictObject({ body: z.string() }) });",
    ].join('\n');
    const ids = await ruleIds(code, 'packages/contracts/src/sources/events.ts');
    expect(ids.filter((id) => id === 'pos/event-schema')).toHaveLength(2);
    expect(await ruleIds(code, 'packages/contracts/src/sources/events.test.ts')).not.toContain(
      'pos/event-schema',
    );
  });

  it('contracts and module contracts: strings and arrays are bounded', async () => {
    const code = "import { z } from 'zod';\nexport const S = z.strictObject({ name: z.string() });";
    for (const path of [
      'packages/contracts/src/fixture.ts',
      'apps/control-plane/src/modules/runtime/contracts/fixture.ts',
    ]) {
      expect(await ruleIds(code, path)).toContain('pos/zod-bounded-strings');
    }
    expect(await ruleIds(code, 'packages/contracts/src/fixture.test.ts')).not.toContain(
      'pos/zod-bounded-strings',
    );
  });

  it.each([
    ['eval', "export const v: unknown = eval('1');", 'no-eval'],
    ['new Function', "export const f = new Function('return 1');", 'no-new-func'],
    [
      'node:vm',
      "import vm from 'node:vm';\nexport const c = vm.createContext();",
      'no-restricted-imports',
    ],
    [
      'vm',
      "import { runInNewContext } from 'vm';\nexport const r = runInNewContext;",
      'no-restricted-imports',
    ],
    [
      'createRequire',
      "import { createRequire } from 'node:module';\nexport const r = createRequire('/');",
      'no-restricted-imports',
    ],
  ])('server: %s is banned (S02-DR-144)', async (_name, code, ruleId) => {
    for (const path of [
      'apps/control-plane/src/kernel/fixture.ts',
      'packages/kernel/src/fixture.ts',
      'packages/atlassian-gateway/src/fixture.ts',
    ]) {
      expect(await ruleIds(code, path)).toContain(ruleId);
    }
  });

  it('modules: JSON.parse is banned', async () => {
    expect(
      await ruleIds(
        "export const v: unknown = JSON.parse('{}');",
        'apps/control-plane/src/modules/runtime/fixture.ts',
      ),
    ).toContain('no-restricted-syntax');
  });

  it('module handlers and consumers: no external I/O (S02-DR-022)', async () => {
    const io = "import { request } from 'undici';\nexport const r = request;";
    for (const path of [
      'apps/control-plane/src/modules/runtime/commands/fixture.ts',
      'apps/control-plane/src/modules/integration/consumers/nested/fixture.ts',
    ]) {
      expect(await ruleIds(io, path)).toContain('pos/no-io-in-handlers');
    }
    const fetches = 'export const go = (u: string) => fetch(u);';
    expect(
      await ruleIds(fetches, 'apps/control-plane/src/modules/runtime/commands/fixture.ts'),
    ).toContain('pos/no-io-in-handlers');
    for (const path of [
      'apps/control-plane/src/modules/runtime/commands/fixture.test.ts',
      'apps/control-plane/src/modules/integration/jobs/fixture.ts',
    ]) {
      expect(await ruleIds(io, path)).not.toContain('pos/no-io-in-handlers');
    }
  });

  it('raw SQL fragments only in the kernel db layer (S02-DR-144)', async () => {
    const raw = "import { sql } from 'kysely';\nexport const f = (s: string) => sql.raw(s);";
    for (const path of [
      'packages/kernel/src/query/fixture.ts',
      'apps/control-plane/src/kernel/fixture.ts',
      'packages/extension-sdk/src/fixture.ts',
    ]) {
      expect(await ruleIds(raw, path)).toContain('pos/no-raw-sql');
    }
    expect(await ruleIds(raw, 'packages/kernel/src/db/fixture.ts')).not.toContain('pos/no-raw-sql');
  });

  it('modules: kysely value imports are banned, type imports allowed', async () => {
    const file = 'apps/control-plane/src/modules/runtime/fixture.ts';
    expect(await ruleIds("import { sql } from 'kysely';\nexport const s = sql;", file)).toContain(
      'pos/kysely-type-only',
    );
    expect(
      await ruleIds("import type { Kysely } from 'kysely';\nexport type K = Kysely<object>;", file),
    ).toEqual([]);
  });

  it('server: log messages must be literals', async () => {
    const file = 'apps/control-plane/src/kernel/fixture.ts';
    const bad =
      'declare const logger: { info(o: object, m: string): void };\ndeclare const id: string;\nlogger.info({}, `user ${id}`);';
    const good =
      "declare const logger: { info(o: object, m: string): void };\nlogger.info({ a: 1 }, 'fit.verified');";
    expect(await ruleIds(bad, file)).toContain('pos/log-literal-message');
    expect(await ruleIds(good, file)).toEqual([]);
  });

  it('console is banned outside tools', async () => {
    expect(
      await ruleIds("console.log('x');", 'apps/control-plane/src/kernel/fixture.ts'),
    ).toContain('no-console');
    expect(await ruleIds("console.log('x');", 'tools/dev/src/fixture.ts')).toEqual([]);
  });

  it('web: dangerouslySetInnerHTML is banned', async () => {
    const code = "export const C = () => <div dangerouslySetInnerHTML={{ __html: 'x' }} />;";
    expect(await ruleIds(code, 'apps/web/src/features/fixture.tsx')).toContain('react/no-danger');
  });

  it('Atlassian API URLs only in atlassian-gateway', async () => {
    const code = "export const u = 'https://api.atlassian.com/ex/jira';";
    expect(await ruleIds(code, 'apps/control-plane/src/kernel/fixture.ts')).toContain(
      'pos/no-atlassian-url',
    );
    expect(await ruleIds(code, 'packages/atlassian-gateway/src/fixture.ts')).toEqual([]);
  });
});

describe('eslint-plugin-pos rules (RuleTester)', () => {
  const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });

  it('log-literal-message', () => {
    tester.run('log-literal-message', pos.rules['log-literal-message'], {
      valid: [
        "logger.info({ a: 1 }, 'fit.verified');",
        "request.log.warn({}, 'fit.rejected');",
        "log.error('process.failed');",
        'other.info(`not a logger ${x}`);',
      ],
      invalid: [
        { code: 'logger.info({}, `x ${y}`);', errors: [{ messageId: 'literal' }] },
        { code: "logger.info({}, 'a' + b);", errors: [{ messageId: 'literal' }] },
        { code: 'this.logger.error(msg);', errors: [{ messageId: 'literal' }] },
      ],
    });
  });

  it('no-raw-sql', () => {
    tester.run('no-raw-sql', pos.rules['no-raw-sql'], {
      valid: [
        'sql`select 1`;',
        'db.selectFrom("t");',
        'other.raw(input);',
        "import { sql as q } from 'kysely';\nq`select 1`;",
        "import * as k from 'kysely';\nk.sql`select 1`;",
      ],
      invalid: [
        { code: 'sql.raw(input);', errors: [{ messageId: 'raw' }] },
        { code: 'sql.lit(input);', errors: [{ messageId: 'raw' }] },
        { code: "sql['raw'](input);", errors: [{ messageId: 'raw' }] },
        {
          code: "import { sql as q } from 'kysely';\nq.raw(input);",
          errors: [{ messageId: 'raw' }],
        },
        {
          code: "import * as k from 'kysely';\nk.sql.lit(input);",
          errors: [{ messageId: 'raw' }],
        },
        {
          code: "q.raw(input);\nimport { sql as q } from 'kysely';",
          errors: [{ messageId: 'raw' }],
        },
      ],
    });
  });

  it('no-io-in-handlers', () => {
    const module = (source: string) => ({ messageId: 'module', data: { source } });
    tester.run('no-io-in-handlers', pos.rules['no-io-in-handlers'], {
      valid: [
        "import { z } from 'zod';",
        "import type { JiraClient } from '@procedureos/atlassian-gateway';",
        "import { type Agent } from 'undici';",
        "export type { Dispatcher } from 'undici';",
        "import { gateway } from '@procedureos/atlassian-gateway-fixtures';",
        "const m = import('./local.js');",
        'const fetch = (u: string) => u;\nfetch("x");',
        'client.fetch(url);',
      ],
      invalid: [
        {
          code: "import { JiraClient } from '@procedureos/atlassian-gateway';",
          errors: [module('@procedureos/atlassian-gateway')],
        },
        {
          code: "import { issues } from '@procedureos/atlassian-gateway/jira';",
          errors: [module('@procedureos/atlassian-gateway/jira')],
        },
        { code: "import http from 'node:http';", errors: [module('node:http')] },
        { code: "import * as https from 'https';", errors: [module('https')] },
        { code: "import { request } from 'undici';", errors: [module('undici')] },
        {
          code: "import Anthropic from '@anthropic-ai/sdk';",
          errors: [module('@anthropic-ai/sdk')],
        },
        { code: "import OpenAI from 'openai';", errors: [module('openai')] },
        { code: "export { request } from 'undici';", errors: [module('undici')] },
        { code: "export * from 'node:net';", errors: [module('node:net')] },
        { code: "const h = await import('node:https');", errors: [module('node:https')] },
        { code: 'const u = await import(`undici`);', errors: [module('undici')] },
        { code: 'const m = await import(name);', errors: [{ messageId: 'dynamic' }] },
        { code: "const h = require('https');", errors: [module('https')] },
        {
          code: 'await fetch(url);',
          errors: [{ messageId: 'global', data: { name: 'fetch' } }],
        },
        {
          code: 'await globalThis.fetch(url);',
          errors: [{ messageId: 'global', data: { name: 'fetch' } }],
        },
        {
          code: 'const s = new WebSocket(url);',
          errors: [{ messageId: 'global', data: { name: 'WebSocket' } }],
        },
      ],
    });
  });

  it('no-atlassian-url', () => {
    tester.run('no-atlassian-url', pos.rules['no-atlassian-url'], {
      valid: [
        "const u = 'https://example.com';",
        "const j = 'https://forge.cdn.prod.atlassian-dev.net/x';",
      ],
      invalid: [
        { code: "const u = 'https://acme.atlassian.net/wiki';", errors: [{ messageId: 'url' }] },
        { code: 'const u = `https://api.atlassian.com/${p}`;', errors: [{ messageId: 'url' }] },
      ],
    });
  });

  it('event-schema', () => {
    const define = (data: string) =>
      `defineEvent({ type: 'X', schemaVersion: 1, producer: 'S02', data: ${data} });`;
    tester.run('event-schema', pos.rules['event-schema'], {
      valid: [
        define('z.strictObject({ runId: z.string().max(32), n: z.number() })'),
        define('z.object({ code: z.string().length(16).regex(/^[0-9a-f]+$/).optional() })'),
        define('z.strictObject({ ids: z.array(z.string().max(32)).max(10) })'),
        define('z.strictObject({ ref: anyId, kind: z.enum(["A"]) })'),
        define('base.extend({ count: z.number().int() })'),
        'z.strictObject({ body: z.string() });',
      ],
      invalid: [
        {
          code: define('z.strictObject({ body: z.string().max(10) })'),
          errors: [{ messageId: 'forbiddenField', data: { name: 'body' } }],
        },
        {
          code: define('z.object({ ref: z.strictObject({ "email": z.string().max(10) }) })'),
          errors: [{ messageId: 'forbiddenField', data: { name: 'email' } }],
        },
        {
          code: define('base.extend({ displayName: z.string().max(10) })'),
          errors: [{ messageId: 'forbiddenField', data: { name: 'displayName' } }],
        },
        {
          code: define('z.strictObject({ note: z.string() })'),
          errors: [{ messageId: 'unboundedString' }],
        },
        {
          code: define('z.strictObject({ note: z.string().max(513) })'),
          errors: [{ messageId: 'unboundedString' }],
        },
        {
          code: define('z.strictObject({ notes: z.array(z.string().min(1)).optional() })'),
          errors: [{ messageId: 'unboundedString' }],
        },
        {
          code: define('z.strictObject({ v: z.union([z.number(), z.string().max(n)]) })'),
          errors: [{ messageId: 'unboundedString' }],
        },
      ],
    });
  });

  it('zod-bounded-strings', () => {
    tester.run('zod-bounded-strings', pos.rules['zod-bounded-strings'], {
      valid: [
        'z.string().max(64);',
        'z.string().min(1).max(64).regex(/x/).optional();',
        'z.string().length(26);',
        'z.array(z.string().max(10)).max(5);',
        'z.array(item).min(1).length(3);',
        'z.record(z.string().max(64), z.number());',
        'zSafeText(500);',
        'other.string();',
      ],
      invalid: [
        { code: 'z.string();', errors: [{ messageId: 'unbounded', data: { factory: 'string' } }] },
        { code: 'z.string().min(1).regex(/x/);', errors: [{ messageId: 'unbounded' }] },
        {
          code: 'z.array(z.number()).nonempty();',
          errors: [{ messageId: 'unbounded', data: { factory: 'array' } }],
        },
        {
          code: 'z.record(z.string(), z.number());',
          errors: [{ messageId: 'unbounded', data: { factory: 'string' } }],
        },
        {
          code: 'z.array(z.string()).max(5);',
          errors: [{ messageId: 'unbounded', data: { factory: 'string' } }],
        },
      ],
    });
  });

  it('kysely-type-only', () => {
    tester.run('kysely-type-only', pos.rules['kysely-type-only'], {
      valid: [
        "import type { Kysely } from 'kysely';",
        "import { type Kysely } from 'kysely';",
        "import { x } from 'other';",
      ],
      invalid: [{ code: "import { sql } from 'kysely';", errors: [{ messageId: 'typeOnly' }] }],
    });
  });
});
