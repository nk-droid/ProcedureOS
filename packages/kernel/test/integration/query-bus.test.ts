import type { Page, TenantId, TrustedContext } from '@procedureos/contracts';
import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import { Secret } from '../../src/config/secret.js';
import { txClient } from '../../src/db/tx.js';
import { KernelError } from '../../src/errors/kernel-error.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { AUTHENTICATED_ONLY } from '../../src/pipeline/definition-checks.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import { CURSOR_TTL_SECONDS, CursorCodec } from '../../src/query/cursor.js';
import type { CursorKey } from '../../src/query/cursor.js';
import { defineQuery } from '../../src/query/define-query.js';
import type { OptionalTenantContext } from '../../src/query/define-query.js';
import { keysetSql } from '../../src/query/keyset.js';
import { QueryBus } from '../../src/query/query-bus.js';
import type { QueryBusHooks, QuerySummary } from '../../src/query/query-bus.js';
import { QueryRegistry } from '../../src/query/registry.js';
import { startTracing } from '../../src/telemetry/tracing.js';
import type { Tracing } from '../../src/telemetry/tracing.js';
import { FakeAuthorizationService } from '../../src/testing/authorization.js';
import { FixedClock } from '../../src/testing/clock.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { FakeFlagReader } from '../../src/testing/flags.js';

/** T02-020: query bus, keyset pages and cursors (S02-AC-036, S02-AC-048). */
const ITEMS_SQL = `
  CREATE TABLE public.it_items (
    id text PRIMARY KEY, tenant_id text NOT NULL, title text NOT NULL, rank int NOT NULL);
  SELECT kernel.apply_tenant_rls('public.it_items');
  SELECT kernel.apply_mutable('public.it_items');`;

let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantId: TenantId = ids.next('tnt');
const clock = new FixedClock('2026-12-11T10:00:00.000Z');
const key = (kid: string, fill: number): CursorKey => ({ kid, key: new Uint8Array(32).fill(fill) });
const cursors = new CursorCodec(new Secret<readonly CursorKey[]>([key('k1', 1)]), clock);
const invariants: string[] = [];

const item = z.strictObject({ id: z.string(), title: z.string(), rank: z.number() });
type Item = z.infer<typeof item>;

const listItems = defineQuery({
  name: 'listItems',
  params: z.strictObject({ minRank: z.number().int().default(0) }),
  kind: 'LIST',
  result: item,
  permission: 'procedure.read',
  sort: { keys: ['title'], direction: 'asc' },
  async handler(ctx, params, page) {
    const keyset = keysetSql(page, ['title', 'id'], 2);
    const { rows } = await txClient(ctx.tx).query<Item>(
      `SELECT id, title, rank FROM public.it_items
        WHERE rank >= $1 ${keyset.where === null ? '' : `AND ${keyset.where}`}
        ORDER BY ${keyset.orderBy} LIMIT ${String(page.fetch)}`,
      [params.minRank, ...keyset.params],
    );
    return rows;
  },
});

const getItem = defineQuery({
  name: 'getItem',
  params: z.strictObject({ id: z.string() }),
  kind: 'GET',
  result: item,
  permission: 'procedure.author',
  readPermission: 'procedure.read',
  auditRead: true,
  async resource(tx, params) {
    const { rows } = await txClient(tx).query('SELECT 1 FROM public.it_items WHERE id = $1', [
      params.id,
    ]);
    return rows.length === 0 ? null : { ref: { kind: 'PROCEDURE', id: params.id } };
  },
  async handler(ctx, params) {
    const { rows } = await txClient(ctx.tx).query<Item>(
      'SELECT id, title, rank FROM public.it_items WHERE id = $1',
      [params.id],
    );
    return rows[0]!;
  },
});

const sneakyWrite = defineQuery({
  name: 'sneakyWrite',
  params: z.strictObject({}),
  kind: 'GET',
  result: z.strictObject({}),
  permission: 'procedure.read',
  async handler(ctx) {
    await txClient(ctx.tx).query(
      "INSERT INTO public.it_items (id, tenant_id, title, rank) VALUES ('x', $1, 'x', 0)",
      [ctx.trusted.tenantId],
    );
    return {};
  },
});

