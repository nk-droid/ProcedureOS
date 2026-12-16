import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ContextSnapshot,
  HumanActivationResult,
  HumanStepView,
  Instant,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { createTestDatabase, repoRoot, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RuntimeContextPort } from '../../src/modules/runtime/index.js';
import {
  InMemoryEvidenceGate,
  InMemoryHoldQuery,
  InMemoryHumanTaskGateway,
} from '../runtime/stubs/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, Caller, ScriptedSite } from './support/administration-api.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * T10-018–021 over the command pipeline and Postgres, with the S19 reference procedure v1.0.0 as
 * the pinned IR and in-memory S05/S11/S12/S16 ports: `startExecution` runs the `RUN_START`
 * checkpoint (NCR-204 → ENHANCED, an unresolved scope → CONTEXT_REVIEW, a failed resolution →
 * BLOCKED until a manual refresh), `completeStep` gates on the step's own evidence, and the
 * qualification decision ahead of containment is `OBLIGATION_UNSATISFIED` naming the open gates
 * (SEQ-07), as the S13 obligation reader reports them.
 */
const NOW = '2026-12-16T10:00:00.000Z' as Instant;
const ADMIN = '557058:admin-0001';
const OPERATOR = '557058:operator-0002';
const VERSION = 'pv_01JF00000000000000000000V1' as PrefixedId<'pv'>;
const PROCEDURE = 'prc_01JF00000000000000000000P1' as PrefixedId<'prc'>;
const ARTIFACT = `sha256:${'e'.repeat(64)}`;
const IR = JSON.parse(
  readFileSync(
    join(
      repoRoot(),
      'packages/runtime-core/test/fixtures/scoped-supplier-qualification-1.0.0.ir.json',
    ),
    'utf8',
  ),
) as unknown;

type Facts = {
  scopeResolved?: boolean | null;
  finding?: boolean;
  effectiveness?: boolean;
  state?: string;
};
/** Every resolution is a new snapshot: S05 never returns the same ID twice. */
let resolutions = 0;

/** An S05 snapshot of `qualityContext` read at NOW from both required registers. */
function snapshot(runId: string, facts: Facts): ContextSnapshot {
  const field = (value: unknown, valueState = value === null ? 'NULL_UNKNOWN' : 'VALUE') => ({
    value,
    valueState,
    reasons: [],
    provenanceClass: 'AUTHORITATIVE_SOURCE',
    queryMethods: ['DIRECT_SOURCE_API'],
    discoveryMethods: [],
    verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
    graphAttributed: false,
    sourceRefs: [],
    inclusion: [],
  });
  const source = (sourceKey: string) => ({
    sourceKey,
    role: 'REQUIRED',
    adapterRef: 'adapter:jira-scoped-quality@1.0.0',
    checkedAt: NOW,
    coverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
    accessContext: 'INVOKING_USER',
    truncated: false,
  });
  resolutions += 1;
  const id = `css_01JF${'0'.repeat(15)}${String(resolutions).padStart(4, '0')}${runId.slice(-3)}`;
  return {
    id,
    hash: `sha256:${'c'.repeat(64)}`,
    runId,
    evaluation: { accessContext: 'INVOKING_USER', evaluationTime: NOW, checkedAt: NOW },
    facts: {
      qualityContext: {
        schemaRef: 'schema:scoped-quality-context@1.0.0',
        required: true,
        state: facts.state ?? 'known',
        fields: {
          state: field(facts.state ?? 'known', 'SYSTEM'),
          scopeResolved: field(facts.scopeResolved === undefined ? true : facts.scopeResolved),
          applicableUnresolvedFinding: field(facts.finding ?? false),
          requiredEffectivenessUnverified: field(facts.effectiveness ?? false),
          nonWaivableBlocker: field(false),
          // Identity and provenance no rule reads: they change with every read.
          snapshotId: field(id, 'SYSTEM'),
          sourceFindingIds: field(facts.finding === true ? ['jira:issue:10204'] : []),
        },
      },
    },
    sources: [source('qualityFindingRegister'), source('correctiveActionRegister')],
  } as unknown as ContextSnapshot;
}

/** S05 as a script: the facts the next resolution returns, or a failure. */
const context = {
  facts: {} as Facts | 'FAIL',
  calls: [] as { kind: string; linkedIssueId: string | null }[],
};
const contextPort: RuntimeContextPort = {
  resolveForRun(_ctx, req) {
    context.calls.push({ kind: req.kind, linkedIssueId: req.linkedIssueId });
    const facts = context.facts;
    if (facts === 'FAIL') return Promise.reject(new Error('register unavailable'));
    return Promise.resolve(snapshot(req.runId, facts));
  },
};

