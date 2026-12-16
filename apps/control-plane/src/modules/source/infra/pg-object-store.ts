import type { Tx } from '@procedureos/contracts';
import { KernelError, KernelInvariantError, moduleDb } from '@procedureos/kernel';
import type { ObjectStore } from '../ports/snapshot-blob.port.js';
import type { SourceDatabase } from './schema.js';

const OBJECT_KEY = /^t\/(tnt_[0-7][0-9A-HJKMNP-TV-Z]{25})\/[A-Za-z0-9_./-]{1,990}$/;

/** The tenant a key belongs to; keys are always `t/{tenantId}/…` (S04 design §6). */
function tenantOf(key: string): string {
  const tenant = OBJECT_KEY.exec(key)?.[1];
  if (tenant === undefined || key.includes('..')) {
    throw new KernelError('INTERNAL_ERROR', 'invalid object key');
  }
  return tenant;
}

/**
 * The module's {@link ObjectStore} over `source_blobs` (migration 0022), bound to one transaction:
 * blobs are written and read in the command's or query's own tenant transaction, so RLS scopes
 * them and a rolled-back import leaves no orphan. Stands in for the shared kernel object store
 * (IF-56) until it lands; at-rest encryption is the database's (D-21). Rows are insert-only: a
 * re-put of a key is a no-op, and deletion belongs to the privileged orphan collector (T04-028).
 */
export class PgObjectStore implements ObjectStore {
  readonly #tx: Tx;

  constructor(tx: Tx) {
    this.#tx = tx;
  }

  async head(key: string): Promise<{ readonly size: number } | undefined> {
    const row = await moduleDb<SourceDatabase>(this.#tx)
      .selectFrom('source_blobs')
      .select('size_bytes')
      .where('tenant_id', '=', tenantOf(key))
      .where('object_key', '=', key)
      .executeTakeFirst();
    return row === undefined ? undefined : { size: row.size_bytes };
  }

  async put(
    key: string,
    bytes: Uint8Array,
    options: { readonly contentType: string; readonly serverSideEncryption: true },
  ): Promise<void> {
    await moduleDb<SourceDatabase>(this.#tx)
      .insertInto('source_blobs')
      .values({
        tenant_id: tenantOf(key),
        object_key: key,
        content_type: options.contentType,
        size_bytes: bytes.byteLength,
        bytes,
      })
      .onConflict((conflict) => conflict.columns(['tenant_id', 'object_key']).doNothing())
      .execute();
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const row = await moduleDb<SourceDatabase>(this.#tx)
      .selectFrom('source_blobs')
      .select('bytes')
      .where('tenant_id', '=', tenantOf(key))
      .where('object_key', '=', key)
      .executeTakeFirst();
    return row === undefined ? undefined : new Uint8Array(row.bytes);
  }

  delete(key: string): Promise<void> {
    tenantOf(key);
    return Promise.reject(
      new KernelInvariantError(
        'source.blob_insert_only',
        'source blobs are insert-only; orphans are collected by a privileged job',
      ),
    );
  }
}
