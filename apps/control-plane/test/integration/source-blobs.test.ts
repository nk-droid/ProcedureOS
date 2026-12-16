import { gzipSync } from 'node:zlib';
import { sha256Of } from '@procedureos/contracts';
import type { TenantId, Tx } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase, TestPostgres } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ContentAddressedSnapshotStore,
  snapshotBlobKey,
} from '../../src/modules/source/adapters/snapshot-blob.store.js';
import { PgObjectStore } from '../../src/modules/source/infra/pg-object-store.js';
import type { SnapshotBlobRef } from '../../src/modules/source/ports/snapshot-blob.port.js';

/**
 * The Postgres object store behind the snapshot blob port (migration 0022, T04-007): blobs live in
 * the tenant's own transaction under forced RLS, keys carry their tenant, rows are insert-only, a
 * re-put is a no-op and a tampered body fails its integrity check.
 */
const ids = new UlidGenerator();
let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

async function provisionTenant(postgres: TestPostgres, cloudId: string): Promise<TenantId> {
  const [row] = await postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'CONFLUENCE', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:confluence::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

function inTenant<T>(tenantId: TenantId, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return tdb.db.withTenantTx(trustedContext({ tenantId }), {}, fn);
}

const failures: string[] = [];
const storeFor = (tx: Tx) =>
  new ContentAddressedSnapshotStore(new PgObjectStore(tx), {
    inc: ({ kind }) => failures.push(kind),
  });

function blob(tenantId: TenantId, text: string): { ref: SnapshotBlobRef; bytes: Uint8Array } {
  const bytes = new TextEncoder().encode(text);
  return {
    ref: { tenantId, sourceId: ids.next('src'), kind: 'raw', sha256: sha256Of(bytes) },
    bytes,
  };
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

const codeOf = async (run: () => Promise<unknown>) =>
  ((await errorOf(run)) as { code?: string }).code;

beforeAll(async () => {
  tdb = await createTestDatabase();
  tenantA = await provisionTenant(tdb.postgres, 'cloud-blobs-a');
  tenantB = await provisionTenant(tdb.postgres, 'cloud-blobs-b');
}, 120_000);

afterAll(async () => {
  await tdb.stop();
});

describe('source_blobs (0023)', () => {
  it('stores, reads back and ignores a re-put of the same content', async () => {
    const { ref, bytes } = blob(tenantA, 'SQ-1.1 Inspect the weld.');
    const key = await inTenant(tenantA, (tx) => storeFor(tx).putIfAbsent(ref, bytes));
    expect(key).toBe(snapshotBlobKey(ref));
    expect(await inTenant(tenantA, (tx) => storeFor(tx).putIfAbsent(ref, bytes))).toBe(key);
    const read = await inTenant(tenantA, (tx) => storeFor(tx).get(ref));
    expect([...read]).toEqual([...bytes]);
    const rows = await tdb.postgres.sql<{ n: string; content_type: string }>(
      `SELECT count(*) AS n, min(content_type) AS content_type FROM public.source_blobs
        WHERE object_key = $1`,
      [key],
    );
    expect(rows[0]).toEqual({ n: '1', content_type: 'application/gzip' });
  });

  it('keeps blobs to their tenant', async () => {
    const { ref, bytes } = blob(tenantA, 'tenant A only');
    await inTenant(tenantA, (tx) => storeFor(tx).putIfAbsent(ref, bytes));
    expect(await inTenant(tenantB, (tx) => new PgObjectStore(tx).head(snapshotBlobKey(ref)))).toBe(
      undefined,
    );
    expect(await codeOf(() => inTenant(tenantB, (tx) => storeFor(tx).get(ref)))).toBe('NOT_FOUND');
    // Tenant B cannot write under tenant A's prefix: RLS refuses the row.
    const foreign = { ...blob(tenantA, 'planted').ref };
    expect(
      await codeOf(() =>
        inTenant(tenantB, (tx) =>
          new PgObjectStore(tx).put(snapshotBlobKey(foreign), new Uint8Array([1]), {
            contentType: 'application/gzip',
            serverSideEncryption: true,
          }),
        ),
      ),
    ).toBe('42501');
  });

  it('leaves nothing behind when the transaction rolls back', async () => {
    const { ref, bytes } = blob(tenantA, 'rolled back');
    await errorOf(() =>
      inTenant(tenantA, async (tx) => {
        await storeFor(tx).putIfAbsent(ref, bytes);
        throw new Error('rollback');
      }),
    );
    expect(await inTenant(tenantA, (tx) => new PgObjectStore(tx).head(snapshotBlobKey(ref)))).toBe(
      undefined,
    );
  });

  it('fails the integrity check of a tampered body and counts it', async () => {
    const { ref } = blob(tenantA, 'the original text');
    const key = snapshotBlobKey(ref);
    const forged = gzipSync(new TextEncoder().encode('a different text'));
    await tdb.postgres.sql(
      `INSERT INTO public.source_blobs (tenant_id, object_key, content_type, size_bytes, bytes)
       VALUES ($1, $2, 'application/gzip', $3, $4)`,
      [tenantA, key, forged.byteLength, forged],
    );
    const before = failures.length;
    expect(await codeOf(() => inTenant(tenantA, (tx) => storeFor(tx).get(ref)))).toBe(
      'INTERNAL_ERROR',
    );
    expect(failures.slice(before)).toEqual(['raw']);
  });

  it('is insert-only for pos_app and the owner', async () => {
    const { ref, bytes } = blob(tenantA, 'immutable');
    const key = await inTenant(tenantA, (tx) => storeFor(tx).putIfAbsent(ref, bytes));
    const asApp = (text: string) =>
      tdb.postgres.sql(`SET app.tenant_id = '${tenantA}'; ${text}`, [], 'pos_app');
    expect(
      await codeOf(() => asApp(`UPDATE public.source_blobs SET content_type = 'text/plain'`)),
    ).toBe('42501');
    expect(await codeOf(() => asApp(`DELETE FROM public.source_blobs`))).toBe('42501');
    expect(
      await codeOf(() =>
        tdb.postgres.sql(`DELETE FROM public.source_blobs WHERE object_key = $1`, [key]),
      ),
    ).toBe('P0001');
    const refused = await errorOf(() => inTenant(tenantA, (tx) => storeFor(tx).delete(ref)));
    expect((refused as Error).name).toBe('KernelInvariantError');
  });

  it('checks the key prefix and the recorded size', async () => {
    const insert = (key: string, size: number) =>
      tdb.postgres.sql(
        `INSERT INTO public.source_blobs (tenant_id, object_key, content_type, size_bytes, bytes)
         VALUES ($1, $2, 'application/gzip', $3, '\\x0102')`,
        [tenantA, key, size],
      );
    expect(await codeOf(() => insert(`t/${tenantB}/sources/x.raw.json.gz`, 2))).toBe('23514');
    expect(await codeOf(() => insert(`t/${tenantA}/sources/../x.raw.json.gz`, 2))).toBe('23514');
    expect(await codeOf(() => insert(`t/${tenantA}/sources/y.raw.json.gz`, 3))).toBe('23514');
  });
});
