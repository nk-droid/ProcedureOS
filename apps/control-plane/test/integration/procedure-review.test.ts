import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN,
  AUTHOR,
  OWNER,
  REVIEWER,
  REVIEWER2,
  STRANGER,
  errorOf,
  ok,
  startWorld,
  submit,
  submittedVersion,
} from './support/procedure-world.js';
import type { World } from './support/procedure-world.js';

/**
 * T09-014: review decisions and withdrawal (S09-AC-008 counting part, S09-AC-009; S09-DR-023..029;
 * E-06). Single-reviewer policy by default; the override tests a two-approval policy.
 */
let world: World;
beforeAll(async () => {
  world = await startWorld();
}, 120_000);
afterAll(async () => {
  await world.stop();
});
beforeEach(async () => {
  await world.reset();
});

const sql = (text: string, params: readonly unknown[] = []) => world.tdb.postgres.sql(text, params);

const review = (
  who: string,
  versionId: string,
  candidateHash: string,
  outcome: string,
  extra: Record<string, unknown> = {},
) =>
  world.api.command(world.user(who), 'recordProcedureReview', {
    versionId,
    candidateHash,
    outcome,
    ...extra,
  });

describe('recordProcedureReview', () => {
  it('approves an independent candidate and counts it (S09-AC-009)', async () => {
    const v = await submittedVersion(world);
    const result = ok(await review(REVIEWER, v.versionId, v.candidateHash, 'APPROVE'));
    expect(result).toMatchObject({
      counted: true,
      independence: 'INDEPENDENT',
      versionState: 'APPROVED',
      policyProgress: { counted: 1, required: 1, missingRoleKeys: [] },
    });
    const [row] = await sql(`SELECT state, approved_at FROM procedure_versions WHERE id = $1`, [
      v.versionId,
    ]);
    expect(row?.['state']).toBe('APPROVED');
    expect(row?.['approved_at']).not.toBeNull();
    const [approval] = await sql(
      `SELECT outcome, counted, independence, candidate_hash FROM procedure_approvals WHERE version_id = $1`,
      [v.versionId],
    );
    expect(approval).toMatchObject({
      outcome: 'APPROVE',
      counted: true,
      independence: 'INDEPENDENT',
      candidate_hash: v.candidateHash,
    });
    const [reviewRow] = await sql(`SELECT status FROM procedure_reviews WHERE version_id = $1`, [
      v.versionId,
    ]);
    expect(reviewRow?.['status']).toBe('DECIDED');
    const events = await sql(
      `SELECT event_type FROM kernel.outbox_events WHERE event_type = 'ProcedureReviewRecorded'`,
    );
    expect(events).toHaveLength(1);
  });

  it('returns the candidate to DRAFT on a change request and keeps the annotations (S09-AC-009)', async () => {
    const v = await submittedVersion(world);
    const result = ok(
      await review(REVIEWER, v.versionId, v.candidateHash, 'REQUEST_CHANGES', {
        rationale: 'Step two is ambiguous.',
        annotations: [{ anchor: { nodeId: 'one' }, text: 'Which gauge?', severity: 'BLOCKING' }],
      }),
    );
    expect(result).toMatchObject({ counted: false, versionState: 'DRAFT' });
    const [version] = await sql(
      `SELECT state, returned_reason FROM procedure_versions WHERE id = $1`,
      [v.versionId],
    );
    expect(version).toEqual({ state: 'DRAFT', returned_reason: 'CHANGES_REQUESTED' });
    const [draft] = await sql(
      `SELECT status, current_candidate_version_id FROM procedure_drafts WHERE id = $1`,
      [v.draftId],
    );
    expect(draft).toEqual({ status: 'OPEN', current_candidate_version_id: null });
    const [row] = await sql(`SELECT annotations FROM procedure_reviews WHERE version_id = $1`, [
      v.versionId,
    ]);
    expect(row?.['annotations']).toMatchObject([{ text: 'Which gauge?', severity: 'BLOCKING' }]);
    // The returned draft can be edited and resubmitted under a new semver.
    ok(await submit(world, v.draftId, 3, { semver: '1.0.1' }));
  });

  it('requires a rationale for a rejection', async () => {
    const v = await submittedVersion(world);
    const refused = await review(REVIEWER, v.versionId, v.candidateHash, 'REJECT');
    expect(errorOf(refused)?.code).toBeDefined();
    expect(refused.body.ok).toBe(false);
  });

  it('answers a repeated decision again and refuses a different one', async () => {
    const v = await submittedVersion(world);
    const first = ok(await review(REVIEWER, v.versionId, v.candidateHash, 'APPROVE'));
    const again = ok(await review(REVIEWER, v.versionId, v.candidateHash, 'APPROVE'));
    expect(again['approvalId']).toBe(first['approvalId']);
    const other = await review(REVIEWER, v.versionId, v.candidateHash, 'REJECT', {
      rationale: 'Changed my mind',
    });
    expect(errorOf(other)?.code).toBe('PRECONDITION_FAILED');
    expect(errorOf(other)?.fieldErrors?.[0]?.code).toBe('CUSTOM:REVIEW_ALREADY_RECORDED');
    const [count] = await sql(
      `SELECT count(*)::int AS n FROM procedure_approvals WHERE version_id = $1`,
      [v.versionId],
    );
    expect(count?.['n']).toBe(1);
  });

  it('binds the decision to the candidate hash', async () => {
    const v = await submittedVersion(world);
    const wrong = await review(REVIEWER, v.versionId, `sha256:${'a'.repeat(64)}`, 'APPROVE');
    expect(errorOf(wrong)?.code).toBe('CONFLICT_STALE_REVISION');
  });

  it('hides the candidate from a stranger and refuses a reviewer without the permission', async () => {
    const v = await submittedVersion(world);
    expect(errorOf(await review(STRANGER, v.versionId, v.candidateHash, 'APPROVE'))?.code).toBe(
      'NOT_FOUND',
    );
    const owner = await review(OWNER, v.versionId, v.candidateHash, 'APPROVE');
    expect(['FORBIDDEN', 'NOT_FOUND']).toContain(errorOf(owner)?.code);
  });

  it('does not let a contributor review their own candidate (S09-AC-008, author self-review)', async () => {
    const v = await submittedVersion(world);
    ok(
      await world.api.command(
        { site: world.site(), accountId: ADMIN, userToken: true },
        'assignRole',
        {
          roleKey: 'PROCEDURE_REVIEWER',
          principal: { type: 'USER', id: AUTHOR },
        },
      ),
    );
    world.api.expirePolicyCache();
    const own = await review(AUTHOR, v.versionId, v.candidateHash, 'APPROVE');
    expect(['SOD_VIOLATION', 'FORBIDDEN']).toContain(errorOf(own)?.code);
    const [state] = await sql(`SELECT state FROM procedure_versions WHERE id = $1`, [v.versionId]);
    expect(state?.['state']).toBe('IN_REVIEW');
  });

  it('needs two approvals when the procedure policy asks for them', async () => {
    const created = ok(
      await world.api.command(world.user(OWNER), 'createProcedure', {
        key: 'two.approvals',
        name: 'Two approvals',
        policyOverrides: { review: { minApprovals: 2 } },
      }),
    );
    const draft = ok(
      await world.api.command(world.user(AUTHOR), 'createProcedureDraft', {
        procedureId: created['procedureId'],
        origin: 'MANUAL',
      }),
    );
    const submitted = ok(await submit(world, draft['draftId'] as string));
    const id = submitted['versionId'] as string;
    const hash = submitted['candidateHash'] as string;
    const first = ok(await review(REVIEWER, id, hash, 'APPROVE'));
    expect(first).toMatchObject({
      versionState: 'IN_REVIEW',
      policyProgress: { counted: 1, required: 2 },
    });
    const second = ok(await review(REVIEWER2, id, hash, 'APPROVE'));
    expect(second).toMatchObject({
      versionState: 'APPROVED',
      policyProgress: { counted: 2, required: 2 },
    });
  });
});

