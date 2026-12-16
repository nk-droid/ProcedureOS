import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { persistDecision } from '../../src/modules/qualification/app/persist-decision.js';
import {
  currentForUpdate,
  endRecord,
  ensureScopeVersion,
  linkSuccessor,
  readStoredDecision,
  restrictionsOf,
} from '../../src/modules/qualification/infra/record-repository.js';
import { asTenant, lit, migrationsThrough, provisionTenant } from './support/procedure-db.js';
import {
  decisionWrite,
  ids,
  plusDays,
  restrictedInput,
  sha,
  standardInput,
} from './support/qualification.js';

/**
 * T13-017: the qualification record repository and its conflict rules on a real database. A
 * decision supersedes the scope's current record explicitly or after it ended; a second record for
 * one decision revision, a racing second current record and a stale end are
 * `CONFLICT_STALE_REVISION`; sandbox records never meet live ones (S13-DR-039/-045/-051/-052).
 */

let tdb: TestDatabase;
let tenant: TenantId;

const T0 = '2027-01-11T09:00:00.000Z' as Instant;
const IDENTITY = sha(2);
const LIVE = { identityKey: IDENTITY, mode: 'INTERNAL_RECORD', sandbox: false } as const;

const inTenant = <T>(fn: (tx: Tx) => Promise<T>, tenantId: TenantId = tenant): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId, correlationId: ids.next('cor') }), {}, fn);

const recordRow = async (id: string) =>
  (
    await asTenant(
      tdb,
      tenant,
      `SELECT is_current, effective_until, superseded_by_record_id, supersedes_record_id, revision
         FROM public.qualification_records WHERE id = ${lit(id)}`,
    )
  )[0];

/** A written F-NORMAL decision for the live scope identity at `at`. */
async function decide(at: Instant, extra: Partial<Parameters<typeof standardInput>[0]> = {}) {
  const input = standardInput({
    scopeVersionId: ids.next('qsc'),
    identityKey: IDENTITY,
    at,
    ...extra,
  });
  const write = decisionWrite(tenant, input);
  await inTenant((tx) => persistDecision(tx, write));
  return { input, write };
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenant = await provisionTenant(tdb.postgres, 'cloud-a');
});

describe('scope versions', () => {
  it('records a scope version once and reports a changed hash or identity', async () => {
    const { write } = await decide(T0);
    expect(await inTenant((tx) => ensureScopeVersion(tx, tenant, write.scope))).toBe('OK');
    expect(
      await inTenant((tx) => ensureScopeVersion(tx, tenant, { ...write.scope, scopeHash: sha(9) })),
    ).toBe('SCOPE_CHANGED');
    const moved = { ...write.scope, identity: { ...write.scope.identity, identityKey: sha(8) } };
    expect(await inTenant((tx) => ensureScopeVersion(tx, tenant, moved))).toBe('SCOPE_CHANGED');
  });

  it('refuses a decision whose scope version moved under it', async () => {
    const { write } = await decide(T0);
    const next = standardInput({
      scopeVersionId: write.scope.id,
      scopeHash: sha(9),
      identityKey: IDENTITY,
      at: plusDays(T0, 400),
    });
    await expect(
      inTenant((tx) => persistDecision(tx, decisionWrite(tenant, next))),
    ).rejects.toMatchObject({ code: 'CONFLICT_STALE_REVISION', reason: 'SCOPE_CHANGED' });
  });
});

