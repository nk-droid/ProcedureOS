import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiResponse } from './support/administration-api.js';
import {
  ADMIN,
  PROCEDURE_KEY,
  QR_101,
  QR_101_ISSUE_ID,
  STRANGER,
  U1,
  U2,
  U3,
  publishReferenceProcedure,
  resultOf as ok,
  startDemoWorld,
} from './support/demo-world.js';
import type { DemoWorld } from './support/demo-world.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * Who reads a run (S03 design §4.4: PARTICIPANT and APPROVER hold `execution.read` PARTICIPATING;
 * S03-AC-023/-028). A run's participants are its initiator and requester, the holders of its held
 * or completed step assignments, the members of its open pools, the reviewers of its evidence that
 * awaits review and whoever assessed its evidence (S11 design §3.2, §4.2, §5.1; S12 UC-12-01).
 * There is no `assignStep` in R1 (PRG-DEC-02), so reassignment, completion and pooling are written
 * to the assignment row as S11 would (A5, A7, A8).
 */

/** Holds APPROVER, like the reviewers, but sits in no role mapping of the procedure. */
const OTHER = '557058:persona-other-approver';
/** Holds APPROVER and never takes part in a run. */
const IDLE = '557058:persona-idle-approver';

let tdb: TestDatabase;
let world: DemoWorld;

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);
const errorOf = (response: ApiResponse) => (response.body.ok ? null : response.body.error);
const query = (who: string, name: string, params: Record<string, unknown>) =>
  world.api.query(world.caller(who), name, params);
const command = (
  who: string,
  name: string,
  payload: Record<string, unknown>,
  options?: Record<string, unknown>,
) => world.api.command(world.caller(who), name, payload, options);

/** `getExecution` as `who`: `'READ'`, or the refusal code. */
async function reads(who: string, runId: string): Promise<string> {
  const response = await query(who, 'getExecution', { runId });
  return response.body.ok ? 'READ' : (errorOf(response)?.code ?? 'UNKNOWN');
}

const stepOf = async (runId: string, nodeId: string) => {
  const [row] = await sql<{ id: string; revision: string }>(
    `SELECT id, revision FROM step_executions WHERE run_id = $1 AND node_id = $2`,
    [runId, nodeId],
  );
  if (row === undefined) throw new Error(`no step ${nodeId}`);
  return { id: row.id, revision: Number(row.revision) };
};
const revisionsOf = async (runId: string) => {
  const [row] = await sql<{ decision_revision: string; obligation_revision: string }>(
    `SELECT decision_revision, obligation_revision FROM execution_runs WHERE id = $1`,
    [runId],
  );
  return {
    decisionRevision: Number(row?.decision_revision),
    obligationRevision: Number(row?.obligation_revision),
  };
};
const stepRevision = (step: { id: string; revision: number }) => ({
  expected: [{ aggregate: 'step_execution', id: step.id, revision: step.revision }],
});

/**
 * Every run `who` lists, `limit` at a time. A page with a next cursor is full: the filter is in the
 * statement, so readable runs further on are never cut short by hidden ones in between.
 */
async function listed(who: string, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = ok(
      await world.api.query(
        world.caller(who),
        'listExecutions',
        {},
        {
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        },
      ),
    );
    const items = (page['items'] as { runId: string }[]).map((item) => item.runId);
    cursor = page['nextCursor'] as string | undefined;
    if (cursor !== undefined) expect(items).toHaveLength(limit);
    seen.push(...items);
  } while (cursor !== undefined);
  return seen;
}

async function startRun(): Promise<string> {
  const started = ok(
    await command(U1, 'startExecution', { procedureKey: PROCEDURE_KEY, inputs: QR_101 }),
  );
  return String(started['runId']);
}