describe('withdrawProcedureSubmission', () => {
  it('returns the candidate to DRAFT, withdraws its reviews and reopens the draft', async () => {
    const v = await submittedVersion(world, 'withdraw.me', {
      requestedReviewerAccountIds: [REVIEWER],
    });
    const result = ok(
      await world.api.command(world.user(OWNER), 'withdrawProcedureSubmission', {
        versionId: v.versionId,
      }),
    );
    expect(result['state']).toBe('DRAFT');
    const [version] = await sql(
      `SELECT state, returned_reason FROM procedure_versions WHERE id = $1`,
      [v.versionId],
    );
    expect(version).toEqual({ state: 'DRAFT', returned_reason: 'WITHDRAWN' });
    const [draft] = await sql(`SELECT status FROM procedure_drafts WHERE id = $1`, [v.draftId]);
    expect(draft?.['status']).toBe('OPEN');
    const [reviewRow] = await sql(`SELECT status FROM procedure_reviews WHERE version_id = $1`, [
      v.versionId,
    ]);
    expect(reviewRow?.['status']).toBe('WITHDRAWN');
    const again = await world.api.command(world.user(OWNER), 'withdrawProcedureSubmission', {
      versionId: v.versionId,
    });
    expect(errorOf(again)?.code).toBe('PRECONDITION_FAILED');
    const late = await review(REVIEWER, v.versionId, v.candidateHash, 'APPROVE');
    expect(errorOf(late)?.code).toBe('PRECONDITION_FAILED');
  });
});