const diagnostics = defineQuery({
  name: 'getDiagnostics',
  params: z.strictObject({}),
  kind: 'GET',
  result: z.strictObject({ tx: z.boolean(), tenantBound: z.boolean() }),
  permission: AUTHENTICATED_ONLY,
  allowedPrincipals: ['USER', 'APP'],
  tenantBinding: 'OPTIONAL',
  handler(ctx) {
    const tenantBound = ctx.trusted.tenantId !== null;
    try {
      Reflect.get(ctx, 'tx');
      return Promise.resolve({ tx: true, tenantBound });
    } catch {
      return Promise.resolve({ tx: false, tenantBound });
    }
  },
});

const registry = new QueryRegistry()
  .register(listItems)
  .register(getItem)
  .register(sneakyWrite)
  .registerKernel(diagnostics)
  .seal();

let authz: FakeAuthorizationService;

function bus(codec: CursorCodec = cursors, hooks?: QueryBusHooks): QueryBus {
  return new QueryBus({
    ...(hooks === undefined ? {} : { hooks }),
    registry,
    db: tdb.db,
    flags: new FakeFlagReader(),
    authz,
    cursors: codec,
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    }),
    clock,
    onInvariant: (invariant) => invariants.push(invariant),
  });
}

const ctx = (overrides: Partial<TrustedContext> = {}): TrustedContext =>
  trustedContext({ tenantId, correlationId: ids.next('cor'), ...overrides });

const list = async (
  page: Record<string, unknown> = {},
  params: Record<string, unknown> = {},
  context = ctx(),
  codec = cursors,
) =>
  (
    await bus(codec).execute({
      routeName: 'listItems',
      body: { query: 'listItems', schemaVersion: '1', params, page },
      ctx: context,
    })
  ).result as Page<Item>;

async function rejection(promise: Promise<unknown>): Promise<StageRejection> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

const cursorProblem = async (promise: Promise<unknown>) =>
  (await rejection(promise)).fieldErrors.map((e) => [e.path, e.code]);

const seeded: Item[] = [];

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [ITEMS_SQL] });
  const titles = ['Alpha', 'Bravo', 'Bravo', 'Bravo', 'Charlie', 'Delta', 'Echo'];
  for (const [rank, title] of titles.entries()) {
    const row = { id: ids.next('prc'), title, rank };
    seeded.push(row);
    await tdb.postgres.sql(
      'INSERT INTO public.it_items (id, tenant_id, title, rank) VALUES ($1, $2, $3, $4)',
      [row.id, tenantId, row.title, row.rank],
    );
  }
  await tdb.postgres.sql(
    "INSERT INTO public.it_items (id, tenant_id, title, rank) VALUES ($1, $2, 'Foreign', 0)",
    [ids.next('prc'), ids.next('tnt')],
  );
  seeded.sort((a, b) =>
    a.title === b.title ? (a.id < b.id ? -1 : 1) : a.title < b.title ? -1 : 1,
  );
});

beforeEach(() => {
  authz = new FakeAuthorizationService().allow('procedure.read').allow('procedure.author');
  invariants.length = 0;
});

afterAll(async () => {
  await tdb.stop();
});

