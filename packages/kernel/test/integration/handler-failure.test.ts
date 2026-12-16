import type { TrustedContext } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { DomainRejection } from '../../src/pipeline/domain-rejection.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  PROCEDURE_SQL,
  auditRows,
  commandBus,
  envelope,
  idempotencyRows,
  ids,
  jobRows,
  outboxRows,
  procedureRepository,
  procedureRows,
  userContext,
} from './fixtures/command-bus.js';
import type { BusHarness } from './fixtures/command-bus.js';

/**
 * T02-018: a command that fails after writing leaves no state, `COMMAND`, event, job or
 * idempotency row, and one `REJECTION` row in its own transaction (S02-AC-015, E-14, E-26).
 */
let tdb: TestDatabase;
let h: BusHarness;
const procedures = procedureRepository();

type Failure = 'error' | 'domain' | 'deadline';

/** Writes a procedure, an event, a transition and a job, then fails as asked. */
const writeThenFail = defineCommand({
  name: 'writeThenFail',
  payload: z.strictObject({ failure: z.enum(['error', 'domain', 'deadline', 'none']) }),
  result: z.null(),
  permission: 'procedure.author',
  async handler(ctx, payload) {
    const id = ctx.ids.next('prc');
    await procedures.insert(ctx.tx, { id, state: 'DRAFT', title: 'Doomed' });
    ctx.transition({
      aggregate: { type: 'procedure', id },
      before: null,
      after: { state: 'DRAFT', revision: 1 },
    });
    ctx.emit({
      eventType: 'ProcedureCreated',
      schemaVersion: 1,
      aggregate: { type: 'procedure', id, revision: 1 },
      data: { procedureId: id },
    });
    ctx.schedule({ task: 'procedures.index', payload: { procedureId: id } });
    switch (payload.failure) {
      case 'error':
        throw new Error('handler bug');
      case 'domain':
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [{ path: 'payload.failure', code: 'CUSTOM:NOT_NOW', message: 'not now' }],
          reason: 'NOT_NOW',
        });
      case 'deadline':
        // Waits for the request deadline, as a handler stuck behind a slow statement would.
        await new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
        return { result: null, revisions: {} };
      case 'none':
        return { result: null, revisions: { [`procedure:${id}`]: 1 } };
    }
  },
});

const hugeResult = defineCommand({
  name: 'hugeResult',
  payload: z.strictObject({}),
  result: z.strictObject({ blob: z.string() }),
  permission: 'procedure.author',
  async handler(ctx) {
    await procedures.insert(ctx.tx, { id: ctx.ids.next('prc'), state: 'DRAFT', title: 'Big' });
    return { result: { blob: 'x'.repeat(70 * 1024) }, revisions: {} };
  },
});

const registry = new CommandRegistry().register(writeThenFail).register(hugeResult).seal();

async function refused(
  bus: BusHarness,
  ctx: TrustedContext,
  body: ReturnType<typeof envelope>,
  signal?: AbortSignal,
): Promise<StageRejection> {
  const error: unknown = await bus.bus
    .execute({ routeName: body.command, body, ctx, ...(signal === undefined ? {} : { signal }) })
    .then(
      () => undefined,
      (e: unknown) => e,
    );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

/**
 * Nothing of the command survived: no state, command rows, events, jobs or idempotency record;
 * only its `REJECTION` row and `CommandRejected` event (T02-019).
 */
async function expectNothingWritten(
  ctx: TrustedContext,
  body: ReturnType<typeof envelope>,
): Promise<void> {
  expect(await procedureRows(tdb, ctx.tenantId)).toEqual([]);
  const events = await outboxRows(tdb, ctx.correlationId);
  expect(events.map((row) => row.event_type)).toEqual(['CommandRejected']);
  expect(await jobRows(tdb, ctx.correlationId)).toEqual([]);
  expect(await idempotencyRows(tdb, body.idempotencyKey)).toEqual([]);
  const audits = await auditRows(tdb, ctx.correlationId);
  expect(audits.map((row) => row.kind)).toEqual(['REJECTION']);
}

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL] });
  h = commandBus(tdb, registry);
});

afterAll(async () => {
  await tdb.stop();
});

