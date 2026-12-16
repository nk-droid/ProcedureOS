import type { TenantId, Tx } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { qualificationGateway } from '../../src/composition/qualification.js';
import { persistDecision } from '../../src/modules/qualification/app/persist-decision.js';
import { RUN_ID, at, testId } from '../runtime/contract/harness.js';
import { runQualificationGatewayContract } from '../runtime/contract/qualification-gateway.contract.js';
import type { QualificationGatewayContractTarget } from '../runtime/contract/qualification-gateway.contract.js';
import { migrationsThrough, provisionTenant } from './support/procedure-db.js';
import {
  decisionWrite,
  ids,
  restrictedInput,
  sha,
  standardInput,
} from './support/qualification.js';

/**
 * T13-016: S13's `QualificationGateway` against S10's port contract (IF-35), on a real database.
 * Each case runs in one tenant transaction that is rolled back after it: the record is written as
 * `recordQualificationDecision` writes it, then S10's request is checked in the same transaction.
 */

let tdb: TestDatabase;
let tenant: TenantId;

class Rollback extends Error {}

/** A target whose transaction stays open until `close`, then rolls back. */
async function target(): Promise<QualificationGatewayContractTarget & { close(): Promise<void> }> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let opened: (tx: Tx) => void = () => undefined;
  const ready = new Promise<Tx>((resolve) => (opened = resolve));
  const finished = tdb.db
    .withTenantTx(
      trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }),
      {},
      async (tx) => {
        opened(tx);
        await released;
        throw new Rollback();
      },
    )
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
  const tx = await Promise.race([
    ready,
    finished.then(() => Promise.reject(new Error('the transaction ended before the case'))),
  ]);
  return {
    port: qualificationGateway(),
    tx,
    async openRecord() {
      const scopeVersionId = ids.next('qsc');
      const input = standardInput({
        runId: RUN_ID,
        decisionId: testId('dec', 1),
        scopeVersionId,
        scopeHash: sha(11),
        at: at(),
        decider: 'account-0001',
        permittedDispositions: ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS', 'ON_HOLD'],
      });
      const write = decisionWrite(tenant, input);
      await persistDecision(tx, write);
      return { qualificationRecordId: write.record.id, scopeVersionId, scopeHash: sha(11) };
    },
    async close() {
      release();
      await finished;
    },
  };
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

describe('QualificationGateway (IF-35)', () => {
  it('passes S10 port contract suite', async () => {
    const results = await runQualificationGatewayContract(target);
    expect(results.filter((r) => r.status === 'FAILED')).toEqual([]);
    expect(results).toHaveLength(4);
  });

  it('hands the restricted record conditions to S10 as the command recorded them', async () => {
    const t = await target();
    try {
      const scopeVersionId = ids.next('qsc');
      const input = restrictedInput({ runId: RUN_ID, scopeVersionId, at: at() });
      const write = decisionWrite(tenant, input);
      await persistDecision(t.tx, write);
      const check = await t.port.validateDispositionRequest(t.tx, {
        runId: RUN_ID,
        stepId: testId('stp', 7),
        qualificationRecordId: write.record.id,
        decisionId: input.decision.decisionId,
        decisionRevision: 1,
        obligationRevision: 1,
        executionRevision: 5,
        scopeVersionId,
        scopeHash: write.record.scopeHash,
        route: 'ENHANCED',
        permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
        requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
        executionGateObligationIds: [],
        holdsChecked: { at: at(), activeHoldIds: [] },
        principal: { type: 'USER', accountId: input.decider.accountId },
        at: at(),
      });
      expect(check).toMatchObject({
        allowed: true,
        disposition: 'QUALIFIED_WITH_RESTRICTIONS',
        validFrom: at(),
        validUntil: write.derived.validUntil,
        restrictionCount: 4,
        authorityMode: 'INTERNAL_RECORD',
        externalApplication: { required: false, status: 'NOT_APPLICABLE' },
      });
      expect(check.conditionHandoffs).toEqual([
        expect.objectContaining({
          obligationKey: 'effectivenessFollowUp',
          ownerRef: `user:${input.decider.accountId}`,
          breachPolicyRef: 'ON_HOLD',
        }),
      ]);
    } finally {
      await t.close();
    }
  });

  it('denies an unknown record and another tenant record', async () => {
    const other = await provisionTenant(tdb.postgres, 'cloud-b');
    const t = await target();
    let foreign = '';
    try {
      await tdb.db.withTenantTx(
        trustedContext({ tenantId: other, correlationId: ids.next('cor') }),
        {},
        async (tx) => {
          const write = decisionWrite(
            other,
            standardInput({ scopeVersionId: ids.next('qsc'), at: at() }),
          );
          await persistDecision(tx, write);
          foreign = write.record.id;
        },
      );
      const ask = (qualificationRecordId: string) =>
        t.port.validateDispositionRequest(t.tx, {
          runId: RUN_ID,
          stepId: testId('stp', 7),
          qualificationRecordId,
          decisionId: testId('dec', 1),
          decisionRevision: 1,
          obligationRevision: 1,
          executionRevision: 5,
          scopeVersionId: ids.next('qsc'),
          scopeHash: sha(1),
          route: 'STANDARD',
          permittedDispositions: ['QUALIFIED'],
          requestedDisposition: 'QUALIFIED',
          executionGateObligationIds: [],
          holdsChecked: { at: at(), activeHoldIds: [] },
          principal: { type: 'USER', accountId: 'account-0001' },
          at: at(),
        });
      for (const recordId of [ids.next('qlr'), foreign]) {
        expect(await ask(recordId)).toMatchObject({
          allowed: false,
          code: 'DISPOSITION_NOT_PERMITTED',
          reasons: [{ code: 'RECORD_NOT_OPEN' }],
        });
      }
    } finally {
      await t.close();
    }
  });
});
