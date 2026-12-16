import { RUNTIME_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  AuditEventInput,
  AuditWriter,
  Instant,
  OutboxWriter,
  Sha256,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelOutboxWriter, UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import type { ExecState, ExecStep, ReduceOk } from '@procedureos/runtime-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RuntimeStateRepository } from '../../src/modules/runtime/repo/state-repository.js';
import type { RunHeader } from '../../src/modules/runtime/repo/state-repository.js';
import { persistExecState } from '../../src/modules/runtime/services/persist.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T10-016: the state repository and the diff writer. State round-trips through the tables; run,
 * rows, audit and outbox commit together or not at all (S10-DR-080); updates check revisions;
 * the database guards still apply under the repository; another tenant sees nothing (INV-01).
 */
const AT = '2026-12-10T12:00:00.000Z' as Instant;
const HASH = `sha256:${'0'.repeat(64)}` as Sha256;
const ids = new UlidGenerator();
const clock = new FixedClock(AT);
const repo = new RuntimeStateRepository(clock);
const outbox = new KernelOutboxWriter({ ids, events: buildEventRegistry(RUNTIME_EVENTS) });

let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;
let audits: AuditEventInput[];
const audit: AuditWriter = {
  append: (_tx, input) => {
    audits.push(input);
    return Promise.resolve(ids.next('aud'));
  },
};

const inTenant = <T>(tenant: TenantId, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }), {}, fn);

const header = (tenantId: TenantId): RunHeader => ({
  tenantId,
  initiatedBy: { type: 'USER', accountId: 'account-0001' },
  requesterAccountId: null,
  initiatingSurface: 'UI_GLOBAL_PAGE',
  inputsHash: HASH,
  namespace: 'demo:runtime',
  correlationId: ids.next('cor'),
  contextContractRef: null,
  rulesHash: null,
  authorityMode: null,
  qualificationScopeVersionId: null,
  scopeHash: null,
});

const step = (overrides: Partial<ExecStep> = {}): ExecStep => ({
  stepId: ids.next('stp'),
  nodeId: 'inspectBatch',
  nodeType: 'human_task',
  tokenKey: 'main',
  attempt: 1,
  iteration: 0,
  state: 'READY',
  revision: 1,
  outcome: null,
  blockReasons: [],
  activationKind: 'GRAPH',
  activatedByDecisionId: null,
  assignmentRef: null,
  dueAt: null,
  readyAt: AT,
  startedAt: null,
  completedAt: null,
  completedBy: null,
  completionBasis: null,
  skipReason: null,
  waiverId: null,
  supersededByStepId: null,
  exceptionPath: false,
  ...overrides,
});

function newState(): ExecState {
  const decisionId = ids.next('dec');
  return {
    run: {
      runId: ids.next('run'),
      procedureId: ids.next('prc'),
      procedureKey: 'incoming-inspection',
      procedureVersionId: ids.next('pv'),
      versionLabel: '1.0.0',
      artifactHash: HASH,
      state: 'RUNNING',
      revisions: { execution: 1, context: 1, decision: 1, obligation: 1 },
      blockReasons: [],
      pause: null,
      terminal: null,
      currentDecisionId: decisionId,
      currentSnapshotId: null,
      takenRoutes: {},
      finalDecisionAck: null,
      needsAdvance: false,
      dataOrigin: 'SYNTHETIC',
      startedAt: AT,
      completedAt: null,
    },
    steps: [step()],
    obligations: [
      {
        obligationId: ids.next('obl'),
        key: 'supplierCertificate',
        instanceSeq: 1,
        lifecycle: 'EXECUTION_GATE',
        applicability: 'ACTIVATED_BY_RULE',
        status: 'ACTIVE',
        activationState: 'ACTIVATED_BY_CURRENT_DECISION',
        activatedByDecisionId: decisionId,
        activatedAt: AT,
        activatedObligationRevision: 1,
        activatingRuleId: 'needsCertificate',
        activatingFacts: { inputNames: [], factIds: [], valuesHash: HASH, snapshotId: null },
        governingSource: { ruleProvenance: 'source-clause:qa-7.1' },
        evidenceContractRef: 'supplier-certificate@1',
        approvalRoleKey: null,
        nodeId: 'inspectBatch',
        waivable: true,
        reusePolicy: 'SAME_SUPPORTING_FACTS',
        currentDecisionId: decisionId,
        satisfied: null,
        reviewRequired: null,
        waiverId: null,
        trackedOnQualification: false,
        statusChangedAt: AT,
      },
    ],
    variables: {
      lotSize: {
        key: 'lotSize',
        version: 1,
        value: { t: 'integer', v: 40 },
        valueHash: HASH,
        sensitivity: 'INTERNAL',
        source: 'INPUT',
        writtenByStepId: null,
        decisionId: null,
      },
    },
  };
}

const result = (state: ExecState, events: ReduceOk['events'] = []): ReduceOk => ({
  ok: true,
  state,
  effects: [],
  events,
  audits: [],
});

async function outboxTypes(runId: string): Promise<string[]> {
  const rows = await tdb.postgres.sql<{ event_type: string }>(
    `SELECT event_type FROM kernel.outbox_events WHERE aggregate_id = $1 ORDER BY event_type`,
    [runId],
  );
  return rows.map((r) => r.event_type);
}

