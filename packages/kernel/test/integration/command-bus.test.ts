import type { PrefixedId, TrustedContext } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { DomainRejection } from '../../src/pipeline/domain-rejection.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  NOW,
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
  seedProcedure,
  userContext,
} from './fixtures/command-bus.js';
import type { BusHarness } from './fixtures/command-bus.js';

/** T02-018: S12–S15 on success, replay and joined dispatch (S02-AC-016, S02-DR-023/025/027). */
let tdb: TestDatabase;
let h: BusHarness;
const procedures = procedureRepository();

const createProcedure = defineCommand({
  name: 'createProcedure',
  payload: z.strictObject({ title: z.string().min(1).max(200), note: z.string().max(200) }),
  result: z.strictObject({ procedureId: z.string() }),
  permission: 'procedure.author',
  // Only the title is audited; the note stays out of the audit log.
  auditPayload: z.object({ title: z.string().max(200) }),
  auditRefs: (_payload, result) => ({ procedureId: result.procedureId as PrefixedId<'prc'> }),
  async handler(ctx, payload) {
    const id = ctx.ids.next('prc');
    await procedures.insert(ctx.tx, { id, state: 'DRAFT', title: payload.title });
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
    return { result: { procedureId: id }, revisions: { [`procedure:${id}`]: 1 } };
  },
});

const publishProcedure = defineCommand({
  name: 'publishProcedure',
  payload: z.strictObject({ procedureId: z.string().max(64) }),
  result: z.null(),
  permission: 'procedure.author',
  requireExpected: true,
  resource: (_tx, payload) =>
    Promise.resolve({ ref: { kind: 'PROCEDURE' as const, id: payload.procedureId } }),
  async handler(ctx, payload) {
    const id = payload.procedureId;
    const locked = ctx.locked.get(`procedure:${id}`);
    if (locked === undefined) throw new DomainRejection('PRECONDITION_FAILED');
    await procedures.updateWithRevision(ctx.tx, id, locked.revision, { state: 'PUBLISHED' });
    const revision = locked.revision + 1;
    ctx.transition({
      aggregate: { type: 'procedure', id },
      before: { state: 'DRAFT', revision: locked.revision },
      after: { state: 'PUBLISHED', revision },
    });
    return {
      result: null,
      revisions: { [`procedure:${id}`]: revision },
      accepted: true,
    };
  },
});

const approveMigration = defineCommand({
  name: 'approveMigration',
  payload: z.strictObject({ procedureId: z.string().max(64) }),
  result: z.null(),
  permission: 'migration.approve',
  controlled: true,
  handler(ctx, payload) {
    ctx.schedule(
      { task: 'procedures.index', payload: { procedureId: payload.procedureId } },
      { continuation: 'applyMigration' },
    );
    return Promise.resolve({ result: null, revisions: {} });
  },
});

const refuseProcedure = defineCommand({
  name: 'refuseProcedure',
  payload: z.strictObject({ title: z.string().max(200) }),
  result: z.null(),
  permission: 'procedure.author',
  async handler(ctx, payload) {
    await procedures.insert(ctx.tx, {
      id: ctx.ids.next('prc'),
      state: 'DRAFT',
      title: payload.title,
    });
    throw new DomainRejection('PRECONDITION_FAILED', { reason: 'NOT_ALLOWED_NOW' });
  },
});

const registry = new CommandRegistry()
  .register(createProcedure)
  .register(publishProcedure)
  .register(approveMigration)
  .register(refuseProcedure)
  .seal();

const execute = (ctx: TrustedContext, body: ReturnType<typeof envelope>) =>
  h.bus.execute({ routeName: body.command, body, ctx });

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL] });
  h = commandBus(tdb, registry);
});

afterAll(async () => {
  await tdb.stop();
});