describe('LIST paging (S02-AC-036)', () => {
  it('returns each pre-existing row exactly once, in order, across pages', async () => {
    const seen: Item[] = [];
    let page = await list({ limit: 3 });
    seen.push(...page.items);
    // Rows inserted mid-paging before the cursor are not returned; paging stays stable.
    await tdb.postgres.sql(
      "INSERT INTO public.it_items (id, tenant_id, title, rank) VALUES ($1, $2, 'Aardvark', 9)",
      [ids.next('prc'), tenantId],
    );
    while (page.nextCursor !== undefined) {
      page = await list({ limit: 3, cursor: page.nextCursor });
      seen.push(...page.items);
    }
    expect(seen).toEqual(seeded);
    await tdb.postgres.sql("DELETE FROM public.it_items WHERE title = 'Aardvark'");
  });

  it('omits nextCursor on the last page and defaults the limit to 50', async () => {
    const page = await list();
    expect(page.items).toHaveLength(seeded.length);
    expect(page).not.toHaveProperty('nextCursor');
  });

  it('refuses tampered, foreign, changed and expired cursors with specific codes', async () => {
    const { nextCursor = '' } = await list({ limit: 2 });
    const [body = '', mac = ''] = nextCursor.split('.');
    const tampered = `${body}x.${mac}`;
    expect(await cursorProblem(list({ cursor: tampered }))).toEqual([
      ['page.cursor', 'CURSOR_INVALID'],
    ]);
    const otherUser = ctx({ principal: { type: 'USER', accountId: 'someone-else' } });
    expect(await cursorProblem(list({ cursor: nextCursor }, {}, otherUser))).toEqual([
      ['page.cursor', 'CURSOR_MISMATCH'],
    ]);
    const otherTenant = ctx({ tenantId: ids.next('tnt') });
    expect(await cursorProblem(list({ cursor: nextCursor }, {}, otherTenant))).toEqual([
      ['page.cursor', 'CURSOR_MISMATCH'],
    ]);
    expect(await cursorProblem(list({ cursor: nextCursor }, { minRank: 1 }))).toEqual([
      ['page.cursor', 'CURSOR_MISMATCH'],
    ]);
    const rotated = new CursorCodec(new Secret<readonly CursorKey[]>([key('k2', 2)]), clock);
    expect(await cursorProblem(list({ cursor: nextCursor }, {}, ctx(), rotated))).toEqual([
      ['page.cursor', 'CURSOR_EXPIRED'],
    ]);
    clock.advance((CURSOR_TTL_SECONDS + 1) * 1000);
    try {
      expect(await cursorProblem(list({ cursor: nextCursor }))).toEqual([
        ['page.cursor', 'CURSOR_EXPIRED'],
      ]);
    } finally {
      clock.set('2026-12-11T10:00:00.000Z');
    }
  });

  it('caps the page size at 200', async () => {
    expect(await cursorProblem(list({ limit: 201 }))).toEqual([['page.limit', 'TOO_BIG']]);
  });
});