/** U1 starts the containment step and submits its evidence; it then awaits U2's review. */
async function submitContainment(
  runId: string,
): Promise<{ evidenceId: string; obligationId: string }> {
  const step = await stepOf(runId, 'collectContainment');
  ok(await command(U1, 'startStep', { runId, stepId: step.id }, stepRevision(step)));
  const [obligation] = await sql<{ id: string }>(
    `SELECT id FROM execution_obligations WHERE run_id = $1 AND obligation_key = 'containment'`,
    [runId],
  );
  const submitted = ok(
    await command(U1, 'submitEvidence', {
      runId,
      obligationId: obligation?.id,
      stepId: step.id,
      expectedRevisions: await revisionsOf(runId),
      contractRef: 'evidence:scoped-containment@1.0.0',
      content: {
        type: 'STRUCTURED_VALUE',
        fields: {
          supplierId: QR_101.supplierId,
          supplierSiteId: QR_101.supplierSiteId,
          receivingPlantId: QR_101.receivingPlantId,
          componentId: QR_101.componentId,
          componentRevision: QR_101.componentRevision,
          findingRefs: ['jira:issue:10204'],
          containmentActions: 'Suspect lots quarantined; 100% sort at receiving.',
          suspectBatchIds: ['LOT-2026-1201'],
          quarantinedQuantity: '240',
          sortInspectionReportRef: 'confluence-page:163900',
          containmentEffectiveAt: '2026-12-15T08:00:00.000Z',
          containmentStatus: 'CONTAINED',
        },
      },
    }),
  );
  return { evidenceId: String(submitted['evidenceId']), obligationId: String(obligation?.id) };
}

/** U2 accepts the containment evidence and U1 completes the step: the quality review opens. */
async function finishContainment(
  runId: string,
  evidence: { evidenceId: string; obligationId: string },
): Promise<void> {
  ok(
    await command(U2, 'recordEvidenceAssessment', {
      ...evidence,
      expectedRevisions: await revisionsOf(runId),
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
      statement: 'Checked against the source records for the scope.',
    }),
  );
  const step = await stepOf(runId, 'collectContainment');
  ok(await command(U1, 'completeStep', { runId, stepId: step.id }, stepRevision(step)));
}

/** S11 A7/A8: closes the open row of `nodeId` with a terminal status and its reason. */
async function closeAssignment(
  runId: string,
  nodeId: string,
  status: 'COMPLETED' | 'REASSIGNED' | 'CANCELLED',
): Promise<string> {
  const reason = { COMPLETED: 'COMPLETED', REASSIGNED: 'REASSIGNED', CANCELLED: 'RUN_TERMINAL' };
  const [row] = await sql<{ id: string }>(
    `UPDATE public.assignments SET status = $3, closed_at = now(), closed_reason = $4
      WHERE run_id = $1 AND node_id = $2 AND status IN ('POOL_OPEN', 'ASSIGNED', 'CLAIMED')
      RETURNING id`,
    [runId, nodeId, status, reason[status]],
  );
  if (row === undefined) throw new Error(`no open assignment on ${nodeId}`);
  return row.id;
}

/**
 * S11 A5 (`assignStep`): the open row of `nodeId` becomes `REASSIGNED` and a new open row goes to
 * a user or a pool, superseding it.
 */
async function reassign(
  runId: string,
  nodeId: string,
  to: { readonly holder: string } | { readonly pool: string },
): Promise<void> {
  const old = await closeAssignment(runId, nodeId, 'REASSIGNED');
  const pooled = 'pool' in to;
  await sql(
    `INSERT INTO public.assignments (id, tenant_id, run_id, step_id, node_id, attempt, kind,
            slot_key, stage_index, assignee_kind, assignee_account_id, pool_role_key,
            pool_mapping_key, status, due_at, source, supersedes_assignment_id, reason_code,
            display, step_revision_seen,
            decision_revision_at_activation, data_origin, namespace, sandbox)
     SELECT $2, tenant_id, run_id, step_id, node_id, attempt, kind, slot_key, stage_index, $3, $4,
            pool_role_key, $5, $6, due_at, 'MANUAL', id, 'MANAGER_REASSIGN', display,
            step_revision_seen, decision_revision_at_activation,
            data_origin, namespace, sandbox
       FROM public.assignments WHERE id = $1`,
    [
      old,
      world.api.ids.next('asg'),
      pooled ? 'POOL' : 'USER',
      pooled ? null : to.holder,
      pooled ? to.pool : null,
      pooled ? 'POOL_OPEN' : 'ASSIGNED',
    ],
  );
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  world = await startDemoWorld(tdb);
  await publishReferenceProcedure(world);
  for (const [who, name] of [
    [OTHER, 'Olive Other'],
    [IDLE, 'Ida Idle'],
  ] as const) {
    world.site.accounts.set(who, name);
    await query(who, 'getMyCapabilities', { resources: [] });
    ok(
      await command(ADMIN, 'assignRole', {
        roleKey: 'APPROVER',
        principal: { type: 'USER', id: who },
      }),
    );
  }
  world.api.expirePolicyCache();
}, 240_000);

