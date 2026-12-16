import type { CommandOutcome } from '@procedureos/kernel';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TENANT_ID } from '../runtime/contract/harness.js';
import { createDecideHarness, decisionPayload } from '../work/decide-harness.js';
import type { DecideHarness } from '../work/decide-harness.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * T11-013: `decideApproval` end to end through the command bus on a real database (S11-AC-007,
 * -015, -016, -019 to -023, -028, -029, -031 to -033). S10 and S12 are fakes; S03 is `EngineIam`,
 * which checks grants and membership at call time and runs S03's own SoD engine.
 */
let tdb: TestDatabase;
let h: DecideHarness;

const MAPPING = 'supplier-quality';
const Q = 'acct-q';

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});
afterAll(async () => {
  await tdb.stop();
});
beforeEach(async () => {
  await tdb.reset();
  await tdb.postgres.sql(
    `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
     VALUES ($1, 'cloud-0001', 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
    [TENANT_ID],
  );
  h = createDecideHarness(tdb);
  h.roles.members.set(MAPPING, [Q, 'acct-q2']);
  for (const account of [Q, 'acct-q2', 'acct-requester', 'acct-p', 'acct-x']) {
    h.iam.grants.add(account);
  }
  h.iam.member(MAPPING, Q);
  h.iam.member(MAPPING, 'acct-q2');
});

type Row = Record<string, unknown>;

const records = (stepId?: string) =>
  tdb.postgres.sql<Row>(
    `SELECT * FROM public.approval_records ${stepId === undefined ? '' : 'WHERE step_id = $1'}
     ORDER BY decided_at, id`,
    stepId === undefined ? [] : [stepId],
  );
const assignments = (stepId: string) =>
  tdb.postgres.sql<{
    status: string;
    closed_reason: string | null;
    claimed_by_account_id: string | null;
  }>(
    `SELECT status, closed_reason, claimed_by_account_id FROM public.assignments
     WHERE step_id = $1 ORDER BY created_at, id`,
    [stepId],
  );
const events = (type: string) =>
  tdb.postgres.sql<{ envelope: { data: Row } }>(
    `SELECT envelope FROM kernel.outbox_events WHERE event_type = $1 ORDER BY id`,
    [type],
    'pos_kernel',
  );
const audits = (kind: string) =>
  tdb.postgres.sql<{ action: string; payload: Row | null; authz_policy_version_id: string | null }>(
    `SELECT action, payload, authz_policy_version_id FROM kernel.audit_events
     WHERE kind = $1 ORDER BY seq`,
    [kind],
  );

function rejected(outcome: CommandOutcome) {
  if (outcome.ok) throw new Error(`expected a rejection, got ${JSON.stringify(outcome.body)}`);
  return {
    code: outcome.rejection.code,
    fields: outcome.rejection.fieldErrors.map((f) => `${f.path}:${f.code}`),
    reason: outcome.rejection.reason,
  };
}

function succeeded(outcome: CommandOutcome) {
  if (!outcome.ok) {
    throw new Error(
      `expected success, got ${outcome.rejection.code} (${String(outcome.rejection.reason)})`,
    );
  }
  return outcome.body.result as {
    approvalRecordId: string;
    nodeResolved: boolean;
    nodeOutcome?: string;
    pendingSlots: string[];
    revisions: Record<string, number>;
  };
}

describe('a recorded decision (S11-AC-015)', () => {
  it('records every field once, resolves the node through S10 and emits ApprovalDecided', async () => {
    const step = await h.openStep();
    const result = succeeded(
      await h.decide(Q, decisionPayload(step, 'APPROVE', { comment: 'Looks right.' })),
    );
    expect(result).toMatchObject({ nodeResolved: true, nodeOutcome: 'APPROVE', pendingSlots: [] });
    expect(result.revisions).toEqual({ step: 3, execution: 6, decision: 1, obligation: 3 });

    const [row, ...rest] = await records(step.stepId);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: result.approvalRecordId,
      run_id: step.runId,
      node_id: 'qualityReview',
      attempt: 1,
      record_kind: 'DECISION',
      slot_key: 'main',
      outcome: 'APPROVE',
      comment: 'Looks right.',
      actor_account_id: Q,
      principal_type: 'USER',
      decision_id: 'dec_01JF0000000000000000000001',
      decision_revision: 1,
      obligation_revision: 3,
      checkpoint_id: 'chk_01JF0000000000000000000001',
      clearance_id: 'clr-1',
      obligation_keys: ['independentQuality'],
      data_origin: 'SYNTHETIC',
      authz: { policyVersionId: 'policy-v7', evaluatedPrincipal: `user:${Q}` },
      sod: {
        requesterAccountId: 'acct-requester',
        performerAccountIds: [],
        wouldBeSoleApprover: false,
        requiredApprovals: 1,
      },
      aggregate_after: { resolved: true, outcome: 'APPROVE' },
    });
    expect(row?.['approval_policy_hash']).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(String(row?.['correlation_id'])).toMatch(/^cor_/);

    expect(h.runtime.applied).toEqual([
      { stepId: step.stepId, outcome: 'APPROVE', ids: [result.approvalRecordId] },
    ]);
    expect(h.runtime.checkpoints).toEqual([{ kind: 'CONTROLLED_APPROVAL', stepId: step.stepId }]);
    expect(h.runtime.steps.get(step.stepId)?.state).toBe('COMPLETED');
    // One pool assignment, completed by the decider.
    expect(await assignments(step.stepId)).toEqual([
      { status: 'COMPLETED', closed_reason: 'COMPLETED', claimed_by_account_id: Q },
    ]);
    const decided = await events('ApprovalDecided');
    expect(decided.map((e) => e.envelope.data)).toEqual([
      expect.objectContaining({
        approvalRecordId: result.approvalRecordId,
        outcome: 'APPROVE',
        actorAccountId: Q,
        nodeResolved: true,
        nodeOutcome: 'APPROVE',
        countedApprovalRecordIds: [result.approvalRecordId],
      }),
    ]);
    expect(JSON.stringify(decided)).not.toContain('Looks right.');
    const [command] = await audits('COMMAND');
    expect(command?.action).toBe('decideApproval');
    expect(JSON.stringify(command?.payload)).not.toContain('Looks right.');
  });

  it('names an assigned approver’s own assignment and cancels another user’s', async () => {
    h.roles.members.set(MAPPING, ['acct-q2']);
    const step = await h.openStep();
    // B joined after activation: membership is evaluated at decision time (S11-AC-020).
    h.iam.member(MAPPING, 'acct-b');
    h.iam.grants.add('acct-b');
    const result = succeeded(await h.decide('acct-b', decisionPayload(step)));
    const [row] = await records(step.stepId);
    expect(row?.['assignment_id']).toBeNull();
    expect(result.nodeResolved).toBe(true);
    expect(await assignments(step.stepId)).toEqual([
      { status: 'CANCELLED', closed_reason: 'RESOLVED_BY_OTHERS', claimed_by_account_id: null },
    ]);
  });
});

describe('outcome and comment rules (S11-AC-016)', () => {
  it('requires a comment to reject, then resolves REJECT', async () => {
    const step = await h.openStep();
    expect(rejected(await h.decide(Q, decisionPayload(step, 'REJECT')))).toMatchObject({
      code: 'VALIDATION_FAILED',
      fields: ['payload.comment:CUSTOM:COMMENT_REQUIRED'],
    });
    expect(h.runtime.checkpoints).toEqual([]);
    const result = succeeded(
      await h.decide(Q, decisionPayload(step, 'REJECT', { comment: 'Containment missing.' })),
    );
    expect(result).toMatchObject({ nodeResolved: true, nodeOutcome: 'REJECT' });
    expect(h.runtime.applied.map((a) => a.outcome)).toEqual(['REJECT']);
  });
});

describe('decision-time authorization (S11-AC-019, -020, -007)', () => {
  it('refuses a user outside the mapping, with no record and no checkpoint, audited', async () => {
    const step = await h.openStep();
    expect(rejected(await h.decide('acct-x', decisionPayload(step)))).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await records()).toEqual([]);
    expect(h.runtime.checkpoints).toEqual([]);
    const [rejection] = await audits('REJECTION');
    expect(rejection).toMatchObject({
      action: 'decideApproval',
      authz_policy_version_id: 'policy-v7',
    });
  });

  it('refuses a member removed after activation', async () => {
    const step = await h.openStep();
    h.iam.remove(MAPPING, Q);
    expect(rejected(await h.decide(Q, decisionPayload(step))).code).toBe('FORBIDDEN');
    expect(await records()).toEqual([]);
  });

  it('refuses an agent acting for an authorized approver before any lookup', async () => {
    const step = await h.openStep();
    const outcome = await h.decide(Q, decisionPayload(step), {
      principal: { type: 'AGENT_ON_BEHALF_OF_USER', accountId: Q, agent: 'ROVO', toolKey: 'x' },
    });
    expect(rejected(outcome).code).toBe('FORBIDDEN');
    expect(h.runtime.checkpoints).toEqual([]);
    expect(await records()).toEqual([]);
  });
});

describe('separation of duties at decision time (S11-AC-021, -022)', () => {
  it('refuses the requester who is also a mapped approver', async () => {
    h.iam.member(MAPPING, 'acct-requester');
    const step = await h.openStep();
    expect(rejected(await h.decide('acct-requester', decisionPayload(step))).code).toBe(
      'SOD_VIOLATION',
    );
    expect(await records()).toEqual([]);
    expect(h.runtime.checkpoints).toEqual([]);
    const [rejection] = await audits('REJECTION');
    expect(rejection?.authz_policy_version_id).toBe('policy-v7');
  });

  it('refuses the requester who reaches the mapping through a group', async () => {
    h.iam.member(MAPPING, 'acct-requester', { via: 'GROUP', memberDecisionGrant: true });
    const step = await h.openStep();
    expect(rejected(await h.decide('acct-requester', decisionPayload(step))).code).toBe(
      'SOD_VIOLATION',
    );
  });

  it('refuses a group member without a decision grant', async () => {
    h.iam.member(MAPPING, 'acct-g', { via: 'GROUP', memberDecisionGrant: false });
    h.iam.grants.add('acct-g');
    const step = await h.openStep();
    expect(rejected(await h.decide('acct-g', decisionPayload(step))).code).toBe('SOD_VIOLATION');
  });

  it('refuses a performer of covered work who became one after activation', async () => {
    h.iam.member(MAPPING, 'acct-p');
    const step = await h.openStep();
    // The activation pool did not bar P; P completes `collectContainment` afterwards.
    h.runtime.update(step.stepId, (s) => ({
      performerFacts: [
        {
          nodeId: 'collectContainment',
          stepId: 'stp_01JF0000000000000000000099',
          accountId: 'acct-p',
          obligationKeys: ['containment'],
        },
      ],
      stepRevision: s.stepRevision,
    }));
    expect(rejected(await h.decide('acct-p', decisionPayload(step))).code).toBe('SOD_VIOLATION');
    expect(await records()).toEqual([]);
  });

  it('refuses whoever submitted the covered evidence', async () => {
    h.iam.member(MAPPING, 'acct-p');
    const step = await h.openStep();
    for (const o of step.obligations.filter((x) => x.key === 'independentQuality')) {
      h.evidence.submitters.push({ obligationId: o.obligationId, accountId: 'acct-p' });
    }
    expect(rejected(await h.decide('acct-p', decisionPayload(step))).code).toBe('SOD_VIOLATION');
    succeeded(await h.decide(Q, decisionPayload(step)));
  });
});

describe('one decision per actor and node (S11-AC-023, S11-DR-032)', () => {
  it('replays the same key, refuses a new key and refuses a decided node', async () => {
    const step = await h.openStep();
    const first = await h.decide(Q, decisionPayload(step), { key: 'same-key-1' });
    const replay = await h.decide(Q, decisionPayload(step), { key: 'same-key-1' });
    expect(succeeded(replay)).toEqual(succeeded(first));
    expect(replay.ok && replay.replayed).toBe(true);
    expect(rejected(await h.decide(Q, decisionPayload(step)))).toMatchObject({
      code: 'STEP_NOT_ACTIONABLE',
      reason: 'ALREADY_DECIDED',
      fields: ['payload.stepId:CUSTOM:ALREADY_DECIDED'],
    });
    expect(rejected(await h.decide('acct-q2', decisionPayload(step)))).toMatchObject({
      code: 'STEP_NOT_ACTIONABLE',
    });
    expect(await records(step.stepId)).toHaveLength(1);
    expect(h.runtime.applied).toHaveLength(1);
  });

  it('maps a second record at the same revision to ALREADY_DECIDED in the repository', async () => {
    const step = await h.openStep();
    succeeded(await h.decide(Q, decisionPayload(step)));
    const [row] = await records(step.stepId);
    const { DuplicateApprovalDecision } =
      await import('../../src/modules/work/repo/approval-records.repo.js');
    await expect(
      tdb.db.withTenantTx(h.ctxOf(Q), {}, (tx) =>
        h.repos.approvals.insert(tx, TENANT_ID, {
          id: h.ids.next('apr'),
          runId: step.runId,
          stepId: step.stepId,
          nodeId: step.nodeId,
          attempt: 1,
          recordKind: 'DECISION',
          decisionSeq: 0,
          slotKey: 'main',
          stageIndex: 0,
          outcome: 'REJECT',
          evidenceRefs: [],
          actorAccountId: Q,
          authz: {},
          sod: {},
          approvalPolicyHash: String(row?.['approval_policy_hash']),
          decisionId: 'dec_01JF0000000000000000000001',
          decisionRevision: 1,
          obligationRevision: 3,
          executionRevision: 5,
          stepRevision: 2,
          checkpointId: 'chk_01JF0000000000000000000001',
          clearanceId: 'clr-x',
          obligationKeys: [],
          holdsCheckedAt: '2026-12-16T09:00:00.000Z',
          aggregateAfter: row?.['aggregate_after'] as never,
          decidedAt: '2026-12-16T09:00:01.000Z',
          correlationId: String(row?.['correlation_id']),
          dataOrigin: 'SYNTHETIC',
        }),
      ),
    ).rejects.toBeInstanceOf(DuplicateApprovalDecision);
  });

  it('resolves exactly once when approvers race (property, S11-AC-028)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            actor: fc.constantFrom(Q, 'acct-q2'),
            outcome: fc.constantFrom('APPROVE' as const, 'REJECT' as const),
            reuseKey: fc.boolean(),
          }),
          { minLength: 2, maxLength: 5 },
        ),
        async (attempts) => {
          const step = await h.openStep();
          const applied = h.runtime.applied.length;
          const [first] = attempts;
          const shared = (a: (typeof attempts)[number]) =>
            a.reuseKey && a.actor === first?.actor && a.outcome === first.outcome;
          const outcomes = await Promise.all(
            attempts.map((a, i) =>
              h.decide(
                a.actor,
                decisionPayload(step, a.outcome, a.outcome === 'REJECT' ? { comment: 'No.' } : {}),
                { key: shared(a) ? `race-${step.stepId}` : `race-${step.stepId}-${String(i)}` },
              ),
            ),
          );
          const stored = await records(step.stepId);
          const wins = outcomes.filter((o) => o.ok && !o.replayed);
          const losses = outcomes.flatMap((o) => (o.ok ? [] : [o.rejection.code]));
          expect(stored).toHaveLength(1);
          expect(wins).toHaveLength(1);
          expect(h.runtime.applied.length - applied).toBe(1);
          expect(h.runtime.applied.at(-1)?.ids).toEqual([stored[0]?.['id']]);
          expect(h.runtime.applied.at(-1)?.outcome).toBe(stored[0]?.['outcome']);
          expect(losses).toEqual(losses.map(() => 'STEP_NOT_ACTIONABLE'));
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('runtime precedence (S11-AC-029, -031, -032)', () => {
  it('refuses a stale client after the checkpoint supersedes the decision, then accepts', async () => {
    const step = await h.openStep();
    h.runtime.newDecisionOnCheckpoint = true;
    expect(rejected(await h.decide(Q, decisionPayload(step))).code).toBe('DECISION_SUPERSEDED');
    expect(await records()).toEqual([]);
    const refreshed = h.runtime.steps.get(step.stepId)!;
    expect(refreshed.run.decisionRevision).toBe(2);
    const result = succeeded(await h.decide(Q, decisionPayload(refreshed)));
    expect(result.revisions['decision']).toBe(2);
  });

  it('refuses under an active hold, leaving the assignment open', async () => {
    const step = await h.openStep();
    h.runtime.holdActive = true;
    expect(rejected(await h.decide(Q, decisionPayload(step))).code).toBe('HOLD_ACTIVE');
    expect(await records()).toEqual([]);
    expect((await assignments(step.stepId)).map((a) => a.status)).toEqual(['POOL_OPEN']);
  });

  it('refuses a stale step revision', async () => {
    const step = await h.openStep();
    h.runtime.update(step.stepId, (s) => ({ stepRevision: s.stepRevision + 1 }));
    expect(rejected(await h.decide(Q, decisionPayload(step))).code).toBe('CONFLICT_STALE_REVISION');
  });
});

describe('evidence refs (S11-AC-033)', () => {
  it('stores valid refs and refuses absent and invisible ones alike', async () => {
    const step = await h.openStep();
    const mine = h.ids.next('evd');
    const otherRun = h.ids.next('evd');
    const hidden = h.ids.next('evd');
    h.evidence.records.set(mine, { runId: step.runId, visibleTo: [Q] });
    h.evidence.records.set(otherRun, { runId: h.ids.next('run'), visibleTo: [Q] });
    h.evidence.records.set(hidden, { runId: step.runId, visibleTo: ['acct-someone'] });
    const refusals = await Promise.all(
      [otherRun, hidden, h.ids.next('evd')].map((id) =>
        h.decide(
          Q,
          decisionPayload(step, 'APPROVE', {
            evidenceRefs: [
              { evidenceRecordId: mine, version: 2 },
              { evidenceRecordId: id, version: 1 },
            ],
          }),
        ),
      ),
    );
    expect(refusals.map((o) => rejected(o))).toEqual(
      Array(3).fill({
        code: 'VALIDATION_FAILED',
        fields: ['payload.evidenceRefs[1]:CUSTOM:EVIDENCE_REF_INVALID'],
        reason: 'EVIDENCE_REF_INVALID',
      }),
    );
    succeeded(
      await h.decide(
        Q,
        decisionPayload(step, 'APPROVE', {
          evidenceRefs: [{ evidenceRecordId: mine, version: 2, assessmentId: 'asm-1' }],
        }),
      ),
    );
    const [row] = await records(step.stepId);
    expect(row?.['evidence_refs']).toEqual([
      { evidenceRecordId: mine, version: 2, assessmentId: 'asm-1' },
    ]);
  });
});

describe('ports not wired', () => {
  it('fails closed without the evidence lookup when the node covers obligations', async () => {
    h = createDecideHarness(tdb, { evidence: false });
    h.roles.members.set(MAPPING, [Q]);
    h.iam.grants.add(Q);
    h.iam.member(MAPPING, Q);
    const step = await h.openStep();
    expect(rejected(await h.decide(Q, decisionPayload(step)))).toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      reason: 'EVIDENCE_LOOKUP_NOT_WIRED',
    });
    expect(await records()).toEqual([]);
  });

  it('fails closed without the runtime', async () => {
    const wired = h;
    const step = await wired.openStep();
    h = createDecideHarness(tdb, { runtime: false });
    expect(rejected(await h.decide(Q, decisionPayload(step)))).toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      reason: 'RUNTIME_NOT_WIRED',
    });
  });
});
