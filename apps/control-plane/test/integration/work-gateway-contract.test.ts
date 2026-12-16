import type { HumanStepView, Tx } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkHumanTaskGateway } from '../../src/modules/work/gateway/human-task-gateway.js';
import { TENANT_ID } from '../runtime/contract/harness.js';
import {
  HUMAN_TASK_GATEWAY_CASES,
  runHumanTaskGatewayContract,
} from '../runtime/contract/human-task-gateway.contract.js';
import type { HumanTaskGatewayContractTarget } from '../runtime/contract/human-task-gateway.contract.js';
import { createGatewayParts } from '../work/work-harness.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * S10's `HumanTaskGateway` contract suite (IF-31) against S11's gateway on a real database: each
 * case runs in its own rolled-back transaction, with fakes for the IR slice, role mappings and IAM.
 */
let tdb: TestDatabase;

async function target(): Promise<HumanTaskGatewayContractTarget & { close: () => Promise<void> }> {
  await tdb.reset();
  await tdb.postgres.sql(
    `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
     VALUES ($1, 'cloud-0001', 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
    [TENANT_ID],
  );
  const parts = createGatewayParts();
  parts.ir.nodes.set('approveBatch', {
    id: 'approveBatch',
    type: 'approval',
    config: { approverRole: 'inspector' },
  });
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let opened: (tx: Tx) => void = () => undefined;
  const txReady = new Promise<Tx>((resolve) => {
    opened = resolve;
  });
  const finished = tdb.db
    .withTenantTx(
      trustedContext({ tenantId: TENANT_ID, correlationId: parts.ids.next('cor') }),
      {},
      async (tx) => {
        opened(tx);
        await held;
        throw new Error('roll back the case');
      },
    )
    .catch(() => undefined);
  const tx = await txReady;
  return {
    port: new WorkHumanTaskGateway(parts.deps, parts.repos),
    tx,
    setEligible: (_step: HumanStepView, accountIds: readonly string[]) => {
      parts.roles.members.set('inspectors', accountIds);
      return Promise.resolve();
    },
    requireFields: (step: HumanStepView, fields: readonly string[]) => {
      parts.ir.required.set(step.nodeId, fields);
      return Promise.resolve();
    },
    close: async () => {
      release();
      await finished;
    },
  };
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});
afterAll(async () => {
  await tdb.stop();
});

describe('HumanTaskGateway contract suite', () => {
  it('passes every case', async () => {
    const results = await runHumanTaskGatewayContract(target);
    expect(results.map((r) => r.id)).toEqual(HUMAN_TASK_GATEWAY_CASES.map((c) => c.id));
    expect(results.filter((r) => r.status === 'FAILED')).toEqual([]);
  });
});
