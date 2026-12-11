import type { PrefixedId, TenantId } from '@procedureos/contracts';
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

/** T02-017: S8/S9 fail closed and conceal what the caller may not see (S02-AC-009, 010). */
let tdb: TestDatabase;
const tenantId: TenantId = ids.next('tnt');
const otherTenant: TenantId = ids.next('tnt');
const ctx = () => contextFor(tenantId);

const registry = new CommandRegistry()
  .register(
    defineCommand({
      name: 'renameProcedure',
      payload: z.strictObject({ procedureId: z.string(), title: z.string() }),
      result: z.null(),
      permission: 'procedure.author',
      readPermission: 'procedure.read',
      async resource(tx, payload) {
        const { rows } = await txClient(tx).query<{ id: string }>(
          'SELECT id FROM public.it_procedures WHERE id = $1',
          [payload.procedureId],
        );
        const row = rows[0];
        return row === undefined ? null : { ref: { kind: 'PROCEDURE', id: row.id } };
      },
      handler: () => Promise.resolve({ result: null, revisions: {} }),
    }),
  )
  .seal();
const harness: Harness = { tdb: () => tdb, registry, locks: aggregateLocks() };

const rename = (procedureId: string) => envelope('renameProcedure', { procedureId, title: 'New' });

async function rejection(promise: Promise<unknown>): Promise<StageRejection> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(StageRejection);
  return error as StageRejection;
}

/** What the HTTP layer sends for a rejection (error-mapper). */
const visible = (r: StageRejection) => ({
  code: r.code,
  messageKey: r.messageKey,
  fieldErrors: r.fieldErrors,
  remediation: r.remediation,
});

let mine: PrefixedId<'prc'>;
let theirs: PrefixedId<'prc'>;

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [AGGREGATE_SQL] });
  mine = ids.next('prc');
  theirs = ids.next('prc');
  await seed(tdb, 'it_procedures', tenantId, mine, 1);
  await seed(tdb, 'it_procedures', otherTenant, theirs, 1);
});

afterAll(async () => {
  await tdb.stop();
});

describe('concealment', () => {
  it('answers a hidden resource exactly like a missing one (S02-AC-010)', async () => {
    const missingBody = rename(ids.next('prc'));
    const missing = await rejection(
      admit(harness, missingBody, ctx(), new FakeAuthorizationService()),
    );
    expect([missing.stage, missing.code]).toEqual(['S8', 'NOT_FOUND']);

    const hiddenBody = rename(mine);
    const hidden = await rejection(
      admit(harness, hiddenBody, ctx(), new FakeAuthorizationService()),
    );
    expect([hidden.stage, hidden.code, hidden.reason]).toEqual(['S9', 'NOT_FOUND', 'CONCEALED']);
    expect(visible(hidden)).toEqual(visible(missing));

    const foreign = await rejection(
      admit(
        harness,
        rename(theirs),
        ctx(),
        new FakeAuthorizationService().allow('procedure.author'),
      ),
    );
    expect(visible(foreign)).toEqual(visible(missing));

    expect(await storedKeys(tdb, missingBody['idempotencyKey'])).toBe(0);
    expect(await storedKeys(tdb, hiddenBody['idempotencyKey'])).toBe(0);
  });

  it('denies a readable resource with FORBIDDEN, no effects and the authz summary (S02-AC-009)', async () => {
    const body = rename(mine);
    const authz = new FakeAuthorizationService().allow('procedure.read');
    const r = await rejection(admit(harness, body, ctx(), authz));
    expect([r.stage, r.code, r.reason]).toEqual(['S9', 'FORBIDDEN', 'DENIED']);
    expect(r.authz).toEqual({
      policyVersionId: FakeAuthorizationService.POLICY_VERSION_ID,
      evaluatedPrincipal: 'user:account-0001',
      reasons: ['NO_GRANT'],
    });
    expect(r.request?.command).toBe('renameProcedure');
    expect(authz.calls.map((c) => [c.action, c.resource, c.inTx])).toEqual([
      ['procedure.author', { kind: 'PROCEDURE', id: mine }, true],
      ['procedure.read', { kind: 'PROCEDURE', id: mine }, true],
    ]);
    expect(await storedKeys(tdb, body['idempotencyKey'])).toBe(0);
  });

  it('fails closed when authorization errs', async () => {
    const body = rename(mine);
    const authz = new FakeAuthorizationService().fail(new Error('policy store down'));
    const r = await rejection(admit(harness, body, ctx(), authz));
    expect([r.stage, r.code, r.reason]).toEqual(['S9', 'DEPENDENCY_UNAVAILABLE', 'AUTHZ_FAILED']);
    expect(await storedKeys(tdb, body['idempotencyKey'])).toBe(0);
  });

  it('admits an authorized caller against the resolved resource', async () => {
    const authz = new FakeAuthorizationService().allow('procedure.author', {
      kind: 'PROCEDURE',
      id: mine,
    });
    const admission = await admit(harness, rename(mine), ctx(), authz);
    expect(admission).toMatchObject({
      kind: 'ADMITTED',
      resource: { ref: { kind: 'PROCEDURE', id: mine } },
      decision: { allowed: true, evaluatedPrincipal: 'user:account-0001' },
    });
  });
});
