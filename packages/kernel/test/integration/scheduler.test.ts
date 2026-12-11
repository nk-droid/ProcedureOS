import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Instant, JobSpec, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { txClient, withKernelTx } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { JOB_PAYLOAD_MAX_BYTES, TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { trustedContext } from '../../src/testing/context.js';

/** T02-033: JobScheduler over kernel.enqueue_job / kernel.cancel_job (S02-DR-085/086, PRG-DEC-01). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: 'scheduler.tenant',
      payload: z.strictObject({ n: z.number().int(), text: z.string().max(40_000).optional() }),
      scope: 'TENANT',
      maxAttempts: 4,
      queue: (p) => `sched:${String(p.n)}`,
      handler: () => Promise.resolve(),
    }),
  )
  .register(
    defineTask({
      key: 'scheduler.platform',
      payload: z.strictObject({}),
      scope: 'PLATFORM',
      handler: () => Promise.resolve(),
    }),
  )
  .seal();
const scheduler = new KernelJobScheduler({ tasks, ids });

type StoredJob = {
  task: string;
  key: string | null;
  payload: { data: unknown; __pos: Record<string, unknown> };
  run_at: Date;
  max_attempts: number;
  priority: number;
  queue: string | null;
};

const stored = (where = 'true', params: unknown[] = []) =>
  tdb.postgres.sql<StoredJob>(
    `SELECT t.identifier AS task, j.key, j.payload, j.run_at, j.max_attempts, j.priority,
            q.queue_name AS queue
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
       LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
      WHERE ${where} ORDER BY j.id`,
    params,
    'pos_kernel',
  );

const ctx = (tenantId: TenantId, overrides: Partial<TrustedContext> = {}) =>
  trustedContext({
    tenantId,
    correlationId: ids.next('cor'),
    causationId: 'cmd-cause-1',
    ...overrides,
  });

const inTenant = <T>(tenantId: TenantId, fn: (tx: Tx) => Promise<T>, context = ctx(tenantId)) =>
  tdb.db.withTenantTx(context, {}, fn);

/** One transaction as pos_app, optionally bound to a tenant, with raw SQL. */
async function asApp(
  tenant: string | null,
  text: string,
  params: unknown[] = [],
): Promise<{ id?: string }[]> {
  const client = new pg.Client({ connectionString: tdb.postgres.url('pos_app') });
  await client.connect();
  try {
    await client.query('BEGIN');
    if (tenant !== null) {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    }
    const result = await client.query<{ id?: string }>(text, params);
    await client.query('COMMIT');
    return result.rows;
  } finally {
    await client.end();
  }
}

const invariant = (name: string) => ({ name: 'KernelInvariantError', invariant: `jobs.${name}` });

/** The invariant `prepare` reports for `spec`, or `accepted`. */
const rejection = (spec: JobSpec) => {
  try {
    scheduler.prepare(spec);
    return 'accepted';
  } catch (error) {
    return error instanceof KernelInvariantError ? error.invariant : 'other error';
  }
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.postgres.sql('DELETE FROM graphile_worker._private_jobs', [], 'pos_kernel');
});