afterAll(async () => {
  await world.api.stop();
  await tdb.stop();
});

describe('run participants (S03 PARTICIPATING)', () => {
  it('lets the requester read a new run; an approver with no part in it and a stranger read nothing', async () => {
    const runId = await startRun();
    ok(
      await command(U1, 'linkExecutionToIssue', {
        runId,
        jiraIssueId: QR_101_ISSUE_ID,
        linkRole: 'ORIGIN_REQUEST',
      }),
    );
    expect(await reads(U1, runId)).toBe('READ');
    // Same role as the reviewers (APPROVER), but no assignment and no evidence to review.
    for (const who of [U2, OTHER]) {
      expect(await reads(who, runId)).toBe('NOT_FOUND');
      const panel = ok(await query(who, 'getIssueLinks', { jiraIssueId: QR_101_ISSUE_ID }));
      expect((panel['links'] as { runId: string }[]).map((l) => l.runId)).not.toContain(runId);
    }
    // No `execution.read` at all: hidden, as a missing run is (S03-DR-050).
    expect(await reads(STRANGER, runId)).toBe('NOT_FOUND');
    expect(
      errorOf(await query(STRANGER, 'getIssueLinks', { jiraIssueId: QR_101_ISSUE_ID }))?.code,
    ).toBe('NOT_FOUND');
  });

  it('lets the reviewer of evidence awaiting review read the run, and keeps it after assessing', async () => {
    const runId = await startRun();
    const evidence = await submitContainment(runId);
    const step = await stepOf(runId, 'collectContainment');
    // U2 is in the contract's reviewer mapping (`supplier-quality`); OTHER is in none.
    expect(await reads(U2, runId)).toBe('READ');
    expect(ok(await query(U2, 'getTaskDetail', { stepId: step.id }))).toMatchObject({
      stepId: step.id,
    });
    expect(await reads(OTHER, runId)).toBe('NOT_FOUND');
    expect(errorOf(await query(OTHER, 'getTaskDetail', { stepId: step.id }))?.code).toBe(
      'NOT_FOUND',
    );
    await finishContainment(runId, evidence);
    // Nothing awaits review now; U2 assessed it, so U2 took part.
    expect(await reads(U2, runId)).toBe('READ');
    expect(await reads(OTHER, runId)).toBe('NOT_FOUND');
  });

  it('lets the approver a step is assigned to read the run; a reassigned row counts for nobody, a completed one still does', async () => {
    const runId = await startRun();
    await finishContainment(runId, await submitContainment(runId));
    const review = await stepOf(runId, 'qualityReview');
    // The quality review went to its single eligible member, U2.
    const [row] = await sql<{ assignee_account_id: string; status: string; kind: string }>(
      `SELECT assignee_account_id, status, kind FROM public.assignments WHERE step_id = $1`,
      [review.id],
    );
    expect(row).toEqual({ assignee_account_id: U2, status: 'ASSIGNED', kind: 'APPROVER' });

    // A5: a manager gives the review to OTHER, who now reads the run and the step.
    await reassign(runId, 'qualityReview', { holder: OTHER });
    expect(await reads(OTHER, runId)).toBe('READ');
    expect(ok(await query(OTHER, 'getTaskDetail', { stepId: review.id }))).toMatchObject({
      stepId: review.id,
      nodeType: 'approval',
    });
    // A5 again: moved off the step, OTHER no longer takes part.
    await reassign(runId, 'qualityReview', { holder: U2 });
    expect(await reads(OTHER, runId)).toBe('NOT_FOUND');
    expect(errorOf(await query(OTHER, 'getTaskDetail', { stepId: review.id }))?.code).toBe(
      'NOT_FOUND',
    );
    // A7: an assignment its holder completed keeps the run readable for them.
    await reassign(runId, 'qualityReview', { holder: OTHER });
    await closeAssignment(runId, 'qualityReview', 'COMPLETED');
    expect(await reads(OTHER, runId)).toBe('READ');
  });

  it('lets the members of an open pool read the run until it closes, and nobody else', async () => {
    const runId = await startRun();
    expect(await reads(U2, runId)).toBe('NOT_FOUND');
    // The containment task goes back to a pool U2 is the member of (`supplier-quality`).
    await reassign(runId, 'collectContainment', { pool: 'supplier-quality' });
    expect(await reads(U2, runId)).toBe('READ');
    expect(await reads(OTHER, runId)).toBe('NOT_FOUND');
    expect(await reads(STRANGER, runId)).toBe('NOT_FOUND');
    // A8: the pool closes without anyone acting; its members no longer take part.
    await closeAssignment(runId, 'collectContainment', 'CANCELLED');
    expect(await reads(U2, runId)).toBe('NOT_FOUND');
  });

  it('refuses a participant who may not decide an approval rather than hiding it (S03-AC-023)', async () => {
    const runId = await startRun();
    await finishContainment(runId, await submitContainment(runId));
    const review = await stepOf(runId, 'qualityReview');
    const decide = (who: string) =>
      revisionsOf(runId).then((revisions) =>
        command(who, 'decideApproval', {
          stepId: review.id,
          outcome: 'APPROVE',
          comment: 'Reviewed for the exact scope.',
          expected: { stepRevision: review.revision, ...revisions },
        }),
      );
    // U1 reads the run (its requester) but holds no approval grant; OTHER cannot read it at all.
    expect(errorOf(await decide(U1))?.code).toBe('FORBIDDEN');
    expect(errorOf(await decide(OTHER))?.code).toBe('NOT_FOUND');
    expect(errorOf(await decide(STRANGER))?.code).toBe('NOT_FOUND');
  });

  it('lists every run for a register-wide reader, the runs they take part in for a participant, none for anyone else', async () => {
    // Six new runs; U2 takes part in the second and fifth only (evidence awaiting U2's review).
    const runs: string[] = [];
    for (let i = 0; i < 6; i += 1) runs.push(await startRun());
    for (const runId of [runs[1], runs[4]]) await submitContainment(String(runId));
    const all = (
      await sql<{ id: string }>(`SELECT id FROM public.execution_runs WHERE tenant_id = $1`, [
        world.tenantId,
      ])
    ).map((row) => row.id);
    expect(all).toEqual(expect.arrayContaining(runs));
    const readable = async (who: string) => {
      const read: string[] = [];
      for (const runId of all) if ((await reads(who, runId)) === 'READ') read.push(runId);
      return read.toSorted();
    };

    // U3 (PUBLISHER_CONTROL_OWNER) reads the whole register (`execution.read` ANY).
    expect((await listed(U3, 4)).toSorted()).toEqual(all.toSorted());
    // A participant lists exactly the runs `getExecution` lets them read, page after full page.
    for (const who of [U1, U2, OTHER]) {
      const list = await listed(who, 2);
      expect(new Set(list).size).toBe(list.length);
      expect(list.toSorted()).toEqual(await readable(who));
    }
    const u2 = await listed(U2, 1);
    expect(u2).toEqual(expect.arrayContaining([runs[1], runs[4]]));
    for (const runId of [runs[0], runs[2], runs[3], runs[5]]) expect(u2).not.toContain(runId);
    const other = await listed(OTHER, 1);
    for (const runId of runs) expect(other).not.toContain(runId);
    // An APPROVER that takes part in nothing lists nothing; no `execution.read` at all is refused.
    expect(await listed(IDLE, 3)).toEqual([]);
    const refused = await world.api.query(world.caller(STRANGER), 'listExecutions', {});
    expect(errorOf(refused)?.code).toBe('FORBIDDEN');
  });
});