/** S11 with the operator eligible for every human step. */
class EveryoneOperates extends InMemoryHumanTaskGateway {
  override async onStepActivated(tx: Tx, step: HumanStepView): Promise<HumanActivationResult> {
    await this.setEligible(step, [OPERATOR]);
    return super.onStepActivated(tx, step);
  }
}

const evidence = new InMemoryEvidenceGate();
let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;

const operator = (): Caller => ({ site, accountId: OPERATOR });
const ok = (response: Awaited<ReturnType<AdministrationApi['command']>>) => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};
const sql = <T>(text: string, params: unknown[] = []) =>
  tdb.postgres.sql<T & Record<string, unknown>>(text, params);
const control = () => {
  const composed = api.runtime?.control;
  if (composed === undefined || composed === null) throw new Error('runtime control not composed');
  return composed;
};
const reader = () => {
  const composed = api.runtime?.obligations;
  if (composed === undefined || composed === null) {
    throw new Error('obligation reader not composed');
  }
  return composed;
};
const asOperator = () =>
  trustedContext({
    tenantId,
    principal: { type: 'USER', accountId: OPERATOR },
    receivedAt: NOW,
  });

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  api = await startAdministrationApi(tdb, {
    now: NOW,
    runtime: {
      artifacts: {
        getArtifact: () =>
          Promise.resolve({
            manifest: { procedureId: PROCEDURE, semver: '1.0.0' },
            ir: IR,
            artifactHash: ARTIFACT,
          }),
      },
      selector: {
        selectEligibleVersion: (_tx, _ctx, req) =>
          Promise.resolve(
            req.procedureKey === 'manufacturing.scoped-supplier-qualification'
              ? {
                  outcome: 'SELECTED',
                  versionId: VERSION,
                  semver: '1.0.0',
                  artifactHash: ARTIFACT,
                  irHash: ARTIFACT,
                  effectiveFrom: NOW,
                  applicabilityHash: ARTIFACT,
                }
              : { outcome: 'NO_ELIGIBLE_VERSION', reasons: [{ code: 'PROCEDURE_NOT_FOUND' }] },
          ),
      },
      context: contextPort,
      human: new EveryoneOperates(),
      holds: new InMemoryHoldQuery(),
      evidence,
    },
  });
  site = api.site();
  site.accounts.set(ADMIN, 'Ada Admin');
  site.accounts.set(OPERATOR, 'Oscar Operator');
  site.admins.add(ADMIN);
  ok(
    await api.command({ site, accountId: ADMIN, userToken: true }, 'claimTenantAdministration', {}),
  );
  tenantId = await api.tenantOf(site);
  ok(
    await api.command({ site, accountId: ADMIN }, 'assignRole', {
      roleKey: 'OPERATIONS_MANAGER',
      principal: { type: 'USER', id: OPERATOR },
    }),
  );
  api.expirePolicyCache();
}, 180_000);

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(() => {
  context.facts = {};
  context.calls.length = 0;
});

const QR_101 = {
  qualificationRequestKey: 'QR-101',
  supplierId: 'SUP-ACME',
  supplierSiteId: 'SUP-ACME-SITE-01',
  receivingPlantId: 'NS-PLANT-01',
  componentId: 'BRK-17',
  componentRevision: 'C',
  declaredCriticality: 'high',
};

async function start(facts: Facts | 'FAIL') {
  context.facts = facts;
  return api.command(operator(), 'startExecution', {
    procedureKey: 'manufacturing.scoped-supplier-qualification',
    inputs: QR_101,
    linkedIssueRef: { issueId: '10101' },
  });
}

const revisionsOf = async (runId: unknown) => {
  const [row] = await sql<{ decision_revision: string; obligation_revision: string }>(
    `SELECT decision_revision, obligation_revision FROM execution_runs WHERE id = $1`,
    [runId],
  );
  return {
    decisionRevision: Number(row?.decision_revision),
    obligationRevision: Number(row?.obligation_revision),
  };
};

/** S10's clearance of the run's qualification decision against `expected` revisions. */
const assertDecision = (
  runId: PrefixedId<'run'>,
  expected: { decisionRevision: number; obligationRevision: number },
) =>
  tdb.db.withTenantTx(asOperator(), {}, (tx) =>
    control().assertControlledAction(tx, asOperator(), {
      runId,
      action: 'QUALIFICATION_DECISION',
      expected,
    }),
  );

const stepRow = async (runId: unknown, nodeId: string) => {
  const [row] = await sql<{ id: string; state: string; revision: string }>(
    `SELECT id, state, revision FROM step_executions WHERE run_id = $1 AND node_id = $2`,
    [runId, nodeId],
  );
  if (row === undefined) throw new Error(`no step ${nodeId}`);
  return { ...row, revision: Number(row.revision) };
};