describe('a handler that throws after writing (S02-AC-015)', () => {
  it('rolls everything back and records a REJECTION with result ERROR', async () => {
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('writeThenFail', { failure: 'error' });

    const rejection = await refused(h, ctx, body);

    expect([rejection.stage, rejection.code]).toEqual(['S12', 'INTERNAL_ERROR']);
    await expectNothingWritten(ctx, body);
    const [row] = await auditRows(tdb, ctx.correlationId);
    expect(row).toMatchObject({
      action: 'writeThenFail',
      result: 'ERROR',
      error_code: 'INTERNAL_ERROR',
      rejection_stage: 'S12',
      command_id: body.commandId,
      request_hash: expect.stringMatching(/^sha256:/) as string,
      payload: null,
    });
    expect(h.completed.at(-1)).toMatchObject({
      command: 'writeThenFail',
      result: 'REJECTED',
      code: 'INTERNAL_ERROR',
      stage: 'S12',
    });
  });

  it('answers a domain rejection with its code and audits its field paths only', async () => {
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('writeThenFail', { failure: 'domain' });

    const rejection = await refused(h, ctx, body);

    expect([rejection.stage, rejection.code, rejection.reason]).toEqual([
      'S12',
      'PRECONDITION_FAILED',
      'NOT_NOW',
    ]);
    await expectNothingWritten(ctx, body);
    const [row] = await auditRows(tdb, ctx.correlationId);
    expect(row).toMatchObject({
      result: 'REJECTED',
      error_code: 'PRECONDITION_FAILED',
      field_errors: [{ path: 'payload.failure', code: 'CUSTOM:NOT_NOW' }],
    });
  });

  it('then lets the same key succeed', async () => {
    const ctx = userContext(ids.next('tnt'));
    const failing = envelope('writeThenFail', { failure: 'error' });
    await refused(h, ctx, failing);

    const retried = { ...failing, payload: { failure: 'none' } };
    const response = await h.bus.execute({ routeName: retried.command, body: retried, ctx });

    expect(response.status).toBe(200);
    expect(await procedureRows(tdb, ctx.tenantId)).toHaveLength(1);
  });
});

describe('a job that cannot be enqueued (E-14)', () => {
  it('rolls the command back', async () => {
    const failing = commandBus(tdb, registry, ({ scheduler }) => ({
      jobs: {
        prepare: (spec) => scheduler.prepare(spec),
        schedule: async (tx, spec, origin) => {
          await scheduler.schedule(tx, spec, origin);
          throw new Error('add_job failed');
        },
      },
    }));
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('writeThenFail', { failure: 'none' });

    const rejection = await refused(failing, ctx, body);

    expect([rejection.stage, rejection.code]).toEqual(['S13', 'INTERNAL_ERROR']);
    await expectNothingWritten(ctx, body);
  });
});

describe('a result over 64 KiB (E-26)', () => {
  it('is a definition defect: nothing is written and the invariant is reported', async () => {
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('hugeResult', {});

    const rejection = await refused(h, ctx, body);

    expect([rejection.stage, rejection.code, rejection.reason]).toEqual([
      'S13',
      'INTERNAL_ERROR',
      'idempotency.response_too_large',
    ]);
    expect(h.invariants).toContain('idempotency.response_too_large');
    await expectNothingWritten(ctx, body);
  });
});

describe('the request deadline (S02-DR-029)', () => {
  it('aborts the handler, rolls back and records the timeout', async () => {
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('writeThenFail', { failure: 'deadline' satisfies Failure });
    const deadline = new AbortController();
    setTimeout(() => {
      deadline.abort(new Error('deadline'));
    }, 100);

    const rejection = await refused(h, ctx, body, deadline.signal);

    expect([rejection.stage, rejection.code, rejection.messageKey, rejection.reason]).toEqual([
      'S12',
      'DEPENDENCY_UNAVAILABLE',
      'pos.error.timeout',
      'DEADLINE',
    ]);
    await expectNothingWritten(ctx, body);
    const [row] = await auditRows(tdb, ctx.correlationId);
    expect(row).toMatchObject({ result: 'ERROR', rejection_stage: 'S12' });
  });
});
