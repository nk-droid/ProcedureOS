import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_COMMAND_ATTEMPTS } from '../../src/pipeline/command-bus.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  PROCEDURE_SQL,
  auditRows,
  commandBus,
  envelope,
  ids,
  procedureRepository,
  procedureRows,
  seedProcedure,
  userContext,
} from './fixtures/command-bus.js';
import type { BusHarness } from './fixtures/command-bus.js';

/** T02-018: S14 retries the whole transaction from S7 on `40001`/`40P01` (S02-DR-024). */
let tdb: TestDatabase;
let h: BusHarness;
const procedures = procedureRepository();

/** Two concurrent bumps both read before either locks, so the second must serialize. */
let arrived = 0;
let open: () => void = () => undefined;
let gate = Promise.resolve();
function closeGate(): void {
  arrived = 0;
  gate = new Promise((resolve) => {
    open = resolve;
  });
}

const bumpProcedure = defineCommand({
  name: 'bumpProcedure',
  payload: z.strictObject({ procedureId: z.string().max(64) }),
  result: z.strictObject({ revision: z.number() }),
  permission: 'procedure.author',
  isolation: 'SERIALIZABLE',
  async handler(ctx, payload) {
    const id = payload.procedureId;
    await procedures.findById(ctx.tx, id);
    arrived += 1;
    if (arrived === 2) open();
    await gate;
    const locked = await ctx.lock('procedure', id);
    const row = await procedures.updateWithRevision(ctx.tx, id, locked.revision, {
      title: `Bumped at ${String(locked.revision)}`,
    });
    const revision = locked.revision + 1;
    ctx.transition({
      aggregate: { type: 'procedure', id },
      before: { state: row.state, revision: locked.revision },
      after: { state: row.state, revision },
    });
    return { result: { revision }, revisions: { [`procedure:${id}`]: revision } };
  },
});

const sqlError = (code: string) => Object.assign(new Error(`sqlstate ${code}`), { code });
const failures: string[] = [];
let attempts = 0;

/** Fails with the queued SQLSTATEs, one per attempt, then succeeds. */
const flaky = defineCommand({
  name: 'flakyCommand',
  payload: z.strictObject({}),
  result: z.null(),
  permission: 'procedure.author',
  handler() {
    attempts += 1;
    const code = failures.shift();
    return code === undefined
      ? Promise.resolve({ result: null, revisions: {} })
      : Promise.reject(sqlError(code));
  },
});

const registry = new CommandRegistry().register(bumpProcedure).register(flaky).seal();

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL] });
  h = commandBus(tdb, registry);
});

afterAll(async () => {
  await tdb.stop();
});

describe('serialization failures', () => {
  it('retries a real SERIALIZABLE conflict until both commands commit', async () => {
    const tenantId = ids.next('tnt');
    const id = await seedProcedure(tdb, tenantId, 1);
    const first = userContext(tenantId);
    const second = userContext(tenantId);
    const bump = () => envelope('bumpProcedure', { procedureId: id });
    h.retries.length = 0;
    closeGate();

    const responses = await Promise.all([
      h.bus.execute({ routeName: 'bumpProcedure', body: bump(), ctx: first }),
      h.bus.execute({ routeName: 'bumpProcedure', body: bump(), ctx: second }),
    ]);

    const revisions = responses.map((r) => (r.body.result as { revision: number }).revision);
    expect(revisions.sort()).toEqual([2, 3]);
    expect(await procedureRows(tdb, tenantId)).toMatchObject([{ revision: 3 }]);
    expect(h.retries).toContain('serialization');
    for (const ctx of [first, second]) {
      expect((await auditRows(tdb, ctx.correlationId)).map((row) => row.kind)).toEqual([
        'COMMAND',
        'TRANSITION',
      ]);
    }
  });

  it('retries a deadlock once and commits', async () => {
    const ctx = userContext(ids.next('tnt'));
    failures.splice(0, failures.length, '40P01');
    attempts = 0;
    h.retries.length = 0;

    const response = await h.bus.execute({
      routeName: 'flakyCommand',
      body: envelope('flakyCommand', {}),
      ctx,
    });

    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
    expect(h.retries).toEqual(['deadlock']);
    expect((await auditRows(tdb, ctx.correlationId)).map((row) => row.kind)).toEqual(['COMMAND']);
  });

  it(`gives up after ${String(MAX_COMMAND_ATTEMPTS)} attempts with a contention error`, async () => {
    const ctx = userContext(ids.next('tnt'));
    failures.splice(0, failures.length, '40001', '40001', '40001', '40001');
    attempts = 0;
    h.retries.length = 0;
    const body = envelope('flakyCommand', {});

    const error: unknown = await h.bus.execute({ routeName: 'flakyCommand', body, ctx }).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(StageRejection);
    const rejection = error as StageRejection;
    expect([rejection.stage, rejection.code, rejection.messageKey, rejection.reason]).toEqual([
      'S14',
      'DEPENDENCY_UNAVAILABLE',
      'pos.error.contention',
      'CONTENTION',
    ]);
    expect(attempts).toBe(MAX_COMMAND_ATTEMPTS);
    expect(h.retries).toEqual(['serialization', 'serialization']);
    const audits = await auditRows(tdb, ctx.correlationId);
    expect(audits.map((row) => [row.kind, row.rejection_stage, row.result])).toEqual([
      ['REJECTION', 'S14', 'ERROR'],
    ]);
  });
});
