import type { TenantId } from '@procedureos/contracts';
import { TaskRegistry, defineTask } from '@procedureos/kernel';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';

/**
 * T02-035: `listDeadLetterItems`, `replayDeadLetterItem`, `discardDeadLetterItem` and
 * `getBackgroundJobHealth` over HTTP as `main-api.ts` composes them (S02-AC-032; S02 design
 * §4.4). Every test takes a fresh site whose administrator claims the new tenant.
 */
/** Before the database's clock: jobs due at seeded times are due for `run_at <= now()`. */
const NOW = '2026-12-01T09:00:00.000Z';
const ADMIN = '557058:dlq-admin-0001';
const MEMBER = '557058:dlq-member-0002';
const REASON = 'The connection was removed for good';

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: 'dlq.probe',
      payload: z.strictObject({ label: z.string().max(16) }),
      scope: 'TENANT',
      handler: () => Promise.resolve(),
    }),
  )
  .seal();

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let admin: Caller;
let member: Caller;
let tenant: TenantId;

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: NOW, tasks });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

/** A fresh site whose administrator claimed its tenant; the policy cache then sees the grant. */
async function claimedSite(): Promise<{ site: ScriptedSite; admin: Caller; tenant: TenantId }> {
  const fresh = api.site();
  fresh.accounts.set(ADMIN, 'Ada Admin');
  fresh.accounts.set(MEMBER, 'Mo Member');
  fresh.admins.add(ADMIN);
  const caller: Caller = { site: fresh, accountId: ADMIN, userToken: true };
  const claim = await api.command(caller, 'claimTenantAdministration', {});
  if (!claim.body.ok) throw new Error(`the bootstrap claim failed: ${JSON.stringify(claim.body)}`);
  api.expirePolicyCache();
  return { site: fresh, admin: caller, tenant: await api.tenantOf(fresh) };
}

beforeEach(async () => {
  ({ site, admin, tenant } = await claimedSite());
  member = { site, accountId: MEMBER, userToken: true };
});

type Seed = {
  readonly status?: string;
  readonly sourceKind?: string;
  readonly task?: string;
  readonly payload?: unknown;
  readonly createdAt?: string;
};

/** An item as the store records it, written directly; `null` tenant: a platform item. */
async function seedItem(tenantId: TenantId | null, seed: Seed = {}): Promise<string> {
  const id = api.ids.next('dlq');
  const resolved = seed.status === 'RESOLVED' || seed.status === 'DISCARDED';
  await tdb.postgres.sql(
    `INSERT INTO kernel.dead_letter_items
       (id, tenant_id, source_kind, task, job_key, original_payload, attempts, first_failed_at,
        last_failed_at, last_error_code, last_error_class, error_fingerprint, status,
        resolution_note, resolved_by, resolved_at, correlation_id, created_at, updated_at)
     VALUES ($1, $2, 'JOB', $3, 'probe-job', $4::jsonb, 10, $5::timestamptz - interval '1 hour',
             $5::timestamptz - interval '1 hour', 'PERMANENT:CONNECTION_REVOKED', 'PERMANENT',
             $6, $7, $8, $9, $10, $11, $5, $5)`,
    [
      id,
      tenantId,
      seed.task ?? 'dlq.probe',
      JSON.stringify(seed.payload ?? { label: 'probe' }),
      seed.createdAt ?? NOW,
      `sha256:${'0'.repeat(64)}`,
      seed.status ?? 'OPEN',
      seed.status === 'DISCARDED' ? REASON : null,
      resolved ? 'ops:seed' : null,
      resolved ? NOW : null,
      api.ids.next('cor'),
    ],
  );
  return id;
}

const itemRow = async (id: string) => {
  const [row] = await tdb.postgres.sql<{
    status: string;
    revision: string;
    replay_count: number;
    resolution_note: string | null;
    resolved_by: string | null;
    correlation_id: string;
  }>(
    `SELECT status, revision::text, replay_count, resolution_note, resolved_by, correlation_id
       FROM kernel.dead_letter_items WHERE id = $1`,
    [id],
  );
  return row;
};