describe('schedule (S02-DR-085)', () => {
  it('enqueues in the caller transaction with the kernel envelope and namespaced key', async () => {
    const context = ctx(tenantA);
    await inTenant(
      tenantA,
      (tx) =>
        scheduler.schedule(tx, {
          task: 'scheduler.tenant',
          payload: { n: 7 },
          tenantId: tenantA,
          jobKey: 'timer:tmr_1',
          priority: -5,
        }),
      context,
    );
    const [job] = await stored();
    expect(job).toMatchObject({
      task: 'scheduler.tenant',
      key: `${tenantA}:timer:tmr_1`,
      max_attempts: 3,
      priority: -5,
      queue: 'sched:7',
      payload: {
        data: { n: 7 },
        __pos: {
          v: 1,
          tenantId: tenantA,
          correlationId: context.correlationId,
          causationId: 'cmd-cause-1',
          baseKey: 'timer:tmr_1',
          attempt: 1,
          maxAttempts: 4,
          timeoutMs: 60_000,
          queue: 'sched:7',
          installationId: context.installationId,
          cloudId: context.cloudId,
        },
      },
    });
    expect(job?.payload.__pos['chainId']).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  });

  it('records whom the job acts for and the decision it continues (S03-DR-044)', async () => {
    const user = ctx(tenantA);
    const job = ctx(tenantA, {
      principal: { type: 'SYSTEM_JOB', jobKey: 'chain', onBehalfOf: 'acc-9' },
    });
    const app = ctx(tenantA, { principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' } });
    const spec = { task: 'scheduler.tenant', payload: { n: 2 }, tenantId: tenantA } as const;
    const continuationOf = {
      command: 'applyMigration',
      auditEventId: ids.next('aud'),
      correlationId: user.correlationId,
    };
    await inTenant(
      tenantA,
      (tx) => scheduler.schedule(tx, { ...scheduler.prepare(spec), continuationOf }),
      user,
    );
    await inTenant(tenantA, (tx) => scheduler.schedule(tx, spec), job);
    await inTenant(tenantA, (tx) => scheduler.schedule(tx, spec), app);
    const metas = (await stored()).map((j) => j.payload.__pos);
    expect(metas[0]).toMatchObject({ onBehalfOf: 'account-0001', continuationOf });
    expect(metas[1]).toMatchObject({ onBehalfOf: 'acc-9' });
    expect(metas[1]).not.toHaveProperty('continuationOf');
    expect(metas[2]).not.toHaveProperty('onBehalfOf');

    const malformed = {
      ...continuationOf,
      auditEventId: 'aud_nope' as typeof continuationOf.auditEventId,
    };
    await expect(
      inTenant(tenantA, (tx) =>
        scheduler.schedule(tx, { ...scheduler.prepare(spec), continuationOf: malformed }),
      ),
    ).rejects.toMatchObject(invariant('invalid_continuation'));
  });

  it('leaves no job when the transaction rolls back', async () => {
    await expect(
      inTenant(tenantA, async (tx) => {
        await scheduler.schedule(tx, {
          task: 'scheduler.tenant',
          payload: { n: 1 },
          tenantId: tenantA,
        });
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await stored()).toEqual([]);
  });

  it('keeps one job per key: replace takes the newer payload, unsafe_dedupe keeps the first (S02-AC-030)', async () => {
    const twice = async (jobKeyMode: 'replace' | 'unsafe_dedupe') => {
      for (const n of [1, 2]) {
        await inTenant(tenantA, (tx) =>
          scheduler.schedule(tx, {
            task: 'scheduler.tenant',
            payload: { n },
            tenantId: tenantA,
            jobKey: `dedupe-${jobKeyMode}`,
            jobKeyMode,
          }),
        );
      }
      return stored('j.key = $1', [`${tenantA}:dedupe-${jobKeyMode}`]);
    };
    const replaced = await twice('replace');
    expect(replaced.map((j) => j.payload.data)).toEqual([{ n: 2 }]);
    const deduped = await twice('unsafe_dedupe');
    expect(deduped.map((j) => j.payload.data)).toEqual([{ n: 1 }]);
  });

  it('keeps tenants apart when they use the same key', async () => {
    for (const tenant of [tenantA, tenantB]) {
      await inTenant(tenant, (tx) =>
        scheduler.schedule(tx, {
          task: 'scheduler.tenant',
          payload: { n: 1 },
          tenantId: tenant,
          jobKey: 'shared-key',
        }),
      );
    }
    expect((await stored()).map((j) => j.key).sort()).toEqual(
      [`${tenantA}:shared-key`, `${tenantB}:shared-key`].sort(),
    );
  });

  it('accepts a payload of exactly 32 KiB and throws above it', async () => {
    // {"n":1,"text":"…"} is 17 bytes of JSON around the text.
    const text = (bytes: number) => 'x'.repeat(bytes - 17);
    await inTenant(tenantA, (tx) =>
      scheduler.schedule(tx, {
        task: 'scheduler.tenant',
        payload: { n: 1, text: text(JOB_PAYLOAD_MAX_BYTES) },
        tenantId: tenantA,
      }),
    );
    expect(
      rejection({
        task: 'scheduler.tenant',
        payload: { n: 1, text: text(JOB_PAYLOAD_MAX_BYTES + 1) },
        tenantId: tenantA,
      }),
    ).toBe('jobs.payload_too_large');
    expect(await stored()).toHaveLength(1);
  });

  it('throws for a TENANT task without a tenant, and for a tenant other than the transaction’s', async () => {
    await expect(
      inTenant(tenantA, (tx) =>
        scheduler.schedule(tx, { task: 'scheduler.tenant', payload: { n: 1 } }),
      ),
    ).rejects.toMatchObject(invariant('tenant_required'));
    await expect(
      inTenant(tenantA, (tx) =>
        scheduler.schedule(tx, { task: 'scheduler.tenant', payload: { n: 1 }, tenantId: tenantB }),
      ),
    ).rejects.toMatchObject(invariant('tenant_mismatch'));
    expect(await stored()).toEqual([]);
  });

  it('throws for unknown tasks, invalid payloads and out-of-range options', () => {
    const base = { task: 'scheduler.tenant', payload: { n: 1 }, tenantId: tenantA };
    const cases: [JobSpec, string][] = [
      [{ ...base, task: 'scheduler.unknown' }, 'unknown_task'],
      [{ ...base, payload: { n: 'one' } }, 'invalid_payload'],
      [{ ...base, payload: { n: 1, extra: true } }, 'invalid_payload'],
      [{ ...base, tenantId: 'acme' as TenantId }, 'invalid_tenant'],
      [{ ...base, runAt: 'tomorrow' as Instant }, 'invalid_run_at'],
      [{ ...base, jobKey: 'has#hash' }, 'invalid_job_key'],
      [{ ...base, jobKeyMode: 'merge' as 'replace' }, 'invalid_job_key_mode'],
      [{ ...base, maxAttempts: 26 }, 'invalid_max_attempts'],
      [{ ...base, priority: 1001 }, 'invalid_priority'],
      [{ ...base, queue: 'bad queue' }, 'invalid_queue'],
      [{ ...base, backoff: { baseMs: 0, capMs: 10 } }, 'invalid_backoff'],
      [{ ...base, timeoutMs: 10 }, 'invalid_timeout'],
      [{ task: 'scheduler.platform', payload: {}, tenantId: tenantA }, 'platform_tenant'],
    ];
    expect(cases.map(([spec]) => rejection(spec))).toEqual(cases.map(([, name]) => `jobs.${name}`));
  });

  it('schedules platform jobs and tenant jobs from kernel transactions only with their origin', async () => {
    await expect(
      inTenant(tenantA, (tx) =>
        scheduler.schedule(tx, { task: 'scheduler.platform', payload: {} }),
      ),
    ).rejects.toMatchObject(invariant('platform_needs_kernel_tx'));
    const correlationId = ids.next('cor');
    await withKernelTx(tdb.db, async (tx) => {
      await scheduler.schedule(tx, { task: 'scheduler.platform', payload: {}, jobKey: 'sweep' });
      await scheduler.schedule(
        tx,
        { task: 'scheduler.tenant', payload: { n: 3 }, tenantId: tenantB, jobKey: 'evt:1' },
        { correlationId, causationId: 'obx_cause' },
      );
    });
    const jobs = await stored();
    expect(jobs.map((j) => j.key)).toEqual(['platform:sweep', `${tenantB}:evt:1`]);
    expect(jobs[0]?.payload.__pos).toMatchObject({ tenantId: null, causationId: null });
    expect(jobs[1]?.payload.__pos).toMatchObject({
      tenantId: tenantB,
      correlationId,
      causationId: 'obx_cause',
    });
    expect(jobs[1]?.payload.__pos).not.toHaveProperty('installationId');
  });

  it('runs a past runAt at once: run_at is kept as given', async () => {
    const runAt = '2026-01-01T00:00:00.000Z';
    await inTenant(tenantA, (tx) =>
      scheduler.schedule(tx, {
        task: 'scheduler.tenant',
        payload: { n: 1 },
        tenantId: tenantA,
        runAt: runAt as Instant,
      }),
    );
    expect((await stored())[0]?.run_at.toISOString()).toBe(runAt);
  });
});

describe('cancel (S02-DR-086)', () => {
  const schedule = (tenant: TenantId, jobKey: string) =>
    inTenant(tenant, (tx) =>
      scheduler.schedule(tx, {
        task: 'scheduler.tenant',
        payload: { n: 1 },
        tenantId: tenant,
        jobKey,
      }),
    );
  const cancel = (tenant: TenantId, jobKey: string) =>
    inTenant(tenant, (tx) => scheduler.cancel(tx, jobKey));

  it('removes a pending job and reports false once it is gone', async () => {
    await schedule(tenantA, 'cancel-me');
    expect(await cancel(tenantA, 'cancel-me')).toBe(true);
    expect(await stored()).toEqual([]);
    expect(await cancel(tenantA, 'cancel-me')).toBe(false);
  });

  it('reports false and keeps the job while it is locked by a worker', async () => {
    await schedule(tenantA, 'running');
    await tdb.postgres.sql(
      "UPDATE graphile_worker._private_jobs SET locked_at = now(), locked_by = 'w1'",
      [],
      'pos_kernel',
    );
    expect(await cancel(tenantA, 'running')).toBe(false);
    expect(await stored()).toHaveLength(1);
  });

  it('removes the scheduled retry of a logical job', async () => {
    await withKernelTx(tdb.db, (tx) =>
      txClient(tx).query(
        `SELECT kernel.enqueue_job('scheduler.tenant', $1::jsonb, NULL, 'chain-1#a3', 'replace', NULL, NULL, 3)`,
        [JSON.stringify({ data: { n: 1 }, __pos: { tenantId: tenantA } })],
      ),
    );
    expect(await stored()).toHaveLength(1);
    expect(await cancel(tenantA, 'chain-1')).toBe(true);
    expect(await stored()).toEqual([]);
  });

  it('cannot reach another tenant’s job with the same key', async () => {
    await schedule(tenantB, 'other');
    expect(await cancel(tenantA, 'other')).toBe(false);
    expect(await stored()).toHaveLength(1);
  });
});

describe('pos_app grants (PRG-DEC-01)', () => {
  const envelope = (tenant: string | null) =>
    JSON.stringify({ data: {}, __pos: { tenantId: tenant } });
  const enqueue =
    "SELECT kernel.enqueue_job('scheduler.tenant', $1::jsonb, NULL, NULL, NULL, NULL, NULL, 3) AS id";

  it('enqueues through kernel.enqueue_job but cannot touch graphile_worker directly', async () => {
    const [row] = await asApp(tenantA, enqueue, [envelope(tenantA)]);
    expect(Number(row?.id)).toBeGreaterThan(0);
    expect(await stored()).toHaveLength(1);

    const denied = async (sql: string) => {
      try {
        await asApp(tenantA, sql);
        return { sql, code: 'allowed' };
      } catch (error) {
        return { sql, code: (error as { code?: string }).code };
      }
    };
    const direct = [
      'SELECT * FROM graphile_worker._private_jobs',
      'SELECT * FROM graphile_worker.jobs',
      "INSERT INTO graphile_worker._private_jobs (task_id, payload) VALUES (1, '{}')",
      'DELETE FROM graphile_worker._private_jobs',
      "SELECT graphile_worker.add_job('scheduler.tenant', '{}'::json)",
      "SELECT graphile_worker.remove_job('x')",
    ];
    const results = [];
    for (const sql of direct) results.push(await denied(sql));
    expect(results).toEqual(direct.map((sql) => ({ sql, code: '42501' })));
  });

  it('enqueues only for the bound tenant and never unbound', async () => {
    await expect(asApp(tenantA, enqueue, [envelope(tenantB)])).rejects.toMatchObject({
      code: '42501',
      message: 'POS_JOB_TENANT_MISMATCH',
    });
    await expect(asApp(tenantA, enqueue, [envelope(null)])).rejects.toMatchObject({
      message: 'POS_JOB_TENANT_MISMATCH',
    });
    await expect(asApp(null, enqueue, [envelope(tenantA)])).rejects.toMatchObject({
      message: 'POS_JOB_TENANT_UNBOUND',
    });
    await expect(asApp(null, "SELECT kernel.cancel_job('k')")).rejects.toMatchObject({
      message: 'POS_JOB_TENANT_UNBOUND',
    });
    await expect(
      asApp(tenantA, "SELECT kernel.cancel_job('k', $1)", [tenantB]),
    ).rejects.toMatchObject({ message: 'POS_JOB_TENANT_MISMATCH' });
    expect(await stored()).toEqual([]);
  });

  it('validates its arguments', async () => {
    const call = (task: string, payload: string, key: string | null, queue: string | null) =>
      asApp(tenantA, 'SELECT kernel.enqueue_job($1, $2::jsonb, NULL, $3, NULL, $4, NULL, 3)', [
        task,
        payload,
        key,
        queue,
      ]);
    await expect(call('Bad Task', envelope(tenantA), null, null)).rejects.toMatchObject({
      message: 'POS_JOB_INVALID_TASK',
    });
    await expect(call('a.b', '{"__pos":{}}', null, null)).rejects.toMatchObject({
      message: 'POS_JOB_INVALID_PAYLOAD',
    });
    await expect(call('a.b', envelope(tenantA), 'with space', null)).rejects.toMatchObject({
      message: 'POS_JOB_INVALID_KEY',
    });
    await expect(call('a.b', envelope(tenantA), null, 'bad queue')).rejects.toMatchObject({
      message: 'POS_JOB_INVALID_QUEUE',
    });
    const big = JSON.stringify({ data: { s: 'x'.repeat(70_000) }, __pos: { tenantId: tenantA } });
    await expect(call('a.b', big, null, null)).rejects.toMatchObject({
      message: 'POS_JOB_PAYLOAD_TOO_LARGE',
    });
    expect(await stored()).toEqual([]);
  });

  it('is owned by pos_kernel with a pinned search_path and executable by pos_app only', async () => {
    const rows = await tdb.postgres.sql<{
      proname: string;
      owner: string;
      secdef: boolean;
      config: string[];
      executors: string[];
    }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef,
              p.proconfig AS config,
              array(SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END
                      FROM aclexplode(p.proacl) a
                     WHERE a.privilege_type = 'EXECUTE'
                     ORDER BY 1) AS executors
         FROM pg_proc p
        WHERE p.pronamespace = 'kernel'::regnamespace
          AND p.proname IN ('enqueue_job', 'cancel_job')
        ORDER BY p.proname`,
    );
    const expected = {
      owner: 'pos_kernel',
      secdef: true,
      config: ['search_path=pg_catalog, pg_temp'],
      executors: ['pos_app', 'pos_kernel'],
    };
    expect(rows).toEqual([
      { proname: 'cancel_job', ...expected },
      { proname: 'enqueue_job', ...expected },
    ]);
    const [analytics] = await tdb.postgres.sql<{ allowed: boolean }>(
      "SELECT has_function_privilege('pos_analytics_ro', 'kernel.cancel_job(text, text)', 'EXECUTE') AS allowed",
    );
    expect(analytics?.allowed).toBe(false);
    const [create] = await tdb.postgres.sql<{ allowed: boolean }>(
      "SELECT has_schema_privilege('pos_kernel', 'kernel', 'CREATE') AS allowed",
    );
    expect(create?.allowed).toBe(false);
  });
});
