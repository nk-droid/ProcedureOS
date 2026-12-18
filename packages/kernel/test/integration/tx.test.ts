import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantId, TrustedContext, Tx, UnboundContext } from '@procedureos/contracts';
import { Secret } from '../../src/config/secret.js';
import {
  Database,
  isLocked,
  markLocked,
  txClient,
  txContext,
  withKernelTx,
  withSavepoint,
} from '../../src/db/tx.js';
import type { PoolsConfig } from '../../src/db/pools.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { KernelError } from '../../src/errors/kernel-error.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-007: transaction helpers against PostgreSQL 16 (S02-DR-017, S02-DR-050, S02-DR-051). */
let pg: TestPostgres;
let db: Database;
const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');

const ctx = (tenantId: TenantId): TrustedContext => ({
  tenantId,
  workspace: 'LIVE',
  installationId: 'ins-1',
  cloudId: 'cloud-1',
  environment: 'development',
  principal: { type: 'USER', accountId: 'acc-1' },
  surface: 'UI_GLOBAL_PAGE',
  tokens: { user: true, app: false },
  correlationId: ids.next('cor'),
  locale: 'en',
  timezone: 'UTC',
  receivedAt: '2026-12-11T00:00:00.000Z' as TrustedContext['receivedAt'],
});

const lifecycle = (): UnboundContext => {
  const rest: Omit<TrustedContext, 'tenantId'> & { tenantId?: TenantId } = ctx(tenantA);
  delete rest.tenantId;
  return { ...rest, principal: { type: 'APP', reason: 'LIFECYCLE' }, surface: 'LIFECYCLE' };
};

const config = (overrides: Partial<PoolsConfig> = {}): PoolsConfig => ({
  POS_ROLE: 'api',
  POS_INSTANCE_ID: 'it',
  DATABASE_URL_APP: new Secret(pg.url('pos_app')),
  DATABASE_URL_KERNEL: new Secret(pg.url('pos_kernel')),
  DB_POOL_APP_MAX: 4,
  DB_POOL_KERNEL_MAX: 2,
  DB_SSL_MODE: 'disable',
  ...overrides,
});

const rows = async <T>(tx: Tx, text: string, params: unknown[] = []): Promise<T[]> =>
  (await txClient(tx).query(text, params)).rows as T[];

const notes = (tx: Tx) =>
  rows<{ note: string }>(tx, 'SELECT note FROM tx_probe ORDER BY id').then((r) =>
    r.map((x) => x.note),
  );

beforeAll(async () => {
  pg = await startTestPostgres();
  // Stand-in for a tenant table until the kernel helpers exist (T02-008).
  await pg.sql(
    `CREATE TABLE public.tx_probe (
       id serial PRIMARY KEY, tenant_id text NOT NULL, note text NOT NULL);
     ALTER TABLE tx_probe ENABLE ROW LEVEL SECURITY;
     ALTER TABLE tx_probe FORCE ROW LEVEL SECURITY;
     CREATE POLICY tenant_isolation ON tx_probe FOR ALL TO pos_app
       USING (tenant_id = current_setting('app.tenant_id', true))
       WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
     CREATE POLICY kernel_all ON tx_probe FOR ALL TO pos_kernel USING (true) WITH CHECK (true);
     GRANT SELECT, INSERT ON tx_probe TO pos_app, pos_kernel;
     GRANT USAGE ON SEQUENCE tx_probe_id_seq TO pos_app, pos_kernel;`,
    [],
    'pos_migrator',
  );
  db = new Database(config());
  for (const [tenant, note] of [
    [tenantA, 'a1'],
    [tenantB, 'b1'],
  ] as const) {
    await db.withTenantTx(ctx(tenant), {}, (tx) =>
      rows(tx, 'INSERT INTO tx_probe (tenant_id, note) VALUES ($1, $2)', [tenant, note]),
    );
  }
});