const replayJobs = (tenantId: TenantId, id: string) =>
  tdb.postgres.sql<{ key: string; payload: { __pos: Record<string, unknown> } }>(
    `SELECT key, payload FROM graphile_worker._private_jobs WHERE key LIKE $1 ORDER BY id`,
    [`${tenantId}:replay:${id}:%`],
    'pos_kernel',
  );

const expected = (id: string, revision = 1) => ({
  expected: [{ aggregate: 'dead_letter_item', id, revision }],
});

const replay = (id: string, revision = 1, caller: Caller = admin) =>
  api.command(caller, 'replayDeadLetterItem', { dlqId: id }, expected(id, revision));

const discard = (id: string, reason?: string, caller: Caller = admin) =>
  api.command(
    caller,
    'discardDeadLetterItem',
    { dlqId: id, ...(reason === undefined ? {} : { reason }) },
    expected(id),
  );

const errorOf = (response: ApiResponse) => response.body.error?.code;

describe('listDeadLetterItems', () => {
  it("lists the tenant's items newest first, without payloads, and nobody else's", async () => {
    const older = await seedItem(tenant, { createdAt: '2026-12-01T08:00:00.000Z' });
    const newer = await seedItem(tenant, { createdAt: '2026-12-01T08:30:00.000Z' });
    const resolved = await seedItem(tenant, { status: 'RESOLVED' });
    const other = await claimedSite();
    await seedItem(other.tenant);
    await seedItem(null);

    const all = await api.query(admin, 'listDeadLetterItems', {});
    expect(all.status).toBe(200);
    const items = all.body.result?.['items'] as Record<string, unknown>[];
    expect(items.map((item) => item['id'])).toEqual([resolved, newer, older]);
    expect(items[1]).toMatchObject({
      sourceKind: 'JOB',
      task: 'dlq.probe',
      status: 'OPEN',
      lastErrorCode: 'PERMANENT:CONNECTION_REVOKED',
      revision: 1,
    });
    expect(items.every((item) => !('originalPayload' in item))).toBe(true);

    const open = await api.query(admin, 'listDeadLetterItems', { status: 'OPEN' });
    expect((open.body.result?.['items'] as { id: string }[]).map((item) => item.id)).toEqual([
      newer,
      older,
    ]);
  });
});

describe('admin-only (S02-AC-032)', () => {
  it('refuses members without tenant.admin', async () => {
    const id = await seedItem(tenant);
    const responses = [
      await api.query(member, 'listDeadLetterItems', {}),
      await api.query(member, 'getBackgroundJobHealth', {}),
      await replay(id, 1, member),
      await discard(id, REASON, member),
    ];
    expect(responses.map((response) => [response.status, errorOf(response)])).toEqual([
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
      [403, 'FORBIDDEN'],
    ]);
    expect(await itemRow(id)).toMatchObject({ status: 'OPEN', revision: '1' });
  });
});