describe('a successful command', () => {
  it('writes state, COMMAND, TRANSITION, events, jobs and the idempotency record in one transaction (S02-AC-016)', async () => {
    const tenantId = ids.next('tnt');
    const ctx = userContext(tenantId);
    const body = envelope('createProcedure', { title: 'Line clearance', note: 'internal' });

    const response = await execute(ctx, body);

    const [procedure] = await procedureRows(tdb, tenantId);
    expect(procedure).toMatchObject({ state: 'DRAFT', title: 'Line clearance', revision: 1 });
    const id = procedure?.id ?? '';
    expect(response).toEqual({
      status: 200,
      replayed: false,
      body: {
        ok: true,
        result: { procedureId: id },
        correlationId: ctx.correlationId,
        revisions: { [`procedure:${id}`]: 1 },
      },
    });

    const audits = await auditRows(tdb, ctx.correlationId);
    expect(audits.map((row) => [row.kind, row.action])).toEqual([
      ['COMMAND', 'createProcedure'],
      ['TRANSITION', 'createProcedure'],
    ]);
    const [command, transition] = audits;
    expect(command).toMatchObject({
      result: 'SUCCEEDED',
      command_id: body.commandId,
      request_hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as string,
      evaluated_principal: 'user:account-0001',
      authz_reasons: ['GRANT_VIA_ROLE'],
      procedure_id: id,
      payload: { title: 'Line clearance' },
      payload_schema: 'createProcedure@1',
    });
    expect(transition).toMatchObject({
      aggregate_type: 'procedure',
      aggregate_id: id,
      aggregate_revision: '1',
      before_ref: null,
      after_ref: { state: 'DRAFT', revision: 1 },
    });
    expect(audits.map((row) => row.occurred_at.toISOString())).toEqual([NOW, NOW]);

    const events = await outboxRows(tdb, ctx.correlationId);
    expect(events.map((row) => [row.event_type, row.aggregate_id])).toEqual([
      ['ProcedureCreated', id],
    ]);
    expect(events[0]?.envelope).toMatchObject({ occurredAt: NOW, data: { procedureId: id } });

    const jobs = await jobRows(tdb, ctx.correlationId);
    expect(jobs.map((job) => job.task)).toEqual(['procedures.index']);
    expect(jobs[0]?.payload.__pos).toMatchObject({ tenantId, onBehalfOf: 'account-0001' });
    expect(jobs[0]?.payload.__pos).not.toHaveProperty('continuationOf');

    const [record] = await idempotencyRows(tdb, body.idempotencyKey);
    expect(record).toMatchObject({ response_status: 200, response_body: response.body });

    // One transaction: every row carries the same xmin.
    const xmins = new Set([
      procedure?.xmin,
      ...audits.map((row) => row.xmin),
      ...events.map((row) => row.xmin),
      ...jobs.map((row) => row.xmin),
      record?.xmin,
    ]);
    expect(xmins.size).toBe(1);
    expect(h.completed.at(-1)).toMatchObject({
      command: 'createProcedure',
      result: 'SUCCEEDED',
      correlationId: ctx.correlationId,
      // For tenant usage (S02-DR-126): the rows it wrote, as committed.
      tenantId: ctx.tenantId,
      auditRows: audits.length,
    });
  });

  it('answers 202 for accepted work and audits the target at its new revision', async () => {
    const tenantId = ids.next('tnt');
    const id = await seedProcedure(tdb, tenantId, 4);
    const ctx = userContext(tenantId);
    const body = envelope(
      'publishProcedure',
      { procedureId: id },
      { expected: [{ aggregate: 'procedure', id, revision: 4 }] },
    );

    const response = await execute(ctx, body);

    expect(response.status).toBe(202);
    expect(response.body.revisions).toEqual({ [`procedure:${id}`]: 5 });
    expect(await procedureRows(tdb, tenantId)).toMatchObject([{ state: 'PUBLISHED', revision: 5 }]);
    const audits = await auditRows(tdb, ctx.correlationId);
    expect(audits.map((row) => [row.kind, row.aggregate_type, row.aggregate_revision])).toEqual([
      ['COMMAND', 'procedure', '5'],
      ['TRANSITION', 'procedure', '5'],
    ]);
    expect(audits[0]).toMatchObject({ aggregate_id: id, payload: null, payload_schema: null });
  });

  it('carries a controlled decision into the jobs that continue it (S03-DR-044)', async () => {
    const tenantId = ids.next('tnt');
    const ctx = userContext(tenantId);
    await execute(ctx, envelope('approveMigration', { procedureId: ids.next('prc') }));

    const [command] = await auditRows(tdb, ctx.correlationId);
    expect(command).toMatchObject({ kind: 'COMMAND', controlled: true });
    const [job] = await jobRows(tdb, ctx.correlationId);
    expect(job?.payload.__pos).toMatchObject({
      onBehalfOf: 'account-0001',
      continuationOf: {
        command: 'applyMigration',
        auditEventId: command?.id,
        correlationId: ctx.correlationId,
      },
    });
  });
});