describe('GET queries', () => {
  const get = (params: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    bus().execute({
      routeName: 'getItem',
      body: { query: 'getItem', schemaVersion: '1', params, ...extra },
      ctx: ctx(),
    });

  it('reads one item and appends one READ audit row (S02-AC-048)', async () => {
    const target = seeded[0]!;
    const response = await get({ id: target.id });
    expect(response.result).toEqual(target);
    const audits = await tdb.postgres.sql<{ action: string; aggregate_id: string }>(
      "SELECT action, aggregate_id FROM kernel.audit_events WHERE kind = 'READ' AND correlation_id = $1",
      [response.correlationId],
    );
    expect(audits).toEqual([{ action: 'getItem', aggregate_id: target.id }]);
  });

  it('conceals what the caller may not read and refuses a page', async () => {
    authz = new FakeAuthorizationService();
    const hidden = await rejection(get({ id: seeded[0]!.id }));
    const missing = await rejection(get({ id: ids.next('prc') }));
    expect([hidden.code, missing.code]).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    expect(authz.calls.length).toBeGreaterThan(0);
    expect(authz.calls.every((c) => c.inTx)).toBe(true);
    authz.allow('procedure.author');
    const paged = await rejection(get({ id: 'x' }, { page: { limit: 1 } }));
    expect(paged.fieldErrors.map((e) => [e.path, e.code])).toEqual([['page', 'UNRECOGNIZED_KEY']]);
  });

  it('turns a write attempt into INTERNAL_ERROR and reports the invariant', async () => {
    const error: unknown = await bus()
      .execute({
        routeName: 'sneakyWrite',
        body: { query: 'sneakyWrite', schemaVersion: '1', params: {} },
        ctx: ctx(),
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KernelError);
    expect((error as KernelError).code).toBe('INTERNAL_ERROR');
    expect(invariants).toEqual(['pg.read_only_write']);
  });

  it('runs OPTIONAL-binding diagnostics without a transaction, bound or not', async () => {
    const diagnose = (context: OptionalTenantContext) =>
      bus().execute({
        routeName: 'getDiagnostics',
        body: { query: 'getDiagnostics', schemaVersion: '1', params: {} },
        ctx: context,
      });
    await expect(diagnose(ctx())).resolves.toMatchObject({
      result: { tx: false, tenantBound: true },
    });
    await expect(diagnose({ ...ctx(), tenantId: null })).resolves.toMatchObject({
      result: { tx: false, tenantBound: false },
    });
    await expect(
      diagnose({ ...ctx({ principal: { type: 'SYSTEM_JOB', jobKey: 'it' } }), tenantId: null }),
    ).rejects.toMatchObject({ stage: 'S5', code: 'FORBIDDEN' });
    expect(authz.calls).toEqual([]);
  });

  it('reports identity fields it discards from the body', async () => {
    const stripped: string[] = [];
    await bus().execute({
      routeName: 'getDiagnostics',
      body: { query: 'getDiagnostics', schemaVersion: '1', tenantId: 'tnt_x', params: {} },
      ctx: ctx(),
      onIdentityFieldsStripped: (paths) => stripped.push(...paths),
    });
    expect(stripped).toEqual(['tenantId']);
  });

  it('refuses an unbound caller on a tenant-bound query as a defect', async () => {
    const error: unknown = await list({}, {}, { ...ctx(), tenantId: null } as never).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(invariants).toEqual(['query.unbound_context']);
  });
});

describe('telemetry (S02 design §8.2, §8.3)', () => {
  const exporter = new InMemorySpanExporter();
  let tracing: Tracing;

  beforeAll(async () => {
    tracing = await startTracing({
      serviceName: 'pos-query-it',
      role: 'test',
      version: '0.0.0',
      environment: 'local',
      samplerRatio: 1,
      exporter,
      exportDelayMs: 10,
    });
  });

  afterAll(async () => {
    await tracing.shutdown();
  });

  it('reports each query once, an unregistered one as unknown, its span failing on 5xx only', async () => {
    const summaries: QuerySummary[] = [];
    const run = (routeName: string) =>
      bus(cursors, { onCompleted: (summary) => summaries.push(summary) })
        .execute({
          routeName,
          body: { query: routeName, schemaVersion: '1', params: {} },
          ctx: ctx(),
        })
        .then(
          () => 'ok',
          (error: unknown) => (error instanceof KernelError ? error.code : 'unexpected'),
        );
    expect(await run('getDiagnostics')).toBe('ok');
    expect(await run('noSuchQuery')).toBe('NOT_FOUND');
    expect(await run('sneakyWrite')).toBe('INTERNAL_ERROR');

    expect(summaries.map(({ query, result, code }) => ({ query, result, code }))).toEqual([
      { query: 'getDiagnostics', result: 'SUCCEEDED', code: undefined },
      { query: 'unknown', result: 'REJECTED', code: 'NOT_FOUND' },
      { query: 'sneakyWrite', result: 'REJECTED', code: 'INTERNAL_ERROR' },
    ]);
    expect(summaries.every((summary) => summary.durationMs >= 0)).toBe(true);

    await tracing.flush();
    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'pos.query');
    expect(
      spans.map((span) => [
        span.attributes['pos.query'],
        span.attributes['pos.result'],
        span.attributes['pos.code'],
        span.status.code,
      ]),
    ).toEqual([
      ['getDiagnostics', 'SUCCEEDED', undefined, SpanStatusCode.UNSET],
      ['unknown', 'REJECTED', 'NOT_FOUND', SpanStatusCode.UNSET],
      ['sneakyWrite', 'REJECTED', 'INTERNAL_ERROR', SpanStatusCode.ERROR],
    ]);
    expect(spans.map((span) => span.attributes['pos.correlation_id'])).toEqual(
      summaries.map((summary) => summary.correlationId),
    );
    expect(
      JSON.stringify(exporter.getFinishedSpans().map((span) => span.attributes)),
    ).not.toContain(tenantId);
  });
});
