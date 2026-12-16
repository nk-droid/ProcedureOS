import type { TenantId } from '@procedureos/contracts';

/**
 * Snapshot body storage (S04 design §4.5, S04-DR-011, S04-DR-014). Bodies are stored
 * gzip-compressed under `t/{tenantId}/sources/{sourceId}/{sha256hex}.{raw|norm}.json.gz`: keys are
 * built here from the server-side tenant, source and content hash, never taken from a client.
 */

export type SnapshotBlobKind = 'raw' | 'norm';

export type SnapshotBlobRef = {
  readonly tenantId: TenantId;
  readonly sourceId: string;
  readonly kind: SnapshotBlobKind;
  /** `sha256:<hex>` of the uncompressed bytes: `rawHash` or `contentHash`. */
  readonly sha256: string;
};

export type SnapshotBlobStore = {
  /** Stores `bytes` unless an object already has the key; returns the key. A re-put is a no-op. */
  putIfAbsent(ref: SnapshotBlobRef, bytes: Uint8Array): Promise<string>;
  /** Reads and verifies the hash: a mismatch is `INTERNAL_ERROR` and counts an integrity failure. */
  get(ref: SnapshotBlobRef): Promise<Uint8Array>;
  delete(ref: SnapshotBlobRef): Promise<void>;
};

/**
 * The object store the blob store runs over: the shape of the shared kernel `ObjectStore` (IF-56,
 * P-04-06), so the kernel adapter can replace a local one without changes here. Objects are
 * written with server-side encryption; a missing object reads as `undefined`.
 */
export type ObjectStore = {
  head(key: string): Promise<{ readonly size: number } | undefined>;
  put(
    key: string,
    bytes: Uint8Array,
    options: { readonly contentType: string; readonly serverSideEncryption: true },
  ): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
};
