import type { TrustedContext } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Database } from '../../src/db/tx.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { DomainRejection } from '../../src/pipeline/domain-rejection.js';
import {
  REJECTION_TX_TIMEOUT_MS,
  principalPseudonym,
} from '../../src/pipeline/rejection-recorder.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  PROCEDURE_SQL,
  SALT,
  auditRows,
  commandBus,
  envelope,
  ids,
  outboxRows,
  procedureRepository,
  procedureRows,
  seedProcedure,
  userContext,
} from './fixtures/command-bus.js';
import type { BusHarness } from './fixtures/command-bus.js';

/**
 * T02-019: every rejection is recorded as a `REJECTION` audit row and a `CommandRejected` event,
 * in one short transaction, without payload values (S02-AC-007, S02-AC-047, S02-DR-026, E-16).
 */
let tdb: TestDatabase;
let h: BusHarness;
const procedures = procedureRepository();
const CANARY = 'CANARY-7f3a';

const renameProcedure = defineCommand({
  name: 'renameProcedure',
  payload: z.strictObject({ title: z.string().max(20) }),
  result: z.null(),
  permission: 'procedure.author',
  async handler(ctx, payload) {
    await procedures.insert(ctx.tx, {
      id: ctx.ids.next('prc'),
      state: 'DRAFT',
      title: payload.title,
    });
    throw new DomainRejection('PRECONDITION_FAILED', { reason: 'NOT_NOW' });
  },
});

const reviewProcedure = defineCommand({
  name: 'reviewProcedure',
  payload: z.strictObject({ procedureId: z.string().max(64), note: z.string().max(200) }),
  result: z.null(),
  permission: 'procedure.review',
  resource: (_tx, payload) =>
    Promise.resolve({ ref: { kind: 'PROCEDURE' as const, id: payload.procedureId } }),
  handler: () => Promise.resolve({ result: null, revisions: {} }),
});

const registry = new CommandRegistry().register(renameProcedure).register(reviewProcedure).seal();

async function refused(
  bus: BusHarness,
  ctx: TrustedContext,
  routeName: string,
  body: unknown,
): Promise<StageRejection> {
  const error: unknown = await bus.bus.execute({ routeName, body, ctx }).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

const pseudonym = principalPseudonym(SALT, { type: 'USER', accountId: 'account-0001' });

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL] });
  h = commandBus(tdb, registry);
});

afterAll(async () => {
  await tdb.stop();
});

