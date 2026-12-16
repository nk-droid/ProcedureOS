import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Secret, SystemClock, UlidGenerator } from '@procedureos/kernel';
import { Database } from '@procedureos/kernel';
import { createSeedInvoker } from './seed-demo.js';
import { loadSeedTool } from './seed-tool.js';

/**
 * `pnpm --filter @procedureos/control-plane seed:demo -- --accounts <file.json> [--profile P]`
 * [--dry-run]. The accounts file is the one `pnpm seed procedureos-plan --accounts` reads, plus
 * `tenantId` and `admin`: `{ "tenantId": "tnt_...", "admin": "<account>", "U1": "<account>", ... }`.
 * It reads `DATABASE_URL_APP` and `DATABASE_URL_KERNEL` (from `.env.local` or the shell) and
 * exits 0 when every step is done, 1 when one failed, 2 on usage.
 */
async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      accounts: { type: 'string' },
      profile: { type: 'string', default: 'COMPACT_3' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  if (values.accounts === undefined) {
    console.error(
      'usage: seed:demo -- --accounts <file.json> [--profile COMPACT_3|FULL_8] [--dry-run]',
    );
    return 2;
  }
  const accounts = JSON.parse(readFileSync(values.accounts, 'utf8')) as Record<string, string>;
  const { tenantId, ...people } = accounts;
  if (tenantId === undefined) {
    console.error('the accounts file needs "tenantId"');
    return 2;
  }
  const tool = await loadSeedTool();
  const plan = tool.buildPlan(tool.files, { profile: values.profile, accounts: people });
  if (plan.unbound.length > 0) {
    console.error(`no account for: ${plan.unbound.join(', ')} (add them to the accounts file)`);
    return 2;
  }
  if (values['dry-run']) {
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }
  const app = process.env['DATABASE_URL_APP'];
  const kernel = process.env['DATABASE_URL_KERNEL'];
  if (app === undefined || kernel === undefined) {
    console.error('set DATABASE_URL_APP and DATABASE_URL_KERNEL');
    return 2;
  }
  const db = new Database({
    POS_ROLE: 'api',
    POS_INSTANCE_ID: 'seed-demo',
    DATABASE_URL_APP: new Secret(app),
    DATABASE_URL_KERNEL: new Secret(kernel),
    DB_POOL_APP_MAX: 2,
    DB_POOL_KERNEL_MAX: 2,
    DB_SSL_MODE: (process.env['DB_SSL_MODE'] as 'disable' | undefined) ?? 'disable',
  });
  try {
    const invoker = await createSeedInvoker(
      { db, clock: new SystemClock(), ids: new UlidGenerator() },
      tenantId,
    );
    const results = await tool.runPlan(plan, invoker);
    for (const r of results) {
      console.log(`${r.status.padEnd(7)} ${r.id}${r.detail === undefined ? '' : `  ${r.detail}`}`);
    }
    return results.every((r) => r.status === 'DONE') ? 0 : 1;
  } finally {
    await db.end();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