/** Starts a run for tenant A; returns the header and the state as stored. */
async function started(): Promise<{ h: RunHeader; state: ExecState }> {
  const h = header(tenantA);
  const state = newState();
  await inTenant(tenantA, (tx) =>
    persistExecState(
      tx,
      { repo, audit, outbox },
      {
        header: h,
        before: null,
        result: result(state),
        occurredAt: AT,
      },
    ),
  );
  return { h, state };
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  audits = [];
  tenantA = ids.next('tnt');
  tenantB = ids.next('tnt');
  for (const tenant of [tenantA, tenantB]) {
    await tdb.postgres.sql(
      `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
       VALUES ($1, $2, 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
      [tenant, `cloud-${tenant.slice(4).toLowerCase()}`],
    );
  }
});

describe('RuntimeStateRepository and persistExecState (T10-016)', () => {
  it('round-trips a new run with its steps, obligations and variables', async () => {
    const { h, state } = await started();
    const loaded = await inTenant(tenantA, (tx) => repo.lockState(tx, state.run.runId));
    expect(loaded?.state).toEqual(state);
    expect(loaded?.header).toEqual(h);
  });

  it('writes changed rows, versions variables and emits events with the new revision', async () => {
    const { h, state } = await started();
    const [first] = state.steps;
    if (first === undefined) throw new Error('fixture has a step');
    const next: ExecState = {
      ...state,
      run: { ...state.run, state: 'WAITING', revisions: { ...state.run.revisions, execution: 2 } },
      steps: [{ ...first, state: 'ASSIGNED', revision: 2 }, step({ nodeId: 'approveBatch' })],
      variables: {
        lotSize: { ...state.variables['lotSize']!, version: 2, value: { t: 'integer', v: 41 } },
      },
    };
    const outcome = await inTenant(tenantA, async (tx) => {
      const before = await repo.lockState(tx, state.run.runId);
      return persistExecState(
        tx,
        { repo, audit, outbox },
        {
          header: h,
          before: before?.state ?? null,
          result: result(next, [
            {
              type: 'ExecutionStateChanged',
              data: {
                runId: state.run.runId,
                from: 'RUNNING',
                to: 'WAITING',
                blockReasonCodes: [],
              },
            },
          ]),
          occurredAt: AT,
        },
      );
    });
    expect(outcome.executionRevision).toBe(2);
    const loaded = await inTenant(tenantA, (tx) => repo.findState(tx, state.run.runId));
    expect(loaded?.state).toEqual(next);
    expect(await outboxTypes(state.run.runId)).toEqual(['ExecutionStateChanged']);
    const versions = await tdb.postgres.sql<{ version: number; is_current: boolean }>(
      `SELECT version, is_current FROM public.execution_variables WHERE run_id = $1 ORDER BY version`,
      [state.run.runId],
    );
    expect(versions).toEqual([
      { version: 1, is_current: false },
      { version: 2, is_current: true },
    ]);
  });

  it('commits nothing when a later write in the unit fails', async () => {
    const failing: OutboxWriter = { enqueue: () => Promise.reject(new Error('outbox down')) };
    const state = newState();
    await expect(
      inTenant(tenantA, (tx) =>
        persistExecState(
          tx,
          { repo, audit, outbox: failing },
          {
            header: header(tenantA),
            before: null,
            result: result(state, [
              {
                type: 'ExecutionStateChanged',
                data: {
                  runId: state.run.runId,
                  from: 'READY',
                  to: 'RUNNING',
                  blockReasonCodes: [],
                },
              },
            ]),
            occurredAt: AT,
          },
        ),
      ),
    ).rejects.toThrow(/outbox down/);
    expect(
      await tdb.postgres.sql('SELECT id FROM public.execution_runs WHERE id = $1', [
        state.run.runId,
      ]),
    ).toEqual([]);
  });

  it('rejects a step written from a stale revision', async () => {
    const { h, state } = await started();
    const [first] = state.steps;
    if (first === undefined) throw new Error('fixture has a step');
    await expect(
      inTenant(tenantA, async (tx) => {
        await repo.lockState(tx, state.run.runId);
        await repo.updateStep(
          tx,
          h,
          state.run,
          { ...first, revision: 7 },
          { ...first, state: 'ASSIGNED' },
        );
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT_STALE_REVISION' });
  });

  it('keeps the database guards under the repository', async () => {
    const { h, state } = await started();
    const [first] = state.steps;
    if (first === undefined) throw new Error('fixture has a step');
    const done = { ...first, state: 'COMPLETED' as const, completedAt: AT };
    await inTenant(tenantA, async (tx) => {
      await repo.lockState(tx, state.run.runId);
      await repo.updateStep(tx, h, state.run, first, done);
    });
    await expect(
      inTenant(tenantA, async (tx) => {
        await repo.lockState(tx, state.run.runId);
        await repo.updateStep(
          tx,
          h,
          state.run,
          { ...done, revision: 2 },
          { ...done, state: 'READY' },
        );
      }),
    ).rejects.toThrow(/POS_TERMINAL_STEP/);
  });

  it('shows another tenant nothing of the run (INV-01)', async () => {
    const { state } = await started();
    expect(await inTenant(tenantB, (tx) => repo.findState(tx, state.run.runId))).toBeNull();
    expect(await inTenant(tenantB, (tx) => repo.lockState(tx, state.run.runId))).toBeNull();
  });
});