describe('replayDeadLetterItem', () => {
  it('enqueues the task once as replay:<dlqId>:1, audited as COMMAND and SYSTEM', async () => {
    const id = await seedItem(tenant);
    const before = await itemRow(id);

    const replayed = await replay(id);
    expect(replayed.status).toBe(200);
    expect(replayed.body.result).toEqual({ dlqId: id, status: 'REPLAYING', revision: 2 });
    expect(replayed.body.revisions).toEqual({ [`dead_letter_item:${id}`]: 2 });
    expect(await itemRow(id)).toMatchObject({ status: 'REPLAYING', replay_count: 1 });

    const jobs = await replayJobs(tenant, id);
    expect(jobs.map((job) => job.key)).toEqual([`${tenant}:replay:${id}:1`]);
    expect(jobs[0]?.payload.__pos).toMatchObject({
      tenantId: tenant,
      dlqId: id,
      correlationId: before?.correlation_id,
      causationId: id,
      onBehalfOf: ADMIN,
      attempt: 1,
    });

    const audit = await tdb.postgres.sql<{ kind: string; action: string; principal_ref: string }>(
      `SELECT kind, action, principal_ref FROM kernel.audit_events
        WHERE tenant_id = $1 AND correlation_id = $2 ORDER BY seq`,
      [tenant, replayed.correlationId],
    );
    expect(audit).toEqual([
      { kind: 'COMMAND', action: 'replayDeadLetterItem', principal_ref: ADMIN },
      { kind: 'SYSTEM', action: 'kernel.dlq.replay', principal_ref: ADMIN },
    ]);

    // REPLAYING is not OPEN: a second replay is refused.
    const again = await replay(id, 2);
    expect([again.status, errorOf(again)]).toEqual([412, 'PRECONDITION_FAILED']);
    expect(await replayJobs(tenant, id)).toHaveLength(1);
  });

  it('lets one of two concurrent clicks win; the other is stale (OCC)', async () => {
    const id = await seedItem(tenant);
    const clicks = await Promise.all([replay(id), replay(id)]);
    expect(clicks.map((click) => errorOf(click) ?? 'OK').sort()).toEqual([
      'CONFLICT_STALE_REVISION',
      'OK',
    ]);
    expect(await replayJobs(tenant, id)).toHaveLength(1);
    expect(await itemRow(id)).toMatchObject({ status: 'REPLAYING', revision: '2' });
  });

  it("finds neither platform items nor another tenant's (NOT_FOUND)", async () => {
    const platform = await seedItem(null);
    const other = await claimedSite();
    const theirs = await seedItem(other.tenant);
    const responses = [
      await replay(platform),
      await replay(theirs),
      await discard(platform, REASON),
    ];
    expect(responses.map((response) => [response.status, errorOf(response)])).toEqual([
      [404, 'NOT_FOUND'],
      [404, 'NOT_FOUND'],
      [404, 'NOT_FOUND'],
    ]);
    expect(await itemRow(platform)).toMatchObject({ status: 'OPEN', revision: '1' });
    expect(await itemRow(theirs)).toMatchObject({ status: 'OPEN', revision: '1' });
  });

  it('needs the item in expected, and a task this process knows', async () => {
    const id = await seedItem(tenant);
    const bare = await api.command(admin, 'replayDeadLetterItem', { dlqId: id });
    expect([bare.status, errorOf(bare)]).toEqual([400, 'VALIDATION_FAILED']);
    const other = await seedItem(tenant);
    const mismatched = await api.command(
      admin,
      'replayDeadLetterItem',
      { dlqId: id },
      expected(other),
    );
    expect(errorOf(mismatched)).toBe('CONFLICT_STALE_REVISION');

    const unknown = await seedItem(tenant, { task: 'dlq.removed' });
    const refused = await replay(unknown);
    expect([refused.status, errorOf(refused)]).toEqual([412, 'PRECONDITION_FAILED']);
    expect(await itemRow(unknown)).toMatchObject({ status: 'OPEN', revision: '1' });
  });
});

describe('discardDeadLetterItem', () => {
  it('needs a reason of 10 to 500 characters and records who discarded it', async () => {
    const id = await seedItem(tenant);
    const missing = await discard(id);
    const short = await discard(id, 'too short');
    expect([missing, short].map((response) => errorOf(response))).toEqual([
      'VALIDATION_FAILED',
      'VALIDATION_FAILED',
    ]);

    const discarded = await discard(id, REASON);
    expect(discarded.body.result).toEqual({ dlqId: id, status: 'DISCARDED', revision: 2 });
    expect(await itemRow(id)).toMatchObject({
      status: 'DISCARDED',
      resolution_note: REASON,
      resolved_by: `user:${ADMIN}`,
    });
    const audit = await tdb.postgres.sql<{ kind: string; action: string }>(
      `SELECT kind, action FROM kernel.audit_events
        WHERE tenant_id = $1 AND correlation_id = $2 ORDER BY seq`,
      [tenant, discarded.correlationId],
    );
    expect(audit).toEqual([
      { kind: 'COMMAND', action: 'discardDeadLetterItem' },
      { kind: 'SYSTEM', action: 'kernel.dlq.discard' },
    ]);
    expect(errorOf(await replay(id, 2))).toBe('PRECONDITION_FAILED');
  });
});

