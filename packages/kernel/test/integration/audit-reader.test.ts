import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AuditFilter,
  AuditPage,
  CorrelationId,
  Instant,
  PageRequest,
  Principal,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditReader, auditReadSql } from '../../src/audit/reader.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import type { CommandAuditInput } from '../../src/audit/writer.js';
import { Secret } from '../../src/config/secret.js';
import { txClient } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import { CursorCodec } from '../../src/query/cursor.js';
import type { CursorKey } from '../../src/query/cursor.js';
import { FixedClock } from '../../src/testing/clock.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-027: AuditReader (S02-DR-074, S02-AC-020). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const writeClock = new FixedClock();
const cursorClock = new FixedClock('2026-12-11T09:00:00.000Z');
const key: CursorKey = { kid: 'k1', key: new Uint8Array(32).fill(7) };
const reader = new KernelAuditReader({
  cursors: new CursorCodec(new Secret<readonly CursorKey[]>([key]), cursorClock),
});
const writer = new KernelAuditWriter({
  clock: writeClock,
  ids,
  payloads: new AuditPayloadRegistry(),
  strictPayloads: true,
});

const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');

/** The first instant of the month `offset` months from the current one (UTC). */
function monthStart(offset: number): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1);
}

const at = (ms: number) => new Date(ms).toISOString() as Instant;

function ctx(
  tenantId: TenantId,
  correlationId: CorrelationId = ids.next('cor'),
  principal: Principal = { type: 'USER', accountId: 'acc-1' },
): TrustedContext {
  return {
    tenantId,
    workspace: 'LIVE',
    installationId: 'ins-1',
    cloudId: 'cloud-1',
    environment: 'development',
    principal,
    surface: 'UI_GLOBAL_PAGE',
    tokens: { user: true, app: false },
    correlationId,
    locale: 'en',
    timezone: 'UTC',
    receivedAt: at(Date.now()),
  };
}

/** Appends `COMMAND` rows in order (so `seq` follows the array) and returns their IDs. */
async function append(
  context: TrustedContext,
  inputs: readonly CommandAuditInput[],
): Promise<string[]> {
  return tdb.db.withTenantTx(context, {}, async (tx) => {
    const written: string[] = [];
    for (const input of inputs) written.push(await writer.appendCommand(tx, input));
    return written;
  });
}

/** Reads every page, one transaction each, as a client paging through would. */
async function readAll(
  context: TrustedContext,
  read: (tx: Tx, page: PageRequest) => Promise<AuditPage>,
  limit?: number,
): Promise<AuditPage[]> {
  const pages: AuditPage[] = [];
  let cursor: string | undefined;
  do {
    const request: PageRequest = {
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
    };
    const page = await tdb.db.withReadTx(context, (tx) => read(tx, request));
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== undefined && pages.length <= 100);
  return pages;
}

const idsOf = (pages: readonly AuditPage[]) => pages.flatMap((p) => p.items.map((e) => e.id));

/** IDs ordered by `(occurred_at, seq)` as stored, for comparison. */
async function storedOrder(where: string, params: readonly unknown[]): Promise<string[]> {
  const rows = await tdb.postgres.sql<{ id: string }>(
    `SELECT id FROM kernel.audit_events WHERE ${where} ORDER BY occurred_at, seq`,
    params,
  );
  return rows.map((r) => r.id);
}

