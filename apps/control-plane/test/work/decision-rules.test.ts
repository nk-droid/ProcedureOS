import { describe, expect, it } from 'vitest';
import { compatOf } from '../../src/modules/work/domain/approval-aggregate.js';
import {
  controlledApprovalCheckpoint,
  notActionable,
  outcomeErrors,
} from '../../src/modules/work/domain/decision-rules.js';
import type { HumanIrContext } from '../../src/modules/work/domain/ir-types.js';
import { approvalStep, decision, singlePolicy } from './approval-fixtures.js';

const policy = singlePolicy();
const step = approvalStep();
const compat = compatOf(policy, step.obligations);
const check = (overrides: Partial<Parameters<typeof notActionable>[0]> = {}) =>
  notActionable({
    step,
    policy,
    records: [],
    compat,
    actor: 'acct-q',
    decisionRevision: 1,
    ...overrides,
  });

describe('outcomeErrors (S11-AC-016, S11-AC-018)', () => {
  it('accepts an offered outcome and asks for a comment where the policy needs one', () => {
    expect(outcomeErrors(policy, { outcome: 'APPROVE' })).toEqual([]);
    expect(outcomeErrors(policy, { outcome: 'REJECT' })).toEqual([
      { field: 'comment', code: 'COMMENT_REQUIRED' },
    ]);
    expect(outcomeErrors(policy, { outcome: 'REJECT', comment: 'No.' })).toEqual([]);
  });

  it('refuses an outcome the node does not offer', () => {
    const narrow = singlePolicy({ outcomes: ['APPROVE', 'REJECT'] });
    expect(outcomeErrors(narrow, { outcome: 'REQUEST_CHANGES', comment: 'x' })).toEqual([
      { field: 'outcome', code: 'OUTCOME_NOT_PERMITTED' },
    ]);
  });
});

describe('notActionable (S11-DR-028, S11-DR-032)', () => {
  it('leaves an open, undecided step actionable', () => {
    expect(check()).toBeNull();
  });

  it('reports the actor’s own decision before the closed step it caused (S11-AC-023)', () => {
    const records = [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-q' })];
    expect(check({ records, step: approvalStep({ state: 'COMPLETED' }) })).toBe('ALREADY_DECIDED');
    expect(check({ records, actor: 'acct-q2', step: approvalStep({ state: 'COMPLETED' }) })).toBe(
      'STEP_CLOSED',
    );
    expect(check({ records, actor: 'acct-q2' })).toBe('NODE_RESOLVED');
  });

  it('refuses a step that is not waiting', () => {
    expect(check({ step: approvalStep({ state: 'LOCKED' }) })).toBe('STEP_CLOSED');
    expect(check({ step: approvalStep({ state: 'CANCELLED' }) })).toBe('STEP_CLOSED');
  });

  it('lets an actor re-decide once a new decision revision supersedes the old record (S11-AC-030)', () => {
    const records = [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-q', decisionRevision: 1 })];
    const newer = { sinceRevision: 2 };
    expect(check({ records, compat: newer, decisionRevision: 2 })).toBeNull();
    expect(check({ records, compat: newer, decisionRevision: 1 })).toBe('ALREADY_DECIDED');
  });

  it('ignores records of other step attempts', () => {
    const records = [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-q', stepId: 'stp_other' })];
    expect(check({ records })).toBeNull();
  });
});

describe('controlledApprovalCheckpoint (S11-DR-045)', () => {
  const ctx = (extra: Partial<HumanIrContext>): HumanIrContext => ({
    roles: [],
    forms: [],
    policies: { requesterSelfApproval: 'FORBIDDEN', evidencePerformerSoleApproval: 'FORBIDDEN' },
    obligations: [],
    ...extra,
  });

  it('follows the node token or an IR checkpoint that names the node or no node', () => {
    expect(controlledApprovalCheckpoint(ctx({}), 'qualityReview')).toBe(false);
    expect(
      controlledApprovalCheckpoint(
        ctx({ node: { id: 'qualityReview', checkpoint: 'controlled_approval' } as never }),
        'qualityReview',
      ),
    ).toBe(true);
    const listed = ctx({
      checkpoints: [{ kind: 'CONTROLLED_APPROVAL', nodes: ['qualityReview'] }],
    });
    expect(controlledApprovalCheckpoint(listed, 'qualityReview')).toBe(true);
    expect(controlledApprovalCheckpoint(listed, 'financeApproval')).toBe(false);
    const all = ctx({ checkpoints: [{ kind: 'CONTROLLED_APPROVAL', nodes: [] }] });
    expect(controlledApprovalCheckpoint(all, 'financeApproval')).toBe(true);
  });
});
