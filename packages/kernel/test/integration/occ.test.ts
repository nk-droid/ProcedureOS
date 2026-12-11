import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { txClient } from '../../src/db/tx.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { FakeAuthorizationService } from '../../src/testing/authorization.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  AGGREGATE_SQL,
  admit,
  aggregateLocks,
  contextFor,
  envelope,
  ids,
  seed,
  storedKeys,
} from './fixtures/pipeline.js';
import type { Harness } from './fixtures/pipeline.js';

/** T02-017: S10 idempotency and S11 locking through the pipeline (S02-AC-011, 012, 014). */
let tdb: TestDatabase;
const tenantId = ids.next('tnt');
const ctx = () => contextFor(tenantId);
const allow = () => new FakeAuthorizationService().allow('procedure.author');

const registry = new CommandRegistry()
  .register(
    defineCommand({
      name: 'editProcedure',
      payload: z.strictObject({ title: z.string() }),
      result: z.null(),
      permission: 'procedure.author',
      handler: () => Promise.resolve({ result: null, revisions: {} }),
    }),
  )
  .seal();
const harness: Harness = { tdb: () => tdb, registry, locks: aggregateLocks() };

const edit = (expected: unknown[], overrides: Record<string, unknown> = {}) =>
  envelope('editProcedure', { title: 'Line clearance' }, { expected, ...overrides });

async function rejection(promise: Promise<unknown>): Promise<StageRejection> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [AGGREGATE_SQL] });
});

afterAll(async () => {
  await tdb.stop();
});

describe('S11 optimistic concurrency', () => {
  it('admits matching revisions and reports them', async () => {
    const procedure = ids.next('prc');
    const run = ids.next('run');
    await seed(tdb, 'it_procedures', tenantId, procedure, 3);
    await seed(tdb, 'it_runs', tenantId, run, 1);
    const admission = await admit(
      harness,
      edit([
        { aggregate: 'run', id: run, revision: 1 },
        { aggregate: 'procedure', id: procedure, revision: 3 },
      ]),
      ctx(),
      allow(),
    );
    expect(admission.kind).toBe('ADMITTED');
    expect(admission.kind === 'ADMITTED' && [...admission.revisions]).toEqual([
      [`procedure:${procedure}`, 3],
      [`run:${run}`, 1],
    ]);
  });

  it('rejects stale revisions with a STALE field error per entry (S02-AC-014)', async () => {
    const procedure = ids.next('prc');
    const run = ids.next('run');
    await seed(tdb, 'it_procedures', tenantId, procedure, 3);
    await seed(tdb, 'it_runs', tenantId, run, 1);
    const expected = [
      { aggregate: 'run', id: run, revision: 1 },
      { aggregate: 'procedure', id: procedure, revision: 2 },
    ];
    const body = edit(expected);
    const r = await rejection(admit(harness, body, ctx(), allow()));
    expect([r.stage, r.code, r.reason]).toEqual([
      'S11',
      'CONFLICT_STALE_REVISION',
      'STALE_REVISION',
    ]);
    expect(r.fieldErrors).toEqual([
      { path: 'expected[1]', code: 'STALE', message: expect.any(String) as string },
    ]);
    expect(r.remediation).toEqual({ kind: 'REFRESH', messageKey: 'pos.remediation.refresh' });
    expect(r.request).toMatchObject({ command: 'editProcedure', expected });
    expect(await storedKeys(tdb, body['idempotencyKey'])).toBe(0);
  });

  it('rejects missing aggregates and aggregates without a lock', async () => {
    const missing = await rejection(
      admit(
        harness,
        edit([{ aggregate: 'procedure', id: ids.next('prc'), revision: 1 }]),
        ctx(),
        allow(),
      ),
    );
    expect([missing.stage, missing.code]).toEqual(['S11', 'NOT_FOUND']);

    const unknown = await rejection(
      admit(
        harness,
        edit([{ aggregate: 'claim', id: ids.next('prc'), revision: 1 }]),
        ctx(),
        allow(),
      ),
    );
    expect([unknown.stage, unknown.code]).toEqual(['S11', 'VALIDATION_FAILED']);
    expect(unknown.fieldErrors.map((e) => [e.path, e.code])).toEqual([
      ['expected[0].aggregate', 'INVALID_ENUM'],
    ]);
  });

  it('does not see other tenants’ aggregates', async () => {
    const foreign = ids.next('prc');
    await seed(tdb, 'it_procedures', ids.next('tnt'), foreign, 1);
    const r = await rejection(
      admit(harness, edit([{ aggregate: 'procedure', id: foreign, revision: 1 }]), ctx(), allow()),
    );
    expect(r.code).toBe('NOT_FOUND');
  });

  it('locks in (aggregate, id) order whatever order the client sent', async () => {
    const procedure = ids.next('prc');
    const run = ids.next('run');
    await seed(tdb, 'it_procedures', tenantId, procedure, 1);
    await seed(tdb, 'it_runs', tenantId, run, 1);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = tdb.db.withTenantTx(ctx(), {}, async (tx) => {
      await txClient(tx).query('SELECT 1 FROM public.it_runs WHERE id = $1 FOR UPDATE', [run]);
      locked();
      await held;
    });
    await isLocked;

    const admission = admit(
      harness,
      edit([
        { aggregate: 'run', id: run, revision: 1 },
        { aggregate: 'procedure', id: procedure, revision: 1 },
      ]),
      ctx(),
      allow(),
    );
    for (let i = 0; i < 200; i += 1) {
      const [row] = await tdb.postgres.sql<{ n: string }>(
        `SELECT count(*) AS n FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND query LIKE '%it_runs%'`,
      );
      if (row?.n === '1') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    // The admission took the procedure lock first although the client listed the run first.
    await expect(
      tdb.postgres.sql('SELECT 1 FROM public.it_procedures WHERE id = $1 FOR UPDATE NOWAIT', [
        procedure,
      ]),
    ).rejects.toMatchObject({ code: '55P03' });
    release();
    await holder;
    expect((await admission).kind).toBe('ADMITTED');
  });
});

describe('S10 idempotency through the pipeline', () => {
  it('replays the same request, refuses a reused key and re-authorizes (S02-AC-011, 012)', async () => {
    const procedure = ids.next('prc');
    await seed(tdb, 'it_procedures', tenantId, procedure, 1);
    const body = edit([{ aggregate: 'procedure', id: procedure, revision: 1 }]);
    const first = ctx();
    expect((await admit(harness, body, first, allow())).kind).toBe('ADMITTED');

    // A replay skips S11: the revision moved on, yet the stored response comes back (S02-DR-046).
    await tdb.postgres.sql('UPDATE public.it_procedures SET revision = 2 WHERE id = $1', [
      procedure,
    ]);
    const replay = await admit(harness, body, ctx(), allow());
    expect(replay).toEqual({
      kind: 'REPLAY',
      response: {
        status: 200,
        body: { ok: true, result: null, correlationId: first.correlationId },
      },
    });

    const reused = await rejection(
      admit(harness, { ...body, payload: { title: 'Changed' } }, ctx(), allow()),
    );
    expect([reused.stage, reused.code]).toEqual(['S10', 'IDEMPOTENCY_KEY_REUSED']);

    const revoked = await rejection(admit(harness, body, ctx(), new FakeAuthorizationService()));
    expect([revoked.stage, revoked.code]).toEqual(['S9', 'FORBIDDEN']);
  });
});
