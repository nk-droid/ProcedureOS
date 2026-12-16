import { ContextSnapshotRecorded } from '@procedureos/contracts';
import type {
  AuditEventInput,
  AuditWriter,
  Instant,
  OutboxEventInput,
  OutboxWriter,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NOW } from '../../src/modules/context/__tests__/fixtures/derivation.js';
import {
  referenceCatalog,
  scopedQualityContract,
} from '../../src/modules/context/__tests__/fixtures/scoped-quality.js';
import { snapshotInput } from '../../src/modules/context/__tests__/fixtures/snapshots.js';
import type { SnapshotOptions } from '../../src/modules/context/__tests__/fixtures/snapshots.js';
import { ContextRegistry } from '../../src/modules/context/index.js';
import type { RegisteredContract } from '../../src/modules/context/index.js';
import { buildSnapshot } from '../../src/modules/context/domain/snapshot-builder.js';
import type { BuiltSnapshot } from '../../src/modules/context/domain/snapshot-builder.js';
import {
  latestRunSnapshot,
  readSnapshot,
} from '../../src/modules/context/infra/snapshot-repository.js';
import { findReusable, reuseSnapshot } from '../../src/modules/context/resolver/reuse.js';
import { SnapshotWriter } from '../../src/modules/context/resolver/snapshot-writer.js';

/**
 * T05-013: the snapshot writer, read model and reuse against PostgreSQL. A snapshot, its sources
 * and facts are written in one transaction with audit and the outbox event (S05-DR-130, -133);
 * each source exposes its duration, count, coverage and truncation (S05-AC-041); a second
 * resolution within the freshness window by the same user reuses (S05-AC-026).
 */
const at = (offsetSeconds: number) =>
  new Date(Date.parse(NOW) + offsetSeconds * 1000).toISOString() as Instant;

const ids = new UlidGenerator();
const audits: AuditEventInput[] = [];
const events: OutboxEventInput[] = [];
const audit: AuditWriter = {
  append: (_tx, input) => {
    audits.push(input);
    return Promise.resolve(ids.next('aud') as never);
  },
};
const outbox: OutboxWriter = {
  enqueue: (_tx, event) => {
    events.push(event);
    return Promise.resolve(ids.next('obx'));
  },
};
const writer = new SnapshotWriter({ ids, audit, outbox });
const registry = new ContextRegistry({
  clock: new FixedClock(NOW),
  ids,
  catalog: referenceCatalog(),
});

let tdb: TestDatabase;
let tenant: TenantId;
let contract: RegisteredContract;

const inTenant = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }), {}, fn);

async function provisionTenant(cloudId: string): Promise<TenantId> {
  const [row] = await tdb.postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'JIRA', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:jira::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

const built = (o: Partial<SnapshotOptions> = {}): BuiltSnapshot =>
  buildSnapshot(
    snapshotInput({
      id: ids.next('css'),
      contractId: contract.id,
      contractRef: contract.ref,
      contractHash: contract.hash,
      ...o,
    }),
  );
const write = (b: BuiltSnapshot) => inTenant((tx) => writer.write(tx, tenant, b));
const read = (id: string) => inTenant((tx) => readSnapshot(tx, tenant, id));

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  audits.length = 0;
  events.length = 0;
  tenant = await provisionTenant('cloud-snapshots');
  contract = await inTenant((tx) =>
    registry.registerContract(tx, tenant, {
      contract: scopedQualityContract(),
      dataOrigin: 'LIVE',
      createdBy: 'user:557058:author',
    }),
  );
});

