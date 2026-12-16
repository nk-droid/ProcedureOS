import { gzipSync } from 'node:zlib';
import { sha256Of } from '@procedureos/contracts';
import type { TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { ObjectStore, SnapshotBlobRef } from '../ports/snapshot-blob.port.js';
import { ContentAddressedSnapshotStore, snapshotBlobKey } from './snapshot-blob.store.js';

/** T04-007: content-addressed snapshot blobs (S04-DR-011, S04-DR-014). */

const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const SOURCE = 'src_01JF0000000000000000000000';
const body = new TextEncoder().encode('{"type":"doc","version":1,"content":[]}');
const ref: SnapshotBlobRef = {
  tenantId: TENANT,
  sourceId: SOURCE,
  kind: 'raw',
  sha256: sha256Of(body),
};

class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly puts: { key: string; serverSideEncryption: boolean }[] = [];
  down = false;

  #check() {
    if (this.down) return Promise.reject(new Error('connect ECONNREFUSED'));
    return Promise.resolve();
  }

  async head(key: string) {
    await this.#check();
    const object = this.objects.get(key);
    return object === undefined ? undefined : { size: object.byteLength };
  }

  async put(key: string, bytes: Uint8Array, options: { serverSideEncryption: true }) {
    await this.#check();
    this.puts.push({ key, serverSideEncryption: options.serverSideEncryption });
    this.objects.set(key, bytes);
  }

  async get(key: string) {
    await this.#check();
    return this.objects.get(key);
  }

  async delete(key: string) {
    await this.#check();
    this.objects.delete(key);
  }
}

function setup() {
  const objects = new MemoryObjectStore();
  const failures: string[] = [];
  const store = new ContentAddressedSnapshotStore(objects, {
    inc: ({ kind }) => failures.push(kind),
  });
  return { objects, failures, store };
}

describe('ContentAddressedSnapshotStore', () => {
  it('stores gzip-compressed, encrypted bytes under the tenant-prefixed content key', async () => {
    const { objects, store } = setup();
    const key = await store.putIfAbsent(ref, body);
    expect(key).toBe(`t/${TENANT}/sources/${SOURCE}/${ref.sha256.slice(7)}.raw.json.gz`);
    expect(objects.puts).toEqual([{ key, serverSideEncryption: true }]);
    expect([...(objects.objects.get(key) ?? []).slice(0, 2)]).toEqual([0x1f, 0x8b]);
    expect(await store.get(ref)).toEqual(body);
  });

  it('makes a re-put of the same content a no-op', async () => {
    const { objects, store } = setup();
    const first = await store.putIfAbsent(ref, body);
    expect(await store.putIfAbsent(ref, body)).toBe(first);
    expect(objects.puts).toHaveLength(1);
  });

  it('refuses bytes that do not match the hash they are stored under', async () => {
    const { objects, store } = setup();
    await expect(store.putIfAbsent(ref, new TextEncoder().encode('other'))).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    expect(objects.puts).toEqual([]);
  });

  it('fails a tampered or corrupt object with INTERNAL_ERROR and counts it', async () => {
    const { objects, failures, store } = setup();
    const key = await store.putIfAbsent(ref, body);
    objects.objects.set(key, gzipSync(new TextEncoder().encode('{"tampered":true}')));
    await expect(store.get(ref)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    objects.objects.set(key, new Uint8Array([1, 2, 3]));
    await expect(store.get(ref)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(failures).toEqual(['raw', 'raw']);
  });

  it('maps an object store outage to retryable DEPENDENCY_UNAVAILABLE', async () => {
    const { objects, store } = setup();
    objects.down = true;
    await expect(store.putIfAbsent(ref, body)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      retryable: true,
    });
    await expect(store.get(ref)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('reads a missing object as NOT_FOUND and deletes by reference', async () => {
    const { objects, store } = setup();
    await expect(store.get(ref)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await store.putIfAbsent(ref, body);
    await store.delete(ref);
    expect(objects.objects.size).toBe(0);
  });

  it.each([
    ['a client-supplied tenant', { ...ref, tenantId: '../t/other' as TenantId }],
    ['a path in the source ID', { ...ref, sourceId: `${SOURCE}/../x` }],
    ['a malformed hash', { ...ref, sha256: 'sha256:abc' }],
  ])('builds keys only from well-formed IDs and hashes (%s)', (_name, bad) => {
    expect(() => snapshotBlobKey(bad)).toThrow();
  });

  it('keeps keys short and matching the snapshot table CHECK', () => {
    const key = snapshotBlobKey({ ...ref, kind: 'norm' });
    expect(key).toMatch(
      /^t\/tnt_[0-9A-Z]{26}\/sources\/src_[0-9A-Z]{26}\/[0-9a-f]{64}\.norm\.json\.gz$/,
    );
    expect(key.length).toBeLessThan(1024);
  });
});
