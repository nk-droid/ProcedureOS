import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { Secret } from '../../src/config/secret.js';
import { mapPgError } from '../../src/db/pg-errors.js';
import { Database, txClient } from '../../src/db/tx.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { repoRoot, startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-010: S02-DR-032 mapping against the errors PostgreSQL 16 actually raises. */
let pg: TestPostgres;
let db: Database;
const ids = new UlidGenerator();
const tenant = ids.next('tnt');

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

const query = (tx: Tx, text: string, params: unknown[] = []) => txClient(tx).query(text, params);

/** The error a tenant transaction fails with, mapped. */
async function mappedFailure(fn: (tx: Tx) => Promise<unknown>, timeoutMs?: number) {
  const error: unknown = await db
    .withTenantTx(ctx(tenant), timeoutMs === undefined ? {} : { timeoutMs }, fn)
    .then(
      () => new Error('expected a failure'),
      (e: unknown) => e,
    );
  return mapPgError(error);
}

beforeAll(async () => {
  pg = await startTestPostgres();
  const bootstrap = readFileSync(
    join(repoRoot(), 'apps/control-plane/migrations/0001_kernel_bootstrap.sql'),
    'utf8',
  );
  await pg.sql(`BEGIN;\n${bootstrap}\nCOMMIT;`, [], 'pos_migrator');
  await pg.sql(
    `CREATE TABLE public.items (id text PRIMARY KEY, tenant_id text NOT NULL, v text);
     SELECT kernel.apply_tenant_rls('public.items');
     SELECT kernel.apply_mutable('public.items');
     CREATE TABLE public.facts (id text PRIMARY KEY, tenant_id text NOT NULL, v text);
     SELECT kernel.apply_tenant_rls('public.facts');
     SELECT kernel.apply_insert_only('public.facts');
     -- A stray grant: the immutability trigger is then the last line of defense.
     GRANT UPDATE ON public.facts TO pos_app;
     CREATE TABLE public.private_notes (id int);`,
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
  await db.withTenantTx(ctx(tenant), {}, async (tx) => {
    await query(tx, "INSERT INTO items (id, tenant_id, v) VALUES ('i1', $1, 'a')", [tenant]);
    await query(tx, "INSERT INTO facts (id, tenant_id, v) VALUES ('f1', $1, 'a')", [tenant]);
  });
});

afterAll(async () => {
  await db.end();
  await pg.stop();
});

describe('mapPgError on real PostgreSQL errors', () => {
  it('lock timeout (55P03) → DEPENDENCY_UNAVAILABLE', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = db.withTenantTx(ctx(tenant), {}, async (tx) => {
      await query(tx, "SELECT 1 FROM items WHERE id = 'i1' FOR UPDATE");
      locked();
      await held;
    });
    await isLocked;
    try {
      const mapped = await mappedFailure((tx) =>
        query(tx, "SELECT 1 FROM items WHERE id = 'i1' FOR UPDATE"),
      );
      expect(mapped).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', sqlstate: '55P03' });
    } finally {
      release();
      await holder;
    }
  });

  it('statement timeout (57014) → DEPENDENCY_UNAVAILABLE', async () => {
    const mapped = await mappedFailure((tx) => query(tx, 'SELECT pg_sleep(1)'), 50);
    expect(mapped).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', sqlstate: '57014' });
  });

  it('write in a read-only transaction (25006) → security invariant', async () => {
    const error: unknown = await db
      .withReadTx(ctx(tenant), (tx) => query(tx, "UPDATE items SET v = 'b' WHERE id = 'i1'"))
      .catch((e: unknown) => e);
    expect(mapPgError(error)).toEqual({
      code: 'INTERNAL_ERROR',
      sqlstate: '25006',
      invariant: 'pg.read_only_write',
      security: true,
    });
  });

  it('update of an insert-only row (P0001 POS_IMMUTABLE_ROW) → security invariant', async () => {
    const mapped = await mappedFailure((tx) =>
      query(tx, "UPDATE facts SET v = 'b' WHERE id = 'f1'"),
    );
    expect(mapped).toMatchObject({ invariant: 'pg.immutable_row', security: true });
  });

  it('missing grant (42501) → security invariant', async () => {
    const mapped = await mappedFailure((tx) => query(tx, 'SELECT * FROM private_notes'));
    expect(mapped).toMatchObject({
      code: 'INTERNAL_ERROR',
      invariant: 'pg.insufficient_privilege',
      security: true,
    });
  });

  it('RLS WITH CHECK violation (42501) → security invariant', async () => {
    const mapped = await mappedFailure((tx) =>
      query(tx, "INSERT INTO items (id, tenant_id) VALUES ('i9', $1)", [ids.next('tnt')]),
    );
    expect(mapped).toMatchObject({ invariant: 'pg.rls_violation', security: true });
  });

  it('unique violation (23505) → INTERNAL_ERROR unless the handler maps the constraint', async () => {
    const insert = (tx: Tx) =>
      query(tx, "INSERT INTO items (id, tenant_id) VALUES ('i1', $1)", [tenant]);
    expect(await mappedFailure(insert)).toMatchObject({
      code: 'INTERNAL_ERROR',
      sqlstate: '23505',
    });
    const error: unknown = await db.withTenantTx(ctx(tenant), {}, insert).catch((e: unknown) => e);
    expect(
      mapPgError(error, {
        uniqueViolation: (constraint) =>
          constraint === 'items_pkey' ? 'PRECONDITION_FAILED' : undefined,
      }).code,
    ).toBe('PRECONDITION_FAILED');
  });
});
