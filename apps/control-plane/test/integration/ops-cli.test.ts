import { Buffer } from 'node:buffer';
import { UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXIT, run } from '../../src/ops-cli.js';

/**
 * T02-035: `pos-ops dlq …` over the database as the worker's credentials reach it (S02 design
 * §4.8, S02-DR-094): operators list, replay and discard platform items and never a tenant's.
 */
const ids = new UlidGenerator();
const REASON = 'Superseded by the nightly rebuild';
const PURGE_TASK = 'kernel.idempotency.purge';

let tdb: TestDatabase;
let env: Record<string, string>;

beforeAll(async () => {
  tdb = await createTestDatabase();
  env = {
    POS_ENV: 'local',
    POS_INSTANCE_ID: 'vitest',
    DB_SSL_MODE: 'disable',
    TELEMETRY_PSEUDONYM_SALT: Buffer.alloc(32, 7).toString('base64'),
    DATABASE_URL_APP: tdb.postgres.url('pos_app'),
    DATABASE_URL_KERNEL: tdb.postgres.url('pos_kernel'),
  };
});

afterAll(async () => {
  await tdb.stop();
});

async function ops(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, env, {
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  const lines = out
    .join('')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { code, lines, stderr: err.join('') };
}

/** A dead-lettered `kernel.idempotency.purge` run; `null` tenant: a platform item. */
async function seedItem(tenantId: string | null, task = PURGE_TASK): Promise<string> {
  const id = ids.next('dlq');
  await tdb.postgres.sql(
    `INSERT INTO kernel.dead_letter_items
       (id, tenant_id, source_kind, task, job_key, original_payload, attempts, first_failed_at,
        last_failed_at, last_error_code, last_error_class, error_fingerprint, correlation_id,
        created_at, updated_at)
     VALUES ($1, $2, 'JOB', $3, 'cron-run', '{}'::jsonb, 3, now(), now(), 'TASK_TIMEOUT',
             'TIMEOUT', $4, $5, now(), now())`,
    [id, tenantId, task, `sha256:${'0'.repeat(64)}`, ids.next('cor')],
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
  }>(
    `SELECT status, revision::text, replay_count, resolution_note, resolved_by
       FROM kernel.dead_letter_items WHERE id = $1`,
    [id],
  );
  return row;
};

const replayJobs = (id: string) =>
  tdb.postgres.sql<{ key: string; task: string; payload: { __pos?: Record<string, unknown> } }>(
    `SELECT jobs.key, tasks.identifier AS task, jobs.payload
       FROM graphile_worker._private_jobs jobs
       JOIN graphile_worker._private_tasks tasks ON tasks.id = jobs.task_id
      WHERE jobs.key LIKE $1`,
    [`%replay:${id}:%`],
  );

describe('pos-ops dlq against the database', () => {
  it('lists platform items only, newest first, without their payloads', async () => {
    const older = await seedItem(null);
    const tenantItem = await seedItem(ids.next('tnt'));
    const newer = await seedItem(null);

    const listed = await ops('dlq', 'list', '--platform', '--status', 'OPEN');
    expect(listed.code).toBe(EXIT.ok);
    const listedIds = listed.lines.map((line) => (line['item'] as { id: string }).id);
    expect(listedIds.indexOf(newer)).toBeLessThan(listedIds.indexOf(older));
    expect(listedIds).not.toContain(tenantItem);
    expect(listed.lines.every((line) => line['event'] === 'ops.dlq.item')).toBe(true);
    expect(JSON.stringify(listed.lines)).not.toContain('originalPayload');

    const limited = await ops('dlq', 'list', '--platform', '--limit', '1');
    expect(limited.lines).toHaveLength(1);
  });

  it('replays a platform item once as replay:<dlqId>:1, and refuses a second replay', async () => {
    const id = await seedItem(null);

    const replayed = await ops('dlq', 'replay', id, '--platform', '--operator', 'oncall-ana');
    expect(replayed.code).toBe(EXIT.ok);
    expect(replayed.lines).toEqual([
      expect.objectContaining({
        event: 'ops.action',
        action: 'kernel.dlq.replay',
        principalRef: 'ops:oncall-ana',
        dlqId: id,
        task: PURGE_TASK,
        before: { status: 'OPEN', revision: 1 },
        after: { status: 'REPLAYING', revision: 2 },
        jobKey: `replay:${id}:1`,
      }),
    ]);
    expect(await itemRow(id)).toMatchObject({ status: 'REPLAYING', replay_count: 1 });
    const jobs = await replayJobs(id);
    expect(jobs.map((job) => [job.key.endsWith(`replay:${id}:1`), job.task])).toEqual([
      [true, PURGE_TASK],
    ]);
    expect(jobs[0]?.payload.__pos).toMatchObject({ dlqId: id, causationId: id });

    const again = await ops('dlq', 'replay', id, '--platform', '--operator', 'oncall-ana');
    expect(again.code).toBe(EXIT.refused);
    expect(again.stderr).toContain('DLQ_NOT_OPEN');
    expect(await replayJobs(id)).toHaveLength(1);
  });

  it('discards a platform item with the operator and reason recorded', async () => {
    const id = await seedItem(null);

    const discarded = await ops(
      'dlq',
      'discard',
      id,
      '--platform',
      '--operator',
      'oncall-ana',
      '--reason',
      REASON,
    );
    expect(discarded.code).toBe(EXIT.ok);
    expect(discarded.lines).toEqual([
      expect.objectContaining({
        event: 'ops.action',
        action: 'kernel.dlq.discard',
        after: { status: 'DISCARDED', revision: 2 },
      }),
    ]);
    expect(await itemRow(id)).toMatchObject({
      status: 'DISCARDED',
      resolution_note: REASON,
      resolved_by: 'ops:oncall-ana',
    });
  });

  it('never reaches a tenant item', async () => {
    const id = await seedItem(ids.next('tnt'));

    const replayed = await ops('dlq', 'replay', id, '--platform', '--operator', 'oncall-ana');
    expect(replayed.code).toBe(EXIT.notFound);
    const discarded = await ops(
      'dlq',
      'discard',
      id,
      '--platform',
      '--operator',
      'oncall-ana',
      '--reason',
      REASON,
    );
    expect(discarded.code).toBe(EXIT.notFound);
    expect(await itemRow(id)).toMatchObject({ status: 'OPEN', revision: '1' });
    expect(await replayJobs(id)).toEqual([]);
  });

  it('refuses a task this process does not know', async () => {
    const id = await seedItem(null, 'retired.platform-task');

    const replayed = await ops('dlq', 'replay', id, '--platform', '--operator', 'oncall-ana');
    expect(replayed.code).toBe(EXIT.refused);
    expect(replayed.stderr).toContain('DLQ_TASK_UNKNOWN');
    expect(await itemRow(id)).toMatchObject({ status: 'OPEN', revision: '1' });
  });
});