describe('records', () => {
  it('writes F-NORMAL as the current record and reads it back for the gateway', async () => {
    const { input, write } = await decide(T0);
    const current = await inTenant((tx) => currentForUpdate(tx, tenant, LIVE));
    expect(current).toEqual({
      recordId: write.record.id,
      revision: 1,
      runId: input.decision.runId,
      decisionId: input.decision.decisionId,
      decisionRevision: 1,
      disposition: 'QUALIFIED',
      authorityMode: 'INTERNAL_RECORD',
      effectiveFrom: T0,
      effectiveUntil: null,
      validUntil: plusDays(T0, 365),
      sandbox: false,
    });
    const stored = await inTenant((tx) => readStoredDecision(tx, write.record.id));
    expect(stored?.input).toEqual(input);
    expect(stored?.record).toMatchObject({
      isCurrent: true,
      restrictionCount: 0,
      scopeVersionId: write.scope.id,
    });
  });

  it('writes F-ADVERSE with its restrictions and ongoing condition in derivation order', async () => {
    const input = restrictedInput({ scopeVersionId: ids.next('qsc'), at: T0 });
    const write = decisionWrite(tenant, input);
    await inTenant((tx) => persistDecision(tx, write));
    const rows = await inTenant((tx) => restrictionsOf(tx, tenant, write.record.id));
    expect(rows.map((r) => [r.kind, r.isCondition, r.validUntil])).toEqual([
      ['PERMITTED_USE', false, plusDays(T0, 7)],
      ['RECEIVING_INSPECTION_REQUIRED', false, plusDays(T0, 7)],
      ['NAMED_QUALITY_OWNER', false, plusDays(T0, 7)],
      ['EFFECTIVENESS_FOLLOW_UP', true, plusDays(T0, 7)],
    ]);
    const condition = input.obligations.find((o) => o.key === 'effectivenessFollowUp');
    expect(rows[3]).toMatchObject({
      conditionObligationId: condition?.obligationId,
      dueAt: plusDays(T0, 7),
      breachPolicy: 'ON_HOLD',
      followUp: { capaLinkId: input.conditionFollowUps[0]?.capaLinkId },
      status: 'ACTIVE',
    });
    const stored = await inTenant((tx) => readStoredDecision(tx, write.record.id));
    expect(stored?.record).toMatchObject({
      disposition: 'QUALIFIED_WITH_RESTRICTIONS',
      validUntil: plusDays(T0, 7),
      restrictionCount: 4,
    });
  });

  it('supersedes the current record when the decision names it, ending it at the decision time', async () => {
    const first = await decide(T0);
    const at = plusDays(T0, 30);
    const current = await inTenant((tx) => currentForUpdate(tx, tenant, LIVE));
    const second = await decide(at, { current, supersedesRecordId: first.write.record.id });
    expect(second.write.derived.supersede).toEqual({
      recordId: first.write.record.id,
      expectedRevision: 1,
      effectiveUntil: at,
    });
    expect(await recordRow(first.write.record.id)).toMatchObject({
      is_current: false,
      effective_until: new Date(at),
      superseded_by_record_id: second.write.record.id,
      revision: 3,
    });
    expect(await recordRow(second.write.record.id)).toMatchObject({
      is_current: true,
      supersedes_record_id: first.write.record.id,
    });
    expect((await inTenant((tx) => currentForUpdate(tx, tenant, LIVE)))?.recordId).toBe(
      second.write.record.id,
    );
  });

  it('supersedes an expired current record without naming it', async () => {
    const first = await decide(T0);
    const at = plusDays(T0, 400);
    const current = await inTenant((tx) => currentForUpdate(tx, tenant, LIVE));
    const second = await decide(at, { current });
    expect(await recordRow(first.write.record.id)).toMatchObject({
      is_current: false,
      effective_until: new Date(plusDays(T0, 365)),
      superseded_by_record_id: second.write.record.id,
    });
  });
});

describe('conflicts', () => {
  it('refuses a second record for one decision revision', async () => {
    const { input } = await decide(T0);
    const again = standardInput({
      runId: input.decision.runId,
      decisionId: input.decision.decisionId,
      scopeVersionId: ids.next('qsc'),
      identityKey: sha(7),
      at: plusDays(T0, 1),
    });
    await expect(
      inTenant((tx) => persistDecision(tx, decisionWrite(tenant, again))),
    ).rejects.toMatchObject({
      code: 'CONFLICT_STALE_REVISION',
      reason: 'DECISION_ALREADY_RECORDED',
    });
  });

  it('refuses a racing second current record that did not see the first', async () => {
    await decide(T0);
    const racing = standardInput({
      scopeVersionId: ids.next('qsc'),
      identityKey: IDENTITY,
      at: T0,
    });
    await expect(
      inTenant((tx) => persistDecision(tx, decisionWrite(tenant, racing))),
    ).rejects.toMatchObject({
      code: 'CONFLICT_STALE_REVISION',
      reason: 'CONFLICTING_EFFECTIVE_DISPOSITION',
    });
  });

  it('refuses a stale end and a second supersession link', async () => {
    const { write } = await decide(T0);
    await expect(
      inTenant((tx) =>
        endRecord(tx, tenant, {
          recordId: write.record.id,
          expectedRevision: 2,
          effectiveUntil: plusDays(T0, 1),
          at: plusDays(T0, 1),
        }),
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT_STALE_REVISION', reason: 'RECORD_NOT_CURRENT' });
    await decide(plusDays(T0, 1), {
      current: await inTenant((tx) => currentForUpdate(tx, tenant, LIVE)),
      supersedesRecordId: write.record.id,
    });
    const elsewhere = await decide(T0, { identityKey: sha(7) });
    await expect(
      inTenant((tx) =>
        linkSuccessor(tx, tenant, {
          recordId: write.record.id,
          successorId: elsewhere.write.record.id,
          at: plusDays(T0, 2),
        }),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_IMMUTABLE' });
  });
});

describe('isolation', () => {
  it('keeps sandbox decisions apart from live ones for the same scope identity', async () => {
    const sandbox = standardInput({
      scopeVersionId: ids.next('qsc'),
      identityKey: IDENTITY,
      at: T0,
      sandbox: true,
    });
    await inTenant((tx) => persistDecision(tx, decisionWrite(tenant, sandbox)));
    expect(await inTenant((tx) => currentForUpdate(tx, tenant, LIVE))).toBeNull();
    const live = await decide(T0);
    expect((await inTenant((tx) => currentForUpdate(tx, tenant, LIVE)))?.recordId).toBe(
      live.write.record.id,
    );
    expect(
      (await inTenant((tx) => currentForUpdate(tx, tenant, { ...LIVE, sandbox: true })))?.sandbox,
    ).toBe(true);
  });

  it('reads nothing of another tenant', async () => {
    const { write } = await decide(T0);
    const other = await provisionTenant(tdb.postgres, 'cloud-b');
    expect(await inTenant((tx) => readStoredDecision(tx, write.record.id), other)).toBeNull();
    expect(await inTenant((tx) => currentForUpdate(tx, other, LIVE), other)).toBeNull();
    expect(await inTenant((tx) => readStoredDecision(tx, ids.next('qlr')))).toBeNull();
  });
});