async function rejection(promise: Promise<unknown>): Promise<StageRejection> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('a 500-event correlation chain (S02-AC-020)', () => {
  const correlationId = ids.next('cor');
  const runId = ids.next('run');
  const aggregate = { type: 'run', id: runId };
  /** Straddles the next monthly partition; insert order differs from time order. */
  const boundary = monthStart(1);
  const offsets = Array.from({ length: 500 }, (_, i) => ((i * 37) % 200) - 100);
  let expected: string[] = [];

  beforeAll(async () => {
    const inputs = offsets.map((offset, i): CommandAuditInput => ({
      action: `runs.step${String(i % 5)}`,
      occurredAt: at(boundary + offset),
      aggregate: { ...aggregate, revision: i + 1 },
      refs: { executionId: runId },
    }));
    const written: string[] = [];
    for (let start = 0; start < inputs.length; start += 100) {
      written.push(
        ...(await append(ctx(tenantA, correlationId), inputs.slice(start, start + 100))),
      );
    }
    // Tenant B shares the correlation, aggregate and execution IDs; none of its rows may leak.
    await append(
      ctx(tenantB, correlationId),
      offsets.slice(0, 20).map((offset) => ({
        action: 'runs.other',
        occurredAt: at(boundary + offset),
        aggregate,
        refs: { executionId: runId },
      })),
    );
    // Insert order is seq order, so (occurred_at, seq) is (offset, index).
    expected = written
      .map((id, i) => ({ id, i, offset: offsets[i] ?? 0 }))
      .sort((a, b) => a.offset - b.offset || a.i - b.i)
      .map((e) => e.id);
  });

  it('pages byCorrelation in (occurred_at, seq) order with working cursors', async () => {
    const pages = await readAll(
      ctx(tenantA),
      (tx, page) => reader.byCorrelation(tx, correlationId, page),
      50,
    );
    expect(pages).toHaveLength(10);
    expect(pages.map((p) => p.items.length)).toEqual(Array.from({ length: 10 }, () => 50));
    expect(pages.slice(0, -1).every((p) => p.nextCursor !== undefined)).toBe(true);
    expect(pages.at(-1)?.nextCursor).toBeUndefined();
    expect(idsOf(pages)).toEqual(expected);
    expect(idsOf(pages)).toEqual(
      await storedOrder('tenant_id = $1 AND correlation_id = $2', [tenantA, correlationId]),
    );
    expect(pages.every((p) => p.coverage.archivedBefore === null)).toBe(true);
  });

  it('pages byAggregate and byExecution the same way', async () => {
    const byAggregate = await readAll(
      ctx(tenantA),
      (tx, page) => reader.byAggregate(tx, aggregate, page),
      200,
    );
    expect(byAggregate.map((p) => p.items.length)).toEqual([200, 200, 100]);
    expect(idsOf(byAggregate)).toEqual(expected);

    const byExecution = await readAll(ctx(tenantA), (tx, page) =>
      reader.byExecution(tx, runId, page),
    );
    expect(byExecution).toHaveLength(10);
    expect(idsOf(byExecution)).toEqual(expected);
  });

  it('returns each event once, ordered across the partition boundary', async () => {
    const items = (
      await readAll(ctx(tenantA), (tx, page) => reader.byCorrelation(tx, correlationId, page), 33)
    ).flatMap((p) => p.items);
    expect(new Set(items.map((e) => e.id)).size).toBe(500);
    for (const [i, event] of items.entries()) {
      const previous = items[i - 1];
      if (previous === undefined) continue;
      const order =
        Date.parse(previous.occurredAt) - Date.parse(event.occurredAt) ||
        Number(BigInt(previous.seq) - BigInt(event.seq));
      expect(order).toBeLessThan(0);
    }
    const partitions = await tdb.postgres.sql<{ partition: string }>(
      'SELECT DISTINCT tableoid::regclass::text AS partition FROM kernel.audit_events ' +
        'WHERE tenant_id = $1 AND correlation_id = $2',
      [tenantA, correlationId],
    );
    expect(partitions.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps tenants apart: same IDs, other tenant, other rows', async () => {
    const page = await tdb.db.withReadTx(ctx(tenantB), (tx) =>
      reader.byCorrelation(tx, correlationId, { limit: 200 }),
    );
    expect(page.items).toHaveLength(20);
    expect(page.items.every((e) => e.tenantId === tenantB && e.action === 'runs.other')).toBe(true);
    expect(page.nextCursor).toBeUndefined();
  });
});

describe('cursors', () => {
  const correlationId = ids.next('cor');
  const runId = ids.next('run');

  beforeAll(async () => {
    await append(
      ctx(tenantA, correlationId),
      [0, 1, 2].map((n) => ({
        action: 'runs.paged',
        occurredAt: at(monthStart(0) + 60_000 + n),
        aggregate: { type: 'run', id: runId },
      })),
    );
  });

  const firstCursor = async (context: TrustedContext) => {
    const page = await tdb.db.withReadTx(context, (tx) =>
      reader.byCorrelation(tx, correlationId, { limit: 1 }),
    );
    if (page.nextCursor === undefined) throw new Error('expected a next page');
    return page.nextCursor;
  };

  it('are refused in another tenant, method or argument (CURSOR_MISMATCH)', async () => {
    const cursor = await firstCursor(ctx(tenantA));
    const otherUser = ctx(tenantA, ids.next('cor'), { type: 'USER', accountId: 'acc-2' });
    const attempts: [TrustedContext, (tx: Tx) => Promise<AuditPage>][] = [
      [ctx(tenantB), (tx) => reader.byCorrelation(tx, correlationId, { cursor })],
      [ctx(tenantA), (tx) => reader.byAggregate(tx, { type: 'run', id: runId }, { cursor })],
      [ctx(tenantA), (tx) => reader.query(tx, { correlationId }, { cursor })],
      [ctx(tenantA), (tx) => reader.byCorrelation(tx, ids.next('cor'), { cursor })],
      [otherUser, (tx) => reader.byCorrelation(tx, correlationId, { cursor })],
    ];
    for (const [context, read] of attempts) {
      const refused = await rejection(tdb.db.withReadTx(context, read));
      expect(refused.code).toBe('VALIDATION_FAILED');
      expect(refused.fieldErrors.map((f) => [f.path, f.code])).toEqual([
        ['page.cursor', 'CURSOR_MISMATCH'],
      ]);
    }
  });

  it('are refused when forged (CURSOR_INVALID)', async () => {
    const cursor = await firstCursor(ctx(tenantA));
    const [body = '', mac = ''] = cursor.split('.');
    const forged = `${body}.${mac.startsWith('A') ? 'B' : 'A'}${mac.slice(1)}`;
    const refused = await rejection(
      tdb.db.withReadTx(ctx(tenantA), (tx) =>
        reader.byCorrelation(tx, correlationId, { cursor: forged }),
      ),
    );
    expect(refused.fieldErrors.map((f) => f.code)).toEqual(['CURSOR_INVALID']);
  });

  it('resume where the previous page ended', async () => {
    const pages = await readAll(
      ctx(tenantA),
      (tx, page) => reader.byCorrelation(tx, correlationId, page),
      1,
    );
    expect(pages.map((p) => p.items.length)).toEqual([1, 1, 1]);
    expect(idsOf(pages)).toEqual(
      await storedOrder('tenant_id = $1 AND correlation_id = $2', [tenantA, correlationId]),
    );
  });
});

describe('ordering', () => {
  it('orders identical occurred_at by seq, across page boundaries', async () => {
    const correlationId = ids.next('cor');
    const same = monthStart(0) + 120_000;
    const later = await append(
      ctx(tenantA, correlationId),
      Array.from({ length: 7 }, (_, n) => ({
        action: `runs.same${String(n)}`,
        occurredAt: at(same),
      })),
    );
    // Written last, but one millisecond earlier: first in the order despite the highest seq.
    const [earlier] = await append(ctx(tenantA, correlationId), [
      { action: 'runs.earlier', occurredAt: at(same - 1) },
    ]);
    const pages = await readAll(
      ctx(tenantA),
      (tx, page) => reader.byCorrelation(tx, correlationId, page),
      3,
    );
    expect(pages.map((p) => p.items.length)).toEqual([3, 3, 2]);
    expect(idsOf(pages)).toEqual([earlier, ...later]);
    const seqs = pages.flatMap((p) => p.items.map((e) => BigInt(e.seq))).slice(1);
    expect(seqs).toEqual([...seqs].sort((a, b) => (a < b ? -1 : 1)));
  });

  it('keeps sub-millisecond instants apart in cursors', async () => {
    const correlationId = ids.next('cor');
    // Rows from outside the writer may carry microseconds; the later one gets the lower seq.
    const insert = (micros: string) =>
      tdb.postgres.sql(
        `INSERT INTO kernel.audit_events (id, tenant_id, occurred_at, kind, action, result,
           principal_type, principal_ref, surface, correlation_id, data_origin, event_hash)
         VALUES ($1, $2, $3, 'SYSTEM', 'kernel.test', 'SUCCEEDED', 'SYSTEM_JOB',
           'SYSTEM_JOB:test', 'WORKER', $4, 'LIVE', $5) RETURNING id`,
        [
          ids.next('aud'),
          tenantA,
          `${new Date(monthStart(0) + 180_000).toISOString().slice(0, -1)}${micros}Z`,
          correlationId,
          `sha256:${'0'.repeat(64)}`,
        ],
      );
    const [late] = await insert('900');
    const [early] = await insert('100');
    const pages = await readAll(
      ctx(tenantA),
      (tx, page) => reader.byCorrelation(tx, correlationId, page),
      1,
    );
    expect(idsOf(pages)).toEqual([early?.['id'], late?.['id']]);
  });

  it('orders a range spanning the default and monthly partitions', async () => {
    const correlationId = ids.next('cor');
    const boundary = monthStart(1);
    const times = [boundary + 1, monthStart(-120), boundary - 1, boundary, monthStart(0)];
    const written = await append(
      ctx(tenantA, correlationId),
      times.map((t, n) => ({ action: `runs.spanned${String(n)}`, occurredAt: at(t) })),
    );
    const byTime = written
      .map((id, i) => ({ id, t: times[i] ?? 0 }))
      .sort((a, b) => a.t - b.t)
      .map((e) => e.id);
    const pages = await readAll(
      ctx(tenantA),
      (tx, page) => reader.byCorrelation(tx, correlationId, page),
      2,
    );
    expect(idsOf(pages)).toEqual(byTime);
    const partitions = await tdb.postgres.sql<{ partition: string }>(
      'SELECT DISTINCT tableoid::regclass::text AS partition FROM kernel.audit_events ' +
        'WHERE correlation_id = $1',
      [correlationId],
    );
    expect(partitions.map((p) => p.partition)).toContain('kernel.audit_events_default');
    expect(partitions.length).toBeGreaterThanOrEqual(3);

    const range = await tdb.db.withReadTx(ctx(tenantA), (tx) =>
      reader.query(tx, {
        correlationId,
        occurredFrom: at(boundary - 1),
        occurredUntil: at(boundary + 1),
      }),
    );
    expect(range.items.map((e) => e.occurredAt)).toEqual([at(boundary - 1), at(boundary)]);
  });
});

describe('query(filter)', () => {
  const correlationId = ids.next('cor');
  const runId = ids.next('run');
  const procedureId = ids.next('prc');
  const procedureVersionId = ids.next('pv');
  const decisionId = ids.next('dec');
  const base = monthStart(0) + 240_000;
  let written: Record<string, string> = {};

  beforeAll(async () => {
    const context = ctx(tenantA, correlationId);
    const [step, decided, other] = await append(context, [
      {
        action: 'runs.completeStep',
        occurredAt: at(base),
        aggregate: { type: 'run', id: runId, revision: 3 },
        before: { state: 'ACTIVE', revision: 2 },
        after: { state: 'ACTIVE', revision: 3 },
        refs: { executionId: runId, procedureId, procedureVersionId },
        controlled: true,
        authz: {
          evaluatedPrincipal: 'acc-1',
          policyVersionId: 'apv-1',
          reasons: ['ROLE_GRANTED'],
        },
        commandId: '01JF0000000000000000000009',
      },
      {
        action: 'decisions.record',
        occurredAt: at(base + 1),
        refs: { executionId: runId, subjects: [{ type: 'decision', id: decisionId }] },
      },
      { action: 'procedures.publish', occurredAt: at(base + 2), refs: { procedureId } },
    ]);
    const rejected = await tdb.db.withTenantTx(context, {}, (tx) =>
      writer.appendRejection(tx, {
        action: 'runs.completeStep',
        stage: 'S9',
        errorCode: 'FORBIDDEN',
        fieldErrors: [{ path: 'payload.stepId', code: 'INVALID_FORMAT' }],
        occurredAt: at(base + 3),
      }),
    );
    writeClock.set(at(base + 4));
    const job = await tdb.db.withTenantTx(
      ctx(tenantA, correlationId, { type: 'SYSTEM_JOB', jobKey: 'runs.timer' }),
      {},
      (tx) =>
        writer.append(tx, {
          kind: 'SYSTEM',
          action: 'runs.timerFired',
          refs: { executionId: runId },
        }),
    );
    written = {
      step: step ?? '',
      decided: decided ?? '',
      other: other ?? '',
      rejected,
      job,
    };
  });

  const query = async (filter: AuditFilter) =>
    (await tdb.db.withReadTx(ctx(tenantA), (tx) => reader.query(tx, filter))).items.map(
      (e) => Object.entries(written).find(([, id]) => id === e.id)?.[0] ?? e.id,
    );

  it('combines filters with AND and lists with any-of', async () => {
    expect(await query({ correlationId })).toEqual(['step', 'decided', 'other', 'rejected', 'job']);
    expect(await query({ correlationId, executionId: runId })).toEqual(['step', 'decided', 'job']);
    expect(await query({ procedureId })).toEqual(['step', 'other']);
    expect(await query({ procedureVersionId })).toEqual(['step']);
    expect(await query({ aggregate: { type: 'run', id: runId } })).toEqual(['step']);
    expect(await query({ subject: { type: 'decision', id: decisionId } })).toEqual(['decided']);
    expect(await query({ correlationId, kinds: ['REJECTION'] })).toEqual(['rejected']);
    expect(await query({ correlationId, kinds: ['SYSTEM', 'REJECTION'] })).toEqual([
      'rejected',
      'job',
    ]);
    expect(await query({ correlationId, results: ['REJECTED'] })).toEqual(['rejected']);
    expect(await query({ correlationId, errorCodes: ['FORBIDDEN'] })).toEqual(['rejected']);
    expect(await query({ correlationId, actions: ['runs.completeStep'] })).toEqual([
      'step',
      'rejected',
    ]);
    expect(
      await query({ correlationId, actions: ['decisions.record', 'procedures.publish'] }),
    ).toEqual(['decided', 'other']);
    expect(await query({ correlationId, principalRef: 'SYSTEM_JOB:runs.timer' })).toEqual(['job']);
    expect(
      await query({ correlationId, occurredFrom: at(base + 1), occurredUntil: at(base + 3) }),
    ).toEqual(['decided', 'other']);
  });

  it('returns every stored column in the view', async () => {
    const [step, rejected] = (
      await tdb.db.withReadTx(ctx(tenantA), (tx) =>
        reader.query(tx, { correlationId, actions: ['runs.completeStep'] }),
      )
    ).items;
    expect(step).toMatchObject({
      id: written['step'],
      tenantId: tenantA,
      occurredAt: at(base),
      kind: 'COMMAND',
      action: 'runs.completeStep',
      result: 'SUCCEEDED',
      errorCode: null,
      rejectionStage: null,
      principal: { type: 'USER', ref: 'acc-1', onBehalfOf: null, agent: null, toolKey: null },
      surface: 'UI_GLOBAL_PAGE',
      controlled: true,
      evaluatedPrincipal: 'acc-1',
      authzPolicyVersionId: 'apv-1',
      viaDelegationId: null,
      authzReasons: ['ROLE_GRANTED'],
      command: 'runs.completeStep',
      commandId: '01JF0000000000000000000009',
      aggregate: { type: 'run', id: runId, revision: 3 },
      before: { state: 'ACTIVE', revision: 2 },
      after: { state: 'ACTIVE', revision: 3 },
      refs: { executionId: runId, procedureId, procedureVersionId, subjects: [] },
      correlationId,
      causationId: null,
      requestHash: null,
      fieldErrors: null,
      payload: null,
      payloadSchema: null,
      dataOrigin: 'LIVE',
      namespace: null,
    });
    expect(step?.seq).toMatch(/^[1-9][0-9]*$/);
    expect(step?.eventHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(Date.parse(step?.recordedAt ?? '')).not.toBeNaN();
    expect(rejected).toMatchObject({
      kind: 'REJECTION',
      result: 'REJECTED',
      errorCode: 'FORBIDDEN',
      rejectionStage: 'S9',
      aggregate: null,
      fieldErrors: [{ path: 'payload.stepId', code: 'INVALID_FORMAT' }],
    });
  });

  it('refuses malformed filters as defects', async () => {
    const malformed = [
      { kinds: [] },
      { actions: Array.from({ length: 51 }, (_, i) => `a.b${String(i)}`) },
      { occurredFrom: 'yesterday' },
      { principalRef: '' },
      { correlationId: [correlationId] },
      { unknown: 'x' },
    ] as unknown as AuditFilter[];
    for (const filter of malformed) {
      await expect(
        tdb.db.withReadTx(ctx(tenantA), (tx) => reader.query(tx, filter)),
      ).rejects.toBeInstanceOf(KernelInvariantError);
    }
  });
});

type PlanNode = {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly Plans?: readonly PlanNode[];
};

describe('EXPLAIN', () => {
  /** The current month's partition, which holds the rows the planner's statistics describe. */
  const hot = (() => {
    const month = new Date(monthStart(0)).toISOString();
    return `audit_events_y${month.slice(0, 4)}m${month.slice(5, 7)}`;
  })();
  let parentIndex: Map<string, string>;

  beforeAll(async () => {
    // Enough rows in tenant A that its tenant predicate alone is not selective, then statistics.
    writeClock.set(at(monthStart(0) + 300_000));
    await tdb.db.withTenantTx(ctx(tenantA), {}, async (tx) => {
      for (let n = 0; n < 6; n += 1) {
        await writer.appendMany(
          tx,
          Array.from({ length: 500 }, (_, i) => ({
            kind: 'TRANSITION' as const,
            action: `noise.event${String(i % 20)}`,
            aggregate: { type: 'run', id: ids.next('run') },
            refs: {
              executionId: ids.next('run'),
              procedureVersionId: ids.next('pv'),
              subjects: [{ type: 'decision', id: ids.next('dec') }],
            },
          })),
        );
      }
    });
    await tdb.postgres.sql('ANALYZE kernel.audit_events');
    const rows = await tdb.postgres.sql<{ child: string; parent: string }>(
      `SELECT c.relname AS child, p.relname AS parent
         FROM pg_inherits i
         JOIN pg_class c ON c.oid = i.inhrelid
         JOIN pg_class p ON p.oid = i.inhparent
        WHERE c.relkind = 'i' AND p.relname LIKE 'audit\\_events\\_%'`,
    );
    parentIndex = new Map(rows.map((r) => [r.child, r.parent]));
  });

  /**
   * The plan of the reader's statement as `pos_app`, reduced to how it reads the current month's
   * partition (partition indexes named by their parent index) and whether it sorts anywhere.
   * Sequential scans are disabled so that the nearly empty partitions, which the planner would
   * rather read whole and sort, do not hide whether the order comes from an index.
   */
  async function plan(filter: AuditFilter, after: readonly string[] | null = null) {
    const { text, params } = auditReadSql(tenantA, filter, after, 51);
    const [row] = await tdb.db.withReadTx(ctx(tenantA), async (tx) => {
      await txClient(tx).query("SELECT set_config('enable_seqscan', 'off', true)");
      const result = await txClient(tx).query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(
        `EXPLAIN (FORMAT JSON) ${text}`,
        [...params],
      );
      return result.rows;
    });
    const scans: string[] = [];
    let sort = false;
    const walk = (node: PlanNode, underHot: boolean) => {
      const type = node['Node Type'];
      const index = node['Index Name'];
      const onHot =
        underHot || node['Relation Name'] === hot || index?.startsWith(`${hot}_`) === true;
      if (type.endsWith('Sort')) sort = true;
      if (onHot && type.endsWith('Scan')) {
        scans.push(index === undefined ? type : `${type}: ${parentIndex.get(index) ?? index}`);
      }
      // A bitmap heap scan's index scans are its children.
      for (const child of node.Plans ?? []) walk(child, onHot && type === 'Bitmap Heap Scan');
    };
    for (const entry of row?.['QUERY PLAN'] ?? []) walk(entry.Plan, false);
    return { scans, sort };
  }

  it('serves each reader method and filter from an index (snapshot)', async () => {
    const run = ids.next('run');
    const cursorAt = (ms: number) => [`${new Date(ms).toISOString().slice(0, -1)}000Z`, '1'];
    // `subject` cannot use the GIN index on `subject_refs` as `pos_app`: jsonb `@>` is not
    // leakproof, so under forced RLS it stays a filter on the tenant's rows. Bound such queries.
    const plans = {
      byAggregate: await plan({ aggregate: { type: 'run', id: run } }),
      byAggregateNextPage: await plan(
        { aggregate: { type: 'run', id: run } },
        cursorAt(monthStart(0)),
      ),
      // A cursor in a later month prunes this month's partition: nothing of it is read.
      byCorrelationLaterMonth: await plan(
        { correlationId: ids.next('cor') },
        cursorAt(monthStart(1)),
      ),
      byCorrelation: await plan({ correlationId: ids.next('cor') }),
      byExecution: await plan({ executionId: run }),
      procedureVersion: await plan({ procedureVersionId: ids.next('pv') }),
      principal: await plan({ principalRef: 'acc-9' }),
      action: await plan({ actions: ['noise.event3'] }),
      timeRange: await plan({
        occurredFrom: at(monthStart(0)),
        occurredUntil: at(monthStart(0) + 1000),
      }),
      subject: await plan({ subject: { type: 'decision', id: ids.next('dec') } }),
    };
    expect(plans).toMatchInlineSnapshot(`
      {
        "action": {
          "scans": [
            "Index Scan: audit_events_action_ix",
          ],
          "sort": false,
        },
        "byAggregate": {
          "scans": [
            "Index Scan: audit_events_aggregate_ix",
          ],
          "sort": false,
        },
        "byAggregateNextPage": {
          "scans": [
            "Index Scan: audit_events_aggregate_ix",
          ],
          "sort": false,
        },
        "byCorrelation": {
          "scans": [
            "Index Scan: audit_events_correlation_ix",
          ],
          "sort": false,
        },
        "byCorrelationLaterMonth": {
          "scans": [],
          "sort": false,
        },
        "byExecution": {
          "scans": [
            "Index Scan: audit_events_execution_ix",
          ],
          "sort": false,
        },
        "principal": {
          "scans": [
            "Index Scan: audit_events_principal_ix",
          ],
          "sort": false,
        },
        "procedureVersion": {
          "scans": [
            "Index Scan: audit_events_procedure_version_ix",
          ],
          "sort": false,
        },
        "subject": {
          "scans": [
            "Bitmap Heap Scan",
            "Bitmap Index Scan: audit_events_export_ix",
          ],
          "sort": true,
        },
        "timeRange": {
          "scans": [
            "Index Scan: audit_events_time_ix",
          ],
          "sort": false,
        },
      }
    `);
  });
});
