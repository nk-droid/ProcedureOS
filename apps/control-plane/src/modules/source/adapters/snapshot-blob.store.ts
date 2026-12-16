import { gunzipSync, gzipSync } from 'node:zlib';
import { SHA256_PATTERN, sha256Of } from '@procedureos/contracts';
import { KernelError, KernelInvariantError } from '@procedureos/kernel';
import type {
  ObjectStore,
  SnapshotBlobRef,
  SnapshotBlobStore,
} from '../ports/snapshot-blob.port.js';

/**
 * Content-addressed snapshot blob storage (T04-007, S04-DR-011, S04-DR-014, NFR-SEC-004). Keys come
 * only from the server-side tenant ID, source ID and hash; bytes are gzip-compressed and written
 * with server-side encryption; reads re-verify the hash. Store failures are
 * `DEPENDENCY_UNAVAILABLE` (retryable); a hash mismatch is `INTERNAL_ERROR` and increments
 * `pos_source_blob_integrity_failures_total` through `integrityFailures`.
 */

const TENANT_ID = /^tnt_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SOURCE_ID = /^src_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** The key of a snapshot blob; throws on anything but a well-formed tenant, source and hash. */
export function snapshotBlobKey(ref: SnapshotBlobRef): string {
  if (
    !TENANT_ID.test(ref.tenantId) ||
    !SOURCE_ID.test(ref.sourceId) ||
    !SHA256_PATTERN.test(ref.sha256)
  ) {
    throw new KernelError('INTERNAL_ERROR', 'invalid snapshot blob reference');
  }
  return `t/${ref.tenantId}/sources/${ref.sourceId}/${ref.sha256.slice(7)}.${ref.kind}.json.gz`;
}

export type IntegrityCounter = { inc(labels: { readonly kind: SnapshotBlobRef['kind'] }): void };

export class ContentAddressedSnapshotStore implements SnapshotBlobStore {
  readonly #store: ObjectStore;
  readonly #integrityFailures: IntegrityCounter;

  constructor(store: ObjectStore, integrityFailures: IntegrityCounter) {
    this.#store = store;
    this.#integrityFailures = integrityFailures;
  }

  async #call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof KernelError || error instanceof KernelInvariantError) throw error;
      throw new KernelError('DEPENDENCY_UNAVAILABLE', 'snapshot object store unavailable', {
        cause: error,
      });
    }
  }

  async putIfAbsent(ref: SnapshotBlobRef, bytes: Uint8Array): Promise<string> {
    const key = snapshotBlobKey(ref);
    if (sha256Of(bytes) !== ref.sha256) {
      throw new KernelError('INTERNAL_ERROR', 'snapshot blob does not match its hash');
    }
    if ((await this.#call(() => this.#store.head(key))) !== undefined) return key;
    const compressed = gzipSync(bytes);
    await this.#call(() =>
      this.#store.put(key, compressed, {
        contentType: 'application/gzip',
        serverSideEncryption: true,
      }),
    );
    return key;
  }

  async get(ref: SnapshotBlobRef): Promise<Uint8Array> {
    const key = snapshotBlobKey(ref);
    const stored = await this.#call(() => this.#store.get(key));
    if (stored === undefined) throw new KernelError('NOT_FOUND', 'snapshot blob not found');
    let bytes: Uint8Array | undefined;
    try {
      bytes = new Uint8Array(gunzipSync(stored));
    } catch {
      bytes = undefined;
    }
    if (bytes === undefined || sha256Of(bytes) !== ref.sha256) {
      this.#integrityFailures.inc({ kind: ref.kind });
      throw new KernelError('INTERNAL_ERROR', 'snapshot blob failed its integrity check');
    }
    return bytes;
  }

  async delete(ref: SnapshotBlobRef): Promise<void> {
    const key = snapshotBlobKey(ref);
    await this.#call(() => this.#store.delete(key));
  }
}