describe('getBackgroundJobHealth (cross-tenant)', () => {
  const addJob = (tenantId: TenantId | null, runAt: string) =>
    tdb.postgres.sql(
      `SELECT graphile_worker.add_job('dlq.probe', $1::json, run_at => $2::timestamptz)`,
      [JSON.stringify({ data: { label: 'x' }, __pos: { tenantId } }), runAt],
      'pos_kernel',
    );
  const addOutbox = (tenantId: TenantId, createdAt: string) =>
    tdb.postgres.sql(
      `INSERT INTO kernel.outbox_events
         (id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
          aggregate_revision, partition_key, occurred_at, correlation_id, data_origin, envelope,
          envelope_bytes, created_at)
       VALUES ($1, $2, 'ProcedureCreated', '1', 'procedure', 'p-1', 1, 'p-1', $3, $4, 'LIVE',
               '{}', 2, $3)`,
      [api.ids.next('obx'), tenantId, createdAt, api.ids.next('cor')],
    );

  /** Its claim's own events are pending too: no publisher runs here. */
  const pendingEvents = async (tenantId: TenantId) => {
    const [row] = await tdb.postgres.sql<{ n: string }>(
      "SELECT count(*)::text AS n FROM kernel.outbox_events WHERE tenant_id = $1 AND status = 'PENDING'",
      [tenantId],
    );
    return Number(row?.n);
  };

  it("counts the caller tenant's work only", async () => {
    const other = await claimedSite();
    await addJob(tenant, '2026-12-01T08:59:00.000Z');
    await addJob(tenant, '2099-01-01T00:00:00.000Z');
    await addOutbox(tenant, '2026-12-01T08:58:00.000Z');
    await seedItem(tenant);
    await seedItem(tenant, { status: 'DISCARDED' });
    const replaying = await seedItem(tenant);
    expect((await replay(replaying)).body.ok).toBe(true);
    // Another tenant's and the platform's work, all older and more of it.
    for (let i = 0; i < 3; i += 1) {
      await addJob(other.tenant, '2026-12-01T07:00:00.000Z');
      await addOutbox(other.tenant, '2026-12-01T07:00:00.000Z');
      await seedItem(other.tenant);
      await addJob(null, '2026-12-01T07:00:00.000Z');
      await seedItem(null);
    }

    // Each claim moved the clock past the policy cache: ages count from the clock's instant.
    const measuredAt = api.clock.now();
    const ageOf = (at: string) => (Date.parse(measuredAt) - Date.parse(at)) / 1_000;
    const health = await api.query(admin, 'getBackgroundJobHealth', {});
    expect(health.status).toBe(200);
    expect(health.body.result).toEqual({
      // The two jobs added here and the replay's; three items failed an hour ago.
      jobs: {
        pending: 3,
        running: 0,
        failedLast24h: 3,
        oldestPendingAgeSeconds: ageOf('2026-12-01T08:59:00.000Z'),
      },
      outbox: {
        pending: await pendingEvents(tenant),
        oldestPendingAgeSeconds: ageOf('2026-12-01T08:58:00.000Z'),
      },
      deadLetters: { open: 1, replaying: 1 },
      measuredAt,
    });

    const theirs = await api.query(other.admin, 'getBackgroundJobHealth', {});
    const older = ageOf('2026-12-01T07:00:00.000Z');
    expect(theirs.body.result).toMatchObject({
      jobs: { pending: 3, failedLast24h: 3, oldestPendingAgeSeconds: older },
      outbox: { pending: await pendingEvents(other.tenant), oldestPendingAgeSeconds: older },
      deadLetters: { open: 3, replaying: 0 },
    });
  });
});