afterAll(async () => {
  await db.end();
  await pg.stop();
});

describe('withTenantTx', () => {
  it('sets tenant, correlation, principal and local timeouts', async () => {
    const c = ctx(tenantA);
    const [settings] = await db.withTenantTx(c, {}, (tx) =>
      rows(
        tx,
        `SELECT current_setting('app.tenant_id') AS tenant,
                current_setting('app.correlation_id') AS correlation,
                current_setting('app.principal') AS principal,
                current_setting('statement_timeout') AS statement,
                current_setting('lock_timeout') AS lock,
                current_setting('transaction_isolation') AS isolation,
                current_setting('application_name') AS app`,
      ),
    );
    expect(settings).toEqual({
      tenant: tenantA,
      correlation: c.correlationId,
      principal: 'acc-1',
      statement: '5s',
      lock: '2s',
      isolation: 'read committed',
      app: 'pos-api-it',
    });
  });

  it('honours isolation and timeout options', async () => {
    const [settings] = await db.withTenantTx(
      ctx(tenantA),
      { isolation: 'SERIALIZABLE', timeoutMs: 10_000 },
      (tx) =>
        rows(
          tx,
          `SELECT current_setting('transaction_isolation') AS isolation,
                  current_setting('statement_timeout') AS statement`,
        ),
    );
    expect(settings).toEqual({ isolation: 'serializable', statement: '10s' });
    await expect(db.withTenantTx(ctx(tenantA), { timeoutMs: 30_001 }, notes)).rejects.toThrow(
      KernelInvariantError,
    );
  });

  it('isolates tenants through RLS', async () => {
    expect(await db.withTenantTx(ctx(tenantA), {}, notes)).toEqual(['a1']);
    expect(await db.withTenantTx(ctx(tenantB), {}, notes)).toEqual(['b1']);
    await expect(
      db.withTenantTx(ctx(tenantB), {}, (tx) =>
        rows(tx, 'INSERT INTO tx_probe (tenant_id, note) VALUES ($1, $2)', [tenantA, 'x']),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('rolls back when the callback throws', async () => {
    await expect(
      db.withTenantTx(ctx(tenantA), {}, async (tx) => {
        await rows(tx, 'INSERT INTO tx_probe (tenant_id, note) VALUES ($1, $2)', [tenantA, 'gone']);
        throw new Error('handler failed');
      }),
    ).rejects.toThrow('handler failed');
    expect(await db.withTenantTx(ctx(tenantA), {}, notes)).toEqual(['a1']);
  });

  it('enforces the statement timeout', async () => {
    await expect(
      db.withTenantTx(ctx(tenantA), { timeoutMs: 50 }, (tx) => rows(tx, 'SELECT pg_sleep(1)')),
    ).rejects.toMatchObject({ code: '57014' });
  });

  it('retries serialization failures and deadlocks when asked', async () => {
    let calls = 0;
    const retried: number[] = [];
    const result = await db.withTenantTx(
      ctx(tenantA),
      { retries: 2, onRetry: (attempt) => retried.push(attempt) },
      async (tx) => {
        calls += 1;
        if (calls < 3) {
          const code = calls === 1 ? '40001' : '40P01';
          await rows(tx, `DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '${code}'; END $$`);
        }
        return 'done';
      },
    );
    expect(result).toBe('done');
    expect(retried).toEqual([1, 2]);
    await expect(
      db.withTenantTx(ctx(tenantA), {}, (tx) =>
        rows(tx, "DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '40001'; END $$"),
      ),
    ).rejects.toMatchObject({ code: '40001' });
  });

  it('closes the transaction handle when the helper returns', async () => {
    const leaked = await db.withTenantTx(ctx(tenantA), {}, (tx) => Promise.resolve(tx));
    expect(() => txClient(leaked)).toThrow(
      expect.objectContaining({ invariant: 'tx.closed' }) as Error,
    );
    expect(() => txClient({} as Tx)).toThrow(
      expect.objectContaining({ invariant: 'tx.unknown' }) as Error,
    );
  });
});

describe('withReadTx', () => {
  it('reads the tenant rows and rejects writes', async () => {
    expect(await db.withReadTx(ctx(tenantA), notes)).toEqual(['a1']);
    await expect(
      db.withReadTx(ctx(tenantA), (tx) =>
        rows(tx, 'INSERT INTO tx_probe (tenant_id, note) VALUES ($1, $2)', [tenantA, 'x']),
      ),
    ).rejects.toMatchObject({ code: '25006' });
  });

  it('ends when its signal aborts, giving the connection back while the callback still waits', async () => {
    const controller = new AbortController();
    const stuck = db.withReadTx(ctx(tenantA), () => new Promise<never>(() => undefined), {
      signal: controller.signal,
    });
    controller.abort(new Error('the caller stopped waiting'));
    await expect(stuck).rejects.toThrow('the caller stopped waiting');
    // Every connection of the pool (DB_POOL_APP_MAX: 4) serves again.
    const reads = await Promise.all([1, 2, 3, 4].map(() => db.withReadTx(ctx(tenantA), notes)));
    expect(reads).toEqual([['a1'], ['a1'], ['a1'], ['a1']]);
  });
});

describe('withUnboundTx', () => {
  it('binds the tenant for the rest of the transaction', async () => {
    const seen = await db.withUnboundTx(lifecycle(), async (utx) =>
      notes(await utx.bindTenant(tenantB)),
    );
    expect(seen).toEqual(['b1']);
  });

  it('hands the lifecycle handler an unbound handle on the same connection (T02-038)', async () => {
    const seen = await db.withUnboundTx(lifecycle(), async (utx) => {
      const before = await notes(utx.unbound);
      const after = await notes(await utx.bindTenant(tenantA));
      return { before, after, unboundAfter: await notes(utx.unbound) };
    });
    expect(seen).toEqual({ before: [], after: ['a1'], unboundAfter: ['a1'] });
  });

  it('allows bindTenant once, with a tenant ID', async () => {
    await expect(
      db.withUnboundTx(lifecycle(), async (utx) => {
        await utx.bindTenant(tenantA);
        await utx.bindTenant(tenantB);
      }),
    ).rejects.toMatchObject({ invariant: 'tx.bind_tenant_twice' });
    await expect(
      db.withUnboundTx(lifecycle(), (utx) => utx.bindTenant('tnt_bad')),
    ).rejects.toMatchObject({ invariant: 'tx.invalid_tenant_id' });
  });

  it('is lifecycle-only', async () => {
    const notLifecycle = { ...lifecycle(), surface: 'UI_ADMIN' } as unknown as UnboundContext;
    await expect(db.withUnboundTx(notLifecycle, () => Promise.resolve())).rejects.toMatchObject({
      invariant: 'tx.unbound_surface',
    });
  });
});

describe('withProvisioningTx', () => {
  const provisioning = (): Omit<TrustedContext, 'tenantId'> => {
    const rest: Omit<TrustedContext, 'tenantId'> & { tenantId?: TenantId } = ctx(tenantA);
    delete rest.tenantId;
    return rest;
  };

  it('sees no tenant rows until bound, then the bound tenant only', async () => {
    const seen = await db.withProvisioningTx(provisioning(), async (ptx) => {
      const before = await notes(ptx.unbound);
      const after = await notes(await ptx.bindTenant(tenantB));
      return { before, after, unboundAfter: await notes(ptx.unbound) };
    });
    expect(seen).toEqual({ before: [], after: ['b1'], unboundAfter: ['b1'] });
  });

  it('carries the request context, from any surface', async () => {
    const [settings] = await db.withProvisioningTx(provisioning(), (ptx) =>
      rows<{ correlation: string; principal: string; tenant: string }>(
        ptx.unbound,
        `SELECT current_setting('app.correlation_id') AS correlation,
                current_setting('app.principal') AS principal,
                current_setting('app.tenant_id') AS tenant`,
      ),
    );
    expect(settings).toMatchObject({ principal: 'acc-1', tenant: '' });
    expect(settings?.correlation).toMatch(/^cor_/);
  });

  it('allows bindTenant once', async () => {
    await expect(
      db.withProvisioningTx(provisioning(), async (ptx) => {
        await ptx.bindTenant(tenantA);
        await ptx.bindTenant(tenantB);
      }),
    ).rejects.toMatchObject({ invariant: 'tx.bind_tenant_twice' });
  });
});

describe('fail closed', () => {
  it('shows no rows when the tenant setting is empty or was never set', async () => {
    expect(await db.withTenantTx(ctx('' as TenantId), {}, notes)).toEqual([]);
    expect(await pg.sql('SELECT note FROM tx_probe', [], 'pos_app')).toEqual([]);
  });
});

describe('withSavepoint', () => {
  const insert = (tx: Tx, note: string) =>
    rows(tx, 'INSERT INTO tx_probe (tenant_id, note) VALUES ($1, $2)', [tenantA, note]);

  it('keeps released work and undoes failed work without ending the transaction', async () => {
    const outer = ctx(tenantA);
    const joined = { ...ctx(tenantA), principal: { type: 'APP', reason: 'LIFECYCLE' } as const };
    const seen: unknown[] = [];
    // The outer transaction rolls back at the end so the probe rows stay as other tests expect.
    await expect(
      db.withTenantTx(outer, {}, async (tx) => {
        seen.push(
          await withSavepoint(tx, joined, async (inner) => {
            markLocked(inner, 'probe', 'kept');
            await insert(inner, 'sp-kept');
            return txContext(inner);
          }),
        );
        await expect(
          withSavepoint(tx, joined, async (inner) => {
            await insert(inner, 'sp-undone');
            await rows(inner, 'SELECT 1 / 0');
          }),
        ).rejects.toMatchObject({ code: '22012' });
        seen.push(isLocked(tx, 'probe', 'kept'), txContext(tx), await notes(tx));
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(seen).toEqual([joined, true, outer, ['a1', 'sp-kept']]);
  });

  it('needs a transaction bound to the same tenant and closes its handle', async () => {
    await db.withTenantTx(ctx(tenantA), {}, async (tx) => {
      await expect(withSavepoint(tx, ctx(tenantB), () => Promise.resolve())).rejects.toThrow(
        expect.objectContaining({ invariant: 'tx.savepoint_tenant' }) as Error,
      );
      const leaked = await withSavepoint(tx, ctx(tenantA), (inner) => Promise.resolve(inner));
      expect(() => txClient(leaked)).toThrow(
        expect.objectContaining({ invariant: 'tx.closed' }) as Error,
      );
    });
  });
});

describe('withKernelTx', () => {
  it('reads across tenants through the kernel policy', async () => {
    expect(await withKernelTx(db, notes)).toEqual(['a1', 'b1']);
    const [who] = await withKernelTx(db, (tx) =>
      rows<{ user: string }>(tx, 'SELECT current_user AS user'),
    );
    expect(who).toEqual({ user: 'pos_kernel' });
  });
});

describe('pool exhaustion', () => {
  it('fails with DEPENDENCY_UNAVAILABLE after waiting at most 2 s', async () => {
    const small = new Database(config({ DB_POOL_APP_MAX: 1 }));
    let release: () => void = () => undefined;
    const held = small.withTenantTx(
      ctx(tenantA),
      {},
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const started = Date.now();
    try {
      await expect(small.withTenantTx(ctx(tenantA), {}, notes)).rejects.toSatisfy(
        (error: unknown) => error instanceof KernelError && error.code === 'DEPENDENCY_UNAVAILABLE',
      );
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      release();
      await held;
      await small.end();
    }
  });
});