describe('a rejected command', () => {
  it('is audited at S4 with paths and codes and announced without payload data (S02-AC-007, 047)', async () => {
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('renameProcedure', { title: `${CANARY}-${'x'.repeat(40)}`, CANARY });

    const rejection = await refused(h, ctx, 'renameProcedure', body);

    expect([rejection.stage, rejection.code]).toEqual(['S4', 'VALIDATION_FAILED']);
    expect(await procedureRows(tdb, ctx.tenantId)).toEqual([]);
    const audits = await auditRows(tdb, ctx.correlationId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      kind: 'REJECTION',
      action: 'renameProcedure',
      result: 'REJECTED',
      error_code: 'VALIDATION_FAILED',
      rejection_stage: 'S4',
      command_id: body.commandId,
      request_hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as string,
      payload: null,
    });
    expect(audits[0]?.field_errors).toEqual(
      expect.arrayContaining([
        { path: 'payload.title', code: 'TOO_BIG' },
        // The unknown key is the client's text: recorded as `*` (S02-DR-026).
        { path: 'payload.*', code: 'UNRECOGNIZED_KEY' },
      ]),
    );

    const events = await outboxRows(tdb, ctx.correlationId);
    expect(events.map((row) => [row.event_type, row.aggregate_type, row.aggregate_id])).toEqual([
      ['CommandRejected', 'tenant', ctx.tenantId],
    ]);
    expect(events[0]?.envelope.data).toEqual({
      command: 'renameProcedure',
      code: 'VALIDATION_FAILED',
      stage: 'S4',
      principalPseudonym: pseudonym,
      surface: 'UI_GLOBAL_PAGE',
    });
    // One short transaction for both rows; no payload value and no raw principal anywhere.
    expect(new Set([...audits, ...events].map((row) => row.xmin)).size).toBe(1);
    const recorded = JSON.stringify([audits, events]);
    expect(recorded).not.toContain(CANARY);
    expect(JSON.stringify(events)).not.toContain('account-0001');
  });

  it('records the authorization summary and target of an S9 denial', async () => {
    const ctx = userContext(ids.next('tnt'));
    const id = await seedProcedure(tdb, ctx.tenantId);
    const body = envelope('reviewProcedure', { procedureId: id, note: CANARY });

    const rejection = await refused(h, ctx, 'reviewProcedure', body);

    expect([rejection.stage, rejection.code]).toEqual(['S9', 'FORBIDDEN']);
    const [audit] = await auditRows(tdb, ctx.correlationId);
    expect(audit).toMatchObject({
      rejection_stage: 'S9',
      error_code: 'FORBIDDEN',
      aggregate_type: 'procedure',
      aggregate_id: id,
      evaluated_principal: 'user:account-0001',
      authz_policy_version_id: expect.any(String) as string,
      authz_reasons: ['NO_GRANT'],
    });
    const [event] = await outboxRows(tdb, ctx.correlationId);
    expect([event?.aggregate_type, event?.aggregate_id]).toEqual(['procedure', id]);
    expect(event?.envelope.data).toMatchObject({
      stage: 'S9',
      code: 'FORBIDDEN',
      target: { type: 'procedure', id },
    });
    expect(JSON.stringify([audit, event])).not.toContain(CANARY);
  });

  it('records a rejection after the handler wrote, in its own transaction', async () => {
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('renameProcedure', { title: CANARY });

    const rejection = await refused(h, ctx, 'renameProcedure', body);

    expect([rejection.stage, rejection.code]).toEqual(['S12', 'PRECONDITION_FAILED']);
    expect(await procedureRows(tdb, ctx.tenantId)).toEqual([]);
    const audits = await auditRows(tdb, ctx.correlationId);
    expect(audits.map((row) => [row.kind, row.rejection_stage])).toEqual([['REJECTION', 'S12']]);
    const events = await outboxRows(tdb, ctx.correlationId);
    expect(events.map((row) => row.envelope.data['stage'])).toEqual(['S12']);
    expect(JSON.stringify([audits, events])).not.toContain(CANARY);
  });

  it("names an unregistered command 'unknown'", async () => {
    const ctx = userContext(ids.next('tnt'));

    const outcome = await h.bus.dispatch(ctx, envelope('noSuchCommand', {}));

    expect(!outcome.ok && [outcome.rejection.stage, outcome.rejection.code]).toEqual([
      'S3',
      'NOT_FOUND',
    ]);
    const [audit] = await auditRows(tdb, ctx.correlationId);
    expect(audit).toMatchObject({ action: 'unknown', command: 'unknown', rejection_stage: 'S3' });
    const [event] = await outboxRows(tdb, ctx.correlationId);
    expect(event?.envelope.data).toMatchObject({ command: 'unknown', stage: 'S3' });
  });

  it('records an unparseable envelope under its route without a request hash', async () => {
    const ctx = userContext(ids.next('tnt'));

    const rejection = await refused(h, ctx, 'renameProcedure', { command: 'renameProcedure' });

    expect([rejection.stage, rejection.code]).toEqual(['S3', 'VALIDATION_FAILED']);
    const [audit] = await auditRows(tdb, ctx.correlationId);
    expect(audit).toMatchObject({
      action: 'renameProcedure',
      rejection_stage: 'S3',
      command_id: null,
      request_hash: null,
    });
  });

  it('is recorded in the caller transaction for joined dispatch', async () => {
    const tenantId = ids.next('tnt');
    const outer = userContext(tenantId);
    const inner = userContext(tenantId);

    await tdb.db.withTenantTx(outer, {}, (tx) =>
      h.bus.dispatch(inner, envelope('renameProcedure', { title: 1 }), { tx }),
    );

    const audits = await auditRows(tdb, inner.correlationId);
    const events = await outboxRows(tdb, inner.correlationId);
    expect(audits.map((row) => row.rejection_stage)).toEqual(['S4']);
    expect(events.map((row) => row.event_type)).toEqual(['CommandRejected']);
  });
});

describe('a rejection that cannot be recorded (E-16)', () => {
  const down = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
    code: 'ECONNREFUSED',
  });

  it('leaves the response unchanged and reports the failure when the database is down', async () => {
    const offline = commandBus(tdb, registry, () => ({
      db: { withTenantTx: () => Promise.reject(down) } as Pick<Database, 'withTenantTx'>,
    }));
    const ctx = userContext(ids.next('tnt'));
    const body = envelope('renameProcedure', { title: 1 });

    const rejection = await refused(offline, ctx, 'renameProcedure', body);

    expect([rejection.stage, rejection.code]).toEqual(['S4', 'VALIDATION_FAILED']);
    expect(offline.writeFailures).toEqual([
      {
        command: 'renameProcedure',
        stage: 'S4',
        code: 'VALIDATION_FAILED',
        correlationId: ctx.correlationId,
        error: down,
      },
    ]);
    expect(offline.completed.at(-1)).toMatchObject({
      result: 'REJECTED',
      code: 'VALIDATION_FAILED',
      // Nothing was written, so nothing counts as tenant usage.
      auditRows: 0,
    });
    expect(await auditRows(tdb, ctx.correlationId)).toEqual([]);
  });

  it('keeps the handler rejection when only the rejection write fails', async () => {
    const flaky = commandBus(tdb, registry, () => ({
      db: {
        withTenantTx: (ctx, options, fn) =>
          options.timeoutMs === REJECTION_TX_TIMEOUT_MS
            ? Promise.reject(down)
            : tdb.db.withTenantTx(ctx, options, fn),
      },
    }));
    const ctx = userContext(ids.next('tnt'));

    const rejection = await refused(
      flaky,
      ctx,
      'renameProcedure',
      envelope('renameProcedure', { title: 'Fine title' }),
    );

    expect([rejection.stage, rejection.code]).toEqual(['S12', 'PRECONDITION_FAILED']);
    expect(flaky.writeFailures.map((failure) => [failure.stage, failure.code])).toEqual([
      ['S12', 'PRECONDITION_FAILED'],
    ]);
    expect(await auditRows(tdb, ctx.correlationId)).toEqual([]);
    expect(await outboxRows(tdb, ctx.correlationId)).toEqual([]);
  });
});