describe('a replayed command (S02-DR-042)', () => {
  it('answers with the stored response and writes nothing', async () => {
    const tenantId = ids.next('tnt');
    const first = userContext(tenantId);
    const body = envelope('createProcedure', { title: 'Torque check', note: '' });
    const original = await execute(first, body);

    const again = userContext(tenantId);
    const replay = await execute(again, body);

    expect(replay).toEqual({ ...original, replayed: true });
    expect(replay.body.correlationId).toBe(first.correlationId);
    expect(await procedureRows(tdb, tenantId)).toHaveLength(1);
    expect(await auditRows(tdb, again.correlationId)).toEqual([]);
    expect(await outboxRows(tdb, again.correlationId)).toEqual([]);
    expect(h.completed.at(-1)).toMatchObject({ result: 'REPLAYED', auditRows: 0 });
  });
});

describe('joined dispatch (S02 design §5.3)', () => {
  it('commits with the caller and rolls a rejected command back to its savepoint', async () => {
    const tenantId = ids.next('tnt');
    const outer = userContext(tenantId);
    const created = userContext(tenantId);
    const refused = userContext(tenantId);

    const outcomes = await tdb.db.withTenantTx(outer, {}, async (tx) => [
      await h.bus.dispatch(created, envelope('createProcedure', { title: 'Joined', note: '' }), {
        tx,
      }),
      await h.bus.dispatch(refused, envelope('refuseProcedure', { title: 'Refused' }), { tx }),
    ]);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false]);
    const rejected = outcomes[1];
    expect(rejected?.ok === false && [rejected.rejection.stage, rejected.rejection.code]).toEqual([
      'S12',
      'PRECONDITION_FAILED',
    ]);
    expect(await procedureRows(tdb, tenantId)).toMatchObject([{ title: 'Joined' }]);
    expect((await auditRows(tdb, created.correlationId)).map((row) => row.kind)).toEqual([
      'COMMAND',
      'TRANSITION',
    ]);
    const refusal = await auditRows(tdb, refused.correlationId);
    expect(refusal.map((row) => [row.kind, row.action, row.rejection_stage])).toEqual([
      ['REJECTION', 'refuseProcedure', 'S12'],
    ]);
  });

  it('is undone with the caller, rejection included', async () => {
    const tenantId = ids.next('tnt');
    const outer = userContext(tenantId);
    const created = userContext(tenantId);
    const refused = userContext(tenantId);

    const error = await tdb.db
      .withTenantTx(outer, {}, async (tx) => {
        await h.bus.dispatch(created, envelope('createProcedure', { title: 'Gone', note: '' }), {
          tx,
        });
        await h.bus.dispatch(refused, envelope('refuseProcedure', { title: 'Gone' }), { tx });
        throw new Error('caller failed');
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(error).toMatchObject({ message: 'caller failed' });
    expect(await procedureRows(tdb, tenantId)).toEqual([]);
    expect(await auditRows(tdb, created.correlationId)).toEqual([]);
    expect(await auditRows(tdb, refused.correlationId)).toEqual([]);
  });

  it('rethrows contention for the caller to retry and leaves nothing behind', async () => {
    const tenantId = ids.next('tnt');
    const outer = userContext(tenantId);
    const conflicted = defineCommand({
      name: 'conflictedJoin',
      payload: z.strictObject({}),
      result: z.null(),
      permission: 'procedure.author',
      handler: () =>
        Promise.reject(Object.assign(new Error('could not serialize access'), { code: '40001' })),
    });
    const joined = commandBus(tdb, new CommandRegistry().register(conflicted).seal());
    const inner = userContext(tenantId);

    const error = await tdb.db
      .withTenantTx(outer, {}, (tx) =>
        joined.bus.dispatch(inner, envelope('conflictedJoin', {}), { tx }),
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(error).toMatchObject({ code: '40001' });
    expect(await auditRows(tdb, inner.correlationId)).toEqual([]);
  });

  it('refuses a transaction of another tenant', async () => {
    const outer = userContext(ids.next('tnt'));
    const other = userContext(ids.next('tnt'));
    await expect(
      tdb.db.withTenantTx(outer, {}, (tx) =>
        h.bus.dispatch(other, envelope('createProcedure', { title: 'x', note: '' }), { tx }),
      ),
    ).rejects.toMatchObject({ invariant: 'pipeline.dispatch_tenant' });
  });
});