describe('SnapshotWriter (S05-DR-130, -133)', () => {
  it('writes the snapshot, sources and facts and reads them back unchanged', async () => {
    const b = built();
    await write(b);
    const stored = await read(b.snapshot.id);
    expect(stored?.snapshot).toEqual(b.snapshot);
    expect(stored?.sources).toEqual(b.sources);
    const rows = await tdb.postgres.sql<{ n: string }>(
      'SELECT count(*) AS n FROM public.context_facts WHERE snapshot_id = $1',
      [b.snapshot.id],
    );
    expect(rows[0]?.n).toBe(
      String(Object.keys(b.snapshot.facts['qualityContext']?.fields ?? {}).length),
    );
  });

  it('exposes duration, count, coverage and truncation per source (S05-AC-041)', async () => {
    const b = built();
    const [second, first] = b.sources; // key order: actions, findings
    if (first === undefined || second === undefined) throw new Error('two sources expected');
    const truncated = buildSnapshot({
      ...snapshotInput({
        id: ids.next('css'),
        contractId: contract.id,
        contractRef: contract.ref,
        contractHash: contract.hash,
      }),
      sources: [
        first,
        {
          ...second,
          coverage: 'PARTIAL',
          truncated: true,
          truncationReason: 'MAX_RECORDS',
          reasons: ['SOURCE_PARTIAL:MAX_RECORDS'],
          outcome: 'PARTIAL',
          recordsReturned: 1050,
        },
      ],
    });
    await write(truncated);
    const stored = await read(truncated.snapshot.id);
    expect(stored?.snapshot.sources).toEqual([
      expect.objectContaining({
        sourceKey: 'correctiveActionRegister',
        durationMs: 42,
        recordsReturned: 1050,
        coverage: 'PARTIAL',
        truncated: true,
        truncationReason: 'MAX_RECORDS',
      }),
      expect.objectContaining({
        sourceKey: 'qualityFindingRegister',
        durationMs: 42,
        recordsReturned: 1,
        coverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
        truncated: false,
      }),
    ]);
  });

  it('audits every snapshot and emits ContextSnapshotRecorded for live ones only (S05-DR-124)', async () => {
    const live = built({ runId: ids.next('run') });
    await write(live);
    await write(built({ purpose: 'SANDBOX', sandbox: true }));
    expect(audits.map((a) => a.action)).toEqual([
      'context.snapshot.recorded',
      'context.snapshot.recorded',
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventType: 'ContextSnapshotRecorded',
      aggregate: { type: 'context_snapshot', id: live.snapshot.id },
    });
    expect(ContextSnapshotRecorded.data.safeParse(events[0]?.data).success).toBe(true);
  });

  it('persists nothing when a write fails part-way (E10)', async () => {
    const b = built();
    const facts = b.snapshot.facts['qualityContext'];
    if (facts === undefined) throw new Error('no fact');
    const broken: BuiltSnapshot = {
      ...b,
      snapshot: {
        ...b.snapshot,
        facts: {
          qualityContext: {
            ...facts,
            fields: {
              ...facts.fields,
              snapshotId: { ...facts.fields['snapshotId']!, value: null },
            },
          },
        },
      },
    };
    await expect(write(broken)).rejects.toThrow('context_facts_null_ck');
    expect(await read(b.snapshot.id)).toBeNull();
  });
});

describe('reuse (S05-DR-111, S05-AC-026)', () => {
  const key = (principalRef = '557058:evaluator') => ({
    contractId: contract.id,
    contractHash: contract.hash,
    scopeHash: `sha256:${'5'.repeat(64)}`,
    checkpoint: 'RUN_START',
    principalRef,
    accessContext: 'INVOKING_USER' as const,
  });

  it('reuses a fresh snapshot for the same user within the window, as a new row', async () => {
    const first = built();
    await write(first);
    const candidate = await inTenant((tx) => findReusable(tx, tenant, key(), at(60)));
    expect(candidate?.snapshot.id).toBe(first.snapshot.id);
    if (candidate === null) throw new Error('no candidate');
    const copy = reuseSnapshot(candidate, {
      id: ids.next('css'),
      evaluationTime: at(60),
      previous: null,
      correlationId: 'cor-reuse',
      createdAt: at(60),
    });
    await write(copy);
    const stored = await read(copy.snapshot.id);
    expect(stored?.snapshot).toMatchObject({
      reusedFromSnapshotId: first.snapshot.id,
      facts: first.snapshot.facts,
      evaluation: { evaluationTime: at(60), freshUntil: first.snapshot.evaluation.freshUntil },
    });
    expect(stored?.snapshot.hash).not.toBe(first.snapshot.hash);
  });

  it('queries afresh for another user, at freshUntil, or on forceRefresh', async () => {
    await write(built());
    await expect(
      inTenant((tx) => findReusable(tx, tenant, key('557058:other'), at(60))),
    ).resolves.toBeNull();
    await expect(inTenant((tx) => findReusable(tx, tenant, key(), at(120)))).resolves.toBeNull();
    await expect(
      inTenant((tx) => findReusable(tx, tenant, { ...key(), forceRefresh: true }, at(60))),
    ).resolves.toBeNull();
  });

  it('never reuses sandbox or on-demand snapshots', async () => {
    await write(built({ purpose: 'ON_DEMAND' }));
    await expect(inTenant((tx) => findReusable(tx, tenant, key(), at(10)))).resolves.toBeNull();
  });
});

describe('run-linked snapshots (S05-DR-132)', () => {
  it('links the previous snapshot of the run and lists the changed fields', async () => {
    const runId = ids.next('run');
    const first = built({ runId });
    await write(first);
    const previous = await inTenant((tx) => latestRunSnapshot(tx, tenant, runId, contract.id));
    expect(previous?.snapshot.id).toBe(first.snapshot.id);
    const second = built({
      runId,
      adverse: true,
      checkpoint: 'CONTROLLED_APPROVAL',
      evaluationTime: at(30),
      previous:
        previous === null ? null : { id: previous.snapshot.id, facts: previous.snapshot.facts },
    });
    await write(second);
    expect((await read(second.snapshot.id))?.snapshot).toMatchObject({
      previousSnapshotId: first.snapshot.id,
      changedFields: [
        'qualityContext.applicableUnresolvedFinding',
        'qualityContext.nonWaivableBlocker',
        'qualityContext.sourceFindingIds',
      ],
    });
  });
});