describe('runtime commands over Postgres (T10-018–021)', () => {
  it('starts QR-101 with NCR-204 on the ENHANCED route and records the decision', async () => {
    const result = ok(await start({ finding: true }));
    expect(result).toMatchObject({
      state: 'RUNNING',
      versionId: VERSION,
      pendingCheckpoint: false,
    });
    expect(context.calls).toEqual([{ kind: 'RUN_START', linkedIssueId: '10101' }]);
    const [decision] = await sql<{ route: string }>(
      `SELECT route FROM decision_evaluations WHERE run_id = $1`,
      [result['runId']],
    );
    expect(decision?.route).toBe('ENHANCED');
    const [checkpoint] = await sql<{ outcome: string; kind: string }>(
      `SELECT outcome, kind FROM execution_checkpoints WHERE run_id = $1`,
      [result['runId']],
    );
    expect(checkpoint).toMatchObject({ outcome: 'NEW_DECISION', kind: 'RUN_START' });
    expect((await stepRow(result['runId'], 'collectContainment')).state).toBe('ASSIGNED');
  });

  it('refuses the qualification decision ahead of containment, naming the open gates', async () => {
    const runId = ok(await start({ finding: true }))['runId'] as PrefixedId<'run'>;
    const decisionStep = await stepRow(runId, 'recordQualificationDecision');
    const refusal = await tdb.db
      .withTenantTx(asOperator(), {}, (tx) =>
        control().assertControlledAction(tx, asOperator(), {
          runId,
          stepId: decisionStep.id as PrefixedId<'stp'>,
          action: 'QUALIFICATION_DECISION',
          expected: { decisionRevision: 1, obligationRevision: 1 },
        }),
      )
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(DomainRejection);
    const rejection = refusal as DomainRejection;
    expect(rejection.code).toBe('OBLIGATION_UNSATISFIED');
    expect(rejection.fieldErrors.map((e) => e.path)).toEqual([
      'obligations.complianceReview',
      'obligations.containment',
      'obligations.financeApproval',
      'obligations.independentQuality',
      'obligations.restrictedDisposition',
      'obligations.supplierIdentity',
    ]);
    const report = await tdb.db.withTenantTx(asOperator(), {}, (tx) =>
      reader().getRunObligations(tx, runId),
    );
    expect(report?.qualificationStep).toMatchObject({ nodeId: 'recordQualificationDecision' });
    expect(report?.missingForQualification.map((o) => o.key)).toEqual([
      'complianceReview',
      'containment',
      'financeApproval',
      'independentQuality',
      'restrictedDisposition',
      'supplierIdentity',
    ]);
    expect(report?.obligations.find((o) => o.key === 'containment')).toMatchObject({
      status: 'ACTIVE',
      evidenceContractRef: 'evidence:scoped-containment@1.0.0',
    });
  });

  it('completes containment only with accepted evidence, then moves to the quality review', async () => {
    const runId = ok(await start({ finding: true }))['runId'] as string;
    const step = await stepRow(runId, 'collectContainment');
    const expected = (revision: number) => ({
      expected: [{ aggregate: 'step_execution', id: step.id, revision }],
    });
    const started = ok(
      await api.command(
        operator(),
        'startStep',
        { runId, stepId: step.id },
        expected(step.revision),
      ),
    );
    expect(started).toMatchObject({ state: 'IN_PROGRESS' });
    const revision = (await stepRow(runId, 'collectContainment')).revision;
    const early = await api.command(
      operator(),
      'completeStep',
      { runId, stepId: step.id },
      expected(revision),
    );
    expect(early.body.ok ? null : early.body.error?.code).toBe('EVIDENCE_NOT_ACCEPTED');

    const report = await tdb.db.withTenantTx(asOperator(), {}, (tx) =>
      reader().getRunObligations(tx, runId as PrefixedId<'run'>),
    );
    const containment = report?.obligations.find((o) => o.key === 'containment');
    if (report === null || containment === undefined || report.decisionId === undefined) {
      throw new Error('no containment obligation');
    }
    await evidence.acceptEvidence({
      ...containment,
      runId: report.runId,
      obligationKey: containment.key,
      instanceSeq: 1,
      stepIds: [step.id as PrefixedId<'stp'>],
      decisionId: report.decisionId,
      decisionRevision: report.decisionRevision,
      obligationRevision: report.obligationRevision,
      supportingFactsHash: ARTIFACT,
      procedureVersionId: VERSION,
      dataOrigin: 'LIVE',
    });
    const done = ok(
      await api.command(operator(), 'completeStep', { runId, stepId: step.id }, expected(revision)),
    );
    expect(done).toMatchObject({ state: 'COMPLETED', outcome: 'COMPLETED', runState: 'RUNNING' });
    expect((await stepRow(runId, 'qualityReview')).state).toBe('WAITING_APPROVAL');
  });

  it('routes an unresolved scope to CONTEXT_REVIEW', async () => {
    const runId = ok(await start({ scopeResolved: null, state: 'unknown' }))['runId'];
    const [decision] = await sql<{ route: string }>(
      `SELECT route FROM decision_evaluations WHERE run_id = $1`,
      [runId],
    );
    expect(decision?.route).toBe('CONTEXT_REVIEW');
    expect((await stepRow(runId, 'contextReview')).state).toBe('ASSIGNED');
    expect((await stepRow(runId, 'collectContainment')).state).toBe('LOCKED');
  });

  it('blocks a run whose first checkpoint fails until a manual refresh decides', async () => {
    const result = ok(await start('FAIL'));
    expect(result).toMatchObject({ state: 'BLOCKED', pendingCheckpoint: true });
    const runId = result['runId'] as PrefixedId<'run'>;
    const [failed] = await sql<{ outcome: string; snapshot_id: string | null }>(
      `SELECT outcome, snapshot_id FROM execution_checkpoints WHERE run_id = $1`,
      [runId],
    );
    expect(failed).toMatchObject({ outcome: 'RESOLUTION_FAILED', snapshot_id: null });

    context.facts = {};
    const refreshed = await control().runCheckpoint(asOperator(), {
      runId,
      kind: 'MANUAL_REFRESH',
      causationId: 'test-refresh',
    });
    expect(refreshed).toMatchObject({ outcome: 'NEW_DECISION', freshnessOk: true });
    const [run] = await sql<{ state: string }>(`SELECT state FROM execution_runs WHERE id = $1`, [
      runId,
    ]);
    expect(run?.state).toBe('RUNNING');
    expect((await stepRow(runId, 'collectSupplierIdentity')).state).toBe('ASSIGNED');
  });

  it('reaffirms a re-read of unchanged facts under a new snapshot ID (S10-DR-025)', async () => {
    const runId = ok(await start({ finding: true }))['runId'] as PrefixedId<'run'>;
    const before = await revisionsOf(runId);
    const reread = await control().runCheckpoint(asOperator(), {
      runId,
      kind: 'CONTROLLED_APPROVAL',
      causationId: 'test-approval-checkpoint',
    });
    expect(reread).toMatchObject({ outcome: 'REAFFIRMED' });
    expect(await revisionsOf(runId)).toEqual(before);
    const checkpoints = await sql<{ snapshot_id: string }>(
      `SELECT snapshot_id FROM execution_checkpoints WHERE run_id = $1 ORDER BY checked_at, id`,
      [runId],
    );
    expect(new Set(checkpoints.map((c) => c.snapshot_id)).size).toBe(2);
    // The revisions read before the re-read still clear a controlled action.
    await expect(assertDecision(runId, before)).rejects.toMatchObject({
      code: 'OBLIGATION_UNSATISFIED',
    });
  });

  it('supersedes on a changed material fact: old revisions are DECISION_SUPERSEDED', async () => {
    const runId = ok(await start({ finding: true }))['runId'] as PrefixedId<'run'>;
    const before = await revisionsOf(runId);
    context.facts = { finding: true, effectiveness: true };
    const changed = await control().runCheckpoint(asOperator(), {
      runId,
      kind: 'CONTROLLED_APPROVAL',
      causationId: 'test-approval-checkpoint',
    });
    expect(changed).toMatchObject({ outcome: 'NEW_DECISION' });
    const after = await revisionsOf(runId);
    expect(after.decisionRevision).toBe(before.decisionRevision + 1);
    await expect(assertDecision(runId, before)).rejects.toMatchObject({
      code: 'DECISION_SUPERSEDED',
    });
  });

  it('answers a replayed start with the stored run and decision after a re-read', async () => {
    context.facts = { finding: true };
    const payload = {
      procedureKey: 'manufacturing.scoped-supplier-qualification',
      inputs: QR_101,
      linkedIssueRef: { issueId: '10101' },
    };
    const key = { idempotencyKey: 'runtime-start-replay-0001' };
    const first = ok(await api.command(operator(), 'startExecution', payload, key));
    const runId = first['runId'] as PrefixedId<'run'>;
    await control().runCheckpoint(asOperator(), {
      runId,
      kind: 'MANUAL_REFRESH',
      causationId: 'test-refresh',
    });
    // The stored response: the same run, no second start, no new decision.
    expect(ok(await api.command(operator(), 'startExecution', payload, key))).toEqual(first);
    const decisions = await sql<{ id: string }>(
      `SELECT id FROM decision_evaluations WHERE run_id = $1`,
      [runId],
    );
    expect(decisions).toHaveLength(1);
  });

  it('refuses a procedure with no eligible version', async () => {
    const response = await api.command(operator(), 'startExecution', {
      procedureKey: 'unknown.procedure',
      inputs: {},
    });
    expect(response.body.ok ? null : response.body.error?.code).toBe('NO_ELIGIBLE_VERSION');
  });
});
