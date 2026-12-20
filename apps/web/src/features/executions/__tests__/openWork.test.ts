/** @vitest-environment jsdom */
import type { ExecutionView, RequiredEvidenceItem } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { uid } from '../../__tests__/harness.js';
import { openWork } from '../openWork.js';
import type { RunAnswers } from '../openWork.js';
import { requiredEvidence, runView } from './data.js';

const STEP = uid('stp', '01JSTPC');
const APPROVAL = uid('stp', '01JSTPR');
const DECISION = uid('stp', '01JSTPD');
const step = (stepId: string, nodeId: string, nodeType: string, state: string) => ({
  stepId,
  nodeId,
  nodeType,
  state,
  blockReasons: [],
});
const run = (steps: unknown[], extra: Record<string, unknown> = {}) =>
  runView({ activeSteps: steps, ...extra }) as unknown as ExecutionView;

const no = (reasonCode: string) => ({ allowed: false, reasonCode });
const yes = { allowed: true };
const task = (complete: unknown, decide: unknown = no('NOT_AN_APPROVAL'), approval?: unknown) => ({
  actions: { complete, decide },
  ...(approval === undefined ? {} : { approval }),
});
const evidence = (kind: string, permitted = true): RequiredEvidenceItem[] =>
  [
    {
      ...requiredEvidence(false).required[0],
      stepIds: [STEP],
      nextAction: { kind, permitted, roleKey: 'supplier-quality' },
    },
  ] as unknown as RequiredEvidenceItem[];
const answers = (tasks: Record<string, unknown>, items?: RequiredEvidenceItem[]): RunAnswers => ({
  tasks: new Map(Object.entries(tasks)) as never,
  evidence: items,
});

const collecting = run([step(STEP, 'collectContainment', 'evidence_collection', 'IN_PROGRESS')]);
const first = (view: ExecutionView, given: RunAnswers) => {
  const [work] = openWork(view, given);
  return work === undefined ? undefined : [work.kind, work.mine, work.roleKey];
};

describe('what a run waits for', () => {
  it('follows evidence from submission to completion, for each person', () => {
    const submitter = { [STEP]: task(yes) };
    const other = { [STEP]: task(no('NOT_ASSIGNEE')) };
    expect(first(collecting, answers(submitter, evidence('SUBMIT')))).toEqual([
      'submit',
      true,
      undefined,
    ]);
    expect(first(collecting, answers(other, evidence('SUBMIT')))).toEqual([
      'submit',
      false,
      undefined,
    ]);
    // Submitted: the step stays assigned to the submitter, but the reviewer is next.
    expect(first(collecting, answers(submitter, evidence('ASSESS', false)))).toEqual([
      'check',
      false,
      'supplier-quality',
    ]);
    expect(first(collecting, answers(other, evidence('ASSESS', true)))).toEqual([
      'check',
      true,
      'supplier-quality',
    ]);
    // Not accepted: the submitter is asked again, instead of waiting for nobody.
    expect(first(collecting, answers(submitter, evidence('REPLACE')))).toEqual([
      'resubmit',
      true,
      undefined,
    ]);
    expect(first(collecting, answers(submitter, evidence('NONE')))).toEqual([
      'complete',
      true,
      undefined,
    ]);
    expect(first(collecting, answers(other, evidence('NONE')))).toEqual([
      'complete',
      false,
      undefined,
    ]);
  });

  it('offers an approval only to someone the server lets decide it, and names the role', () => {
    const view = run([step(APPROVAL, 'qualityReview', 'approval', 'WAITING_APPROVAL')]);
    const approval = { roleKey: 'qualityReviewer', resolved: false };
    const work = (decide: unknown, given = approval) =>
      first(view, answers({ [APPROVAL]: task(no('NOT_A_WORK_STEP'), decide, given) }));
    expect(work(yes)).toEqual(['approve', true, 'qualityReviewer']);
    expect(work(no('FORBIDDEN'))).toEqual(['approve', false, 'qualityReviewer']);
    expect(work(yes, { ...approval, resolved: true })).toBeUndefined();
  });

  it('lists the decision only once it is open, for whoever the server allows', () => {
    const decision = (state: string) =>
      step(DECISION, 'recordQualificationDecision', 'service_action', state);
    const ready = (allowed: boolean) =>
      run([decision('READY')], {
        nextActions: [{ kind: 'startStep', stepId: DECISION, allowed }],
      });
    expect(first(ready(true), answers({}))).toEqual(['decide', true, undefined]);
    expect(first(ready(false), answers({}))).toEqual(['decide', false, undefined]);
    expect(openWork(run([decision('LOCKED')]), answers({}))).toEqual([]);
  });

  it('leaves out a step without an answer, and everything once the run has ended', () => {
    expect(openWork(collecting, answers({}))).toEqual([]);
    const ended = { ...collecting, state: 'COMPLETED' } as ExecutionView;
    expect(openWork(ended, answers({ [STEP]: task(yes) }, evidence('SUBMIT')))).toEqual([]);
  });
});
