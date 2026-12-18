import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { Secret } from '../../src/config/secret.js';
import { AggregateLockRegistry } from '../../src/db/aggregate-locks.js';
import { moduleDb } from '../../src/db/module-db.js';
import { mapPgError } from '../../src/db/pg-errors.js';
import { TenantRepository } from '../../src/db/tenant-repository.js';
import { Database, withKernelTx } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { KernelError } from '../../src/errors/kernel-error.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { FixedClock } from '../../src/testing/clock.js';
import { repoRoot, startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-010: TenantRepository, aggregate locks and moduleDb (S02-DR-020/021/054, E-06). */
type Widget = {
  id: string;
  tenant_id: string;
  name: string;
  revision: number;
  updated_at: Date;
};

type Tables = { widgets: Widget };

let pg: TestPostgres;
let db: Database;
const ids = new UlidGenerator();
const clock = new FixedClock('2026-12-11T09:00:00.000Z');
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

const spec = (table: string) => ({
  aggregate: table.replace('public.', '').replace(/s$/, ''),
  table,
  columns: ['id', 'name', 'revision', 'updated_at'] as (keyof Widget)[],
});

const widgets = new TenantRepository<Widget>(spec('public.widgets'), clock);
/** Same shape with no RLS: only the repository's own predicate separates tenants. */
const bare = new TenantRepository<Widget>(spec('public.bare_widgets'), clock);

const inTenant = <T>(tenant: TenantId, fn: Parameters<Database['withTenantTx']>[2]) =>
  db.withTenantTx(ctx(tenant), {}, fn) as Promise<T>;

const TABLE = (name: string) => `
  CREATE TABLE public.${name} (
    id text PRIMARY KEY,
    tenant_id text NOT NULL,
    name text NOT NULL,
    revision int NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL
  );`;

beforeAll(async () => {
  pg = await startTestPostgres();
  const bootstrap = readFileSync(
    join(repoRoot(), 'apps/control-plane/migrations/0001_kernel_bootstrap.sql'),
    'utf8',
  );
  await pg.sql(`BEGIN;\n${bootstrap}\nCOMMIT;`, [], 'pos_migrator');
  await pg.sql(
    `${TABLE('widgets')}
     SELECT kernel.apply_tenant_rls('public.widgets');
     SELECT kernel.apply_mutable('public.widgets');
     ${TABLE('bare_widgets')}
     GRANT SELECT, INSERT, UPDATE ON public.bare_widgets TO pos_app;`,
    [],
    'pos_migrator',
  );
  db = new Database({
    POS_ROLE: 'api',
    POS_INSTANCE_ID: 'it',
    DATABASE_URL_APP: new Secret(pg.url('pos_app')),
    DATABASE_URL_KERNEL: new Secret(pg.url('pos_kernel')),
    DB_POOL_APP_MAX: 4,
    DB_POOL_KERNEL_MAX: 2,
    DB_SSL_MODE: 'disable',
  });
});

afterAll(async () => {
  await db.end();
  await pg.stop();
});

describe('TenantRepository.insert', () => {
  it('sets tenant_id from the transaction and updated_at from the clock', async () => {
    const id = ids.next('tnt');
    const row = await inTenant<Widget>(tenantA, (tx) => widgets.insert(tx, { id, name: 'gear' }));
    expect(row).toMatchObject({ id, tenant_id: tenantA, name: 'gear', revision: 1 });
    expect(row.updated_at.toISOString()).toBe('2026-12-11T09:00:00.000Z');
  });

  it('rejects a caller-supplied tenant_id and unknown or protected columns', async () => {
    const attempt = (values: Record<string, unknown>) =>
      inTenant(tenantA, (tx) => widgets.insert(tx, values as Partial<Widget>));
    await expect(attempt({ id: 'w-x', name: 'x', tenant_id: tenantB })).rejects.toMatchObject({
      invariant: 'repo.tenant_id_supplied',
    });
    await expect(attempt({ id: 'w-y', name: 'y', colour: 'red' })).rejects.toMatchObject({
      invariant: 'repo.unknown_column',
    });
    await expect(attempt({ id: 'w-z', name: 'z', revision: 7 })).rejects.toMatchObject({
      invariant: 'repo.protected_column',
    });
  });
});

describe('tenant isolation (S02-AC-021 part)', () => {
  it('returns null for another tenant’s row, with RLS and with the app predicate alone', async () => {
    for (const repo of [widgets, bare]) {
      const id = `${repo.aggregate}-b-${ids.next('cor')}`;
      await inTenant(tenantB, (tx) => repo.insert(tx, { id, name: 'b-only' }));
      await inTenant(tenantA, async (tx) => {
        expect(await repo.findById(tx, id)).toBeNull();
        expect(await repo.lockById(tx, id)).toBeNull();
        const page = await repo.pageByKeyset(tx, { limit: 200 });
        expect(page.rows.map((r) => r.tenant_id)).not.toContain(tenantB);
      });
      await inTenant(tenantB, async (tx) => {
        expect(await repo.findById(tx, id)).toMatchObject({ id, tenant_id: tenantB });
      });
    }
  });

  it('refuses transactions that are not bound to a tenant', async () => {
    await expect(withKernelTx(db, (tx) => widgets.findById(tx, 'any'))).rejects.toMatchObject({
      invariant: 'tx.no_tenant',
    });
  });
});

describe('TenantRepository.updateWithRevision', () => {
  const seed = async () => {
    const id = `w-${ids.next('cor')}`;
    await inTenant(tenantA, (tx) => widgets.insert(tx, { id, name: 'seed' }));
    return id;
  };

  it('throws KernelInvariantError when the row was not locked (E-06)', async () => {
    const id = await seed();
    const error: unknown = await inTenant(tenantA, (tx) =>
      widgets.updateWithRevision(tx, id, 1, { name: 'x' }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KernelInvariantError);
    expect(error).toMatchObject({ invariant: 'repo.update_unlocked' });
    expect(mapPgError(error).code).toBe('INTERNAL_ERROR');
  });

  it('does not carry locks across transactions', async () => {
    const id = await seed();
    await inTenant(tenantA, (tx) => widgets.lockById(tx, id));
    await expect(
      inTenant(tenantA, (tx) => widgets.updateWithRevision(tx, id, 1, { name: 'x' })),
    ).rejects.toMatchObject({ invariant: 'repo.update_unlocked' });
  });

  it('increments the revision and sets updated_at after a lock', async () => {
    const id = await seed();
    clock.set('2026-12-11T10:00:00.000Z');
    const row = await inTenant<Widget>(tenantA, async (tx) => {
      await widgets.lockById(tx, id);
      return widgets.updateWithRevision(tx, id, 1, { name: 'renamed' });
    });
    expect(row).toMatchObject({ id, name: 'renamed', revision: 2, tenant_id: tenantA });
    expect(row.updated_at.toISOString()).toBe('2026-12-11T10:00:00.000Z');
  });

  it('maps a stale revision to CONFLICT_STALE_REVISION and rejects protected columns', async () => {
    const id = await seed();
    await inTenant(tenantA, async (tx) => {
      await widgets.lockById(tx, id);
      const stale: unknown = await widgets
        .updateWithRevision(tx, id, 5, { name: 'late' })
        .catch((e: unknown) => e);
      expect(stale).toBeInstanceOf(KernelError);
      expect(stale).toMatchObject({ code: 'CONFLICT_STALE_REVISION', retryable: true });
      await expect(widgets.updateWithRevision(tx, id, 1, { revision: 9 })).rejects.toMatchObject({
        invariant: 'repo.protected_column',
      });
    });
  });
});

describe('TenantRepository.pageByKeyset', () => {
  it('pages by sort keys with the id tiebreaker in both directions', async () => {
    const tenant = ids.next('tnt');
    const names = ['delta', 'alpha', 'charlie', 'bravo', 'alpha'];
    await inTenant(tenant, async (tx) => {
      for (const [i, name] of names.entries())
        await widgets.insert(tx, { id: `p-${String(i)}`, name });
    });
    const collect = async (direction: 'asc' | 'desc') =>
      inTenant<string[]>(tenant, async (tx) => {
        const seen: string[] = [];
        let after: unknown[] | undefined;
        for (;;) {
          const page = await widgets.pageByKeyset(tx, {
            sortKeys: ['name'],
            direction,
            limit: 2,
            ...(after === undefined ? {} : { after }),
          });
          seen.push(...page.rows.map((r) => `${r.name}/${r.id}`));
          if (page.nextKey === null) return seen;
          after = page.nextKey;
        }
      });
    const ascending = ['alpha/p-1', 'alpha/p-4', 'bravo/p-3', 'charlie/p-2', 'delta/p-0'];
    expect(await collect('asc')).toEqual(ascending);
    expect(await collect('desc')).toEqual([...ascending].reverse());
  });

  it('rejects limits outside 1 to 201 and unknown sort keys', async () => {
    await inTenant(tenantA, async (tx) => {
      await expect(widgets.pageByKeyset(tx, { limit: 0 })).rejects.toMatchObject({
        invariant: 'repo.page_limit',
      });
      await expect(widgets.pageByKeyset(tx, { limit: 202 })).rejects.toMatchObject({
        invariant: 'repo.page_limit',
      });
      await expect(
        widgets.pageByKeyset(tx, { limit: 5, sortKeys: ['tenant_id'] }),
      ).rejects.toMatchObject({ invariant: 'repo.unknown_column' });
    });
  });
});

describe('AggregateLockRegistry', () => {
  it('locks registered aggregates and records the lock for updates', async () => {
    const registry = new AggregateLockRegistry();
    registry.register(widgets.aggregateLock);
    registry.register({ aggregate: 'bare_widget', table: 'public.bare_widgets' });
    expect(registry.names()).toEqual(['bare_widget', 'widget']);

    const id = `r-${ids.next('cor')}`;
    await inTenant(tenantA, (tx) => widgets.insert(tx, { id, name: 'locked' }));
    const row = await inTenant<Widget>(tenantA, async (tx) => {
      expect(await registry.lock(tx, 'widget', id)).toEqual({ revision: 1 });
      return widgets.updateWithRevision(tx, id, 1, { name: 'after lock' });
    });
    expect(row.revision).toBe(2);
  });

  it('returns null for another tenant and leaves the row unlocked', async () => {
    const registry = new AggregateLockRegistry();
    registry.register({ aggregate: 'bare_widget', table: 'public.bare_widgets' });
    const id = `r-${ids.next('cor')}`;
    await inTenant(tenantB, (tx) => bare.insert(tx, { id, name: 'b' }));
    await inTenant(tenantA, async (tx) => {
      expect(await registry.lock(tx, 'bare_widget', id)).toBeNull();
      await expect(bare.updateWithRevision(tx, id, 1, { name: 'x' })).rejects.toMatchObject({
        invariant: 'repo.update_unlocked',
      });
    });
  });

  it('rejects duplicate, malformed and unknown aggregate names', async () => {
    const registry = new AggregateLockRegistry();
    registry.register({ aggregate: 'widget', table: 'public.widgets' });
    expect(() => registry.register(widgets.aggregateLock)).toThrow(
      expect.objectContaining({ invariant: 'locks.duplicate_aggregate' }),
    );
    expect(() => registry.register({ aggregate: 'Widget', table: 'public.widgets' })).toThrow(
      expect.objectContaining({ invariant: 'locks.invalid_aggregate' }),
    );
    expect(() =>
      registry.register({ aggregate: 'evil', table: 'public.widgets; DROP TABLE x' }),
    ).toThrow(expect.objectContaining({ invariant: 'db.invalid_identifier' }));
    await expect(inTenant(tenantA, (tx) => registry.lock(tx, 'nope', 'id'))).rejects.toMatchObject({
      invariant: 'locks.unknown_aggregate',
    });
  });
});

describe('moduleDb', () => {
  it('runs typed queries inside the tenant transaction under RLS', async () => {
    const tenant = ids.next('tnt');
    const names = await inTenant<string[]>(tenant, async (tx) => {
      const kdb = moduleDb<Tables>(tx);
      await kdb
        .insertInto('widgets')
        .values({
          id: `k-${ids.next('cor')}`,
          tenant_id: tenant,
          name: 'kysely',
          revision: 1,
          updated_at: new Date(),
        })
        .execute();
      const rows = await kdb.selectFrom('widgets').select(['name', 'tenant_id']).execute();
      expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([tenant]));
      return rows.map((r) => r.name);
    });
    expect(names).toEqual(['kysely']);
  });

  it('cannot write another tenant’s rows (RLS WITH CHECK → security invariant)', async () => {
    const error: unknown = await inTenant(tenantA, (tx) =>
      moduleDb<Tables>(tx)
        .insertInto('widgets')
        .values({
          id: 'k-cross',
          tenant_id: tenantB,
          name: 'x',
          revision: 1,
          updated_at: new Date(),
        })
        .execute(),
    ).catch((e: unknown) => e);
    expect(mapPgError(error)).toMatchObject({
      code: 'INTERNAL_ERROR',
      invariant: 'pg.rls_violation',
      security: true,
    });
  });

  it('refuses transaction control from module code', async () => {
    await expect(
      inTenant(tenantA, (tx) =>
        moduleDb<Tables>(tx)
          .transaction()
          .execute(() => Promise.resolve()),
      ),
    ).rejects.toMatchObject({ invariant: 'module_db.transaction_control' });
  });

  it('fails on a finished transaction', async () => {
    const leaked: Tx[] = [];
    await inTenant(tenantA, (tx) => {
      leaked.push(tx);
      return Promise.resolve();
    });
    expect(leaked).toHaveLength(1);
    expect(() => leaked.map((tx) => moduleDb<Tables>(tx))).toThrow(
      expect.objectContaining({ invariant: 'tx.closed' }),
    );
  });
});
