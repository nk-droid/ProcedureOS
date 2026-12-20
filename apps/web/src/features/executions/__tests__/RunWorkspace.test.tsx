/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { waitFor } from '../../../test/render.js';
import { okResponse } from '../../../test/transport.js';
import { NOW, baseRoutes, main, mountShell, uid, unmountShell } from '../../__tests__/harness.js';
import { taskDetail } from '../../participant/__tests__/data.js';
import { registerParticipantSlot } from '../../participant/register.js';
import { buildChecklist, progressNote } from '../checklist.js';
import { EXECUTION_SLOTS } from '../slots.js';
import {
  DECISION_ID,
  RUN_ID,
  STATE_ENTRY,
  explanation,
  fact,
  requiredEvidence,
  runView,
} from './data.js';

/*
 * The redesigned run workspace: the checklist by stage from the run's obligations, progress and
 * who is next, the viewer's step open with its task, and the right rail.
 */

const STEP = (seed: string, nodeId: string, nodeType: string, state: string) => ({
  stepId: uid('stp', seed),
  nodeId,
  nodeType,
  state,
  blockReasons: [],
});
const CONTAINMENT = STEP('01JSTPC', 'collectContainment', 'evidence_collection', 'IN_PROGRESS');
const REVIEW = STEP('01JSTPR', 'qualityReview', 'approval', 'WAITING_APPROVAL');
const DECISION = STEP('01JSTPD', 'recordQualificationDecision', 'service_action', 'LOCKED');

function obligation(seed: string, key: string, overrides: Record<string, unknown> = {}) {
  return {
    obligationId: uid('obl', seed),
    runId: RUN_ID,
    key,
    instanceSeq: 1,
    lifecycle: 'EXECUTION_GATE',
    applicability: 'ACTIVATED_BY_RULE',
    status: 'ACTIVE',
    activationState: 'ACTIVATED_BY_CURRENT_DECISION',
    activatedByDecisionId: DECISION_ID,
    activatedAt: NOW,
    activatedObligationRevision: 1,
    waivable: false,
    reusePolicy: 'NEVER',
    currentDecisionId: DECISION_ID,
    trackedOnQualification: false,
    statusChangedAt: NOW,
    ...overrides,
  };
}

const OBLIGATIONS = [
  obligation('01JOBA', 'supplierIdentity', {
    status: 'SATISFIED',
    nodeId: 'collectSupplierIdentity',
    satisfiedAt: NOW,
  }),
  obligation('01JOBB', 'containment', { nodeId: 'collectContainment' }),
  obligation('01JOBC', 'independentQuality', {
    nodeId: 'qualityReview',
    approvalRoleKey: 'qualityReviewer',
  }),
  obligation('01JOBD', 'restrictedDisposition', {
    activationState: 'NOT_ACTIVATED_BY_CURRENT_DECISION',
  }),
  obligation('01JOBE', 'effectivenessFollowUp', {
    lifecycle: 'QUALIFICATION_CONDITION',
    nodeId: 'recordQualificationDecision',
  }),
];

const run = runView({ activeSteps: [CONTAINMENT, REVIEW, DECISION] });
const path = `/executions/${RUN_ID}`;
const routes = (extra = {}) =>
  baseRoutes({
    getExecution: okResponse(run),
    getExecutionObligations: okResponse({ items: OBLIGATIONS }),
    getDecisionExplanation: okResponse(explanation([fact()])),
    getExecutionTimeline: okResponse({ entries: [STATE_ENTRY] }),
    getTaskDetail: okResponse(
      taskDetail({
        stepId: CONTAINMENT.stepId,
        nodeId: 'collectContainment',
        nodeType: 'evidence_collection',
        form: undefined,
      }),
    ),
    ...extra,
  });

beforeEach(registerParticipantSlot);
afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.participantTask;
});

const rowsOf = (container: HTMLElement) =>
  [...main(container).querySelectorAll('[data-testid="steps"] li.pos-step')].map((row) => [
    row.querySelector('.pos-step__title')?.textContent,
    row.getAttribute('data-state'),
  ]);

describe('Run workspace checklist (Run workspace design)', () => {
  it('groups the applicable obligations into stages in people’s words', async () => {
    const { container } = await mountShell(path, routes());
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="steps"]')?.getAttribute('data-grouped'),
      ).toBe('true');
    });
    expect(
      [...main(container).querySelectorAll('[data-testid="steps"] h3')].map((h) => h.textContent),
    ).toEqual(['Before the decision', 'Decision', 'After the decision']);
    expect(rowsOf(container)).toEqual([
      ['Supplier identity', 'done'],
      ['Containment', 'turn'],
      ['Independent quality review', 'waiting'],
      ['Record qualification decision', 'neutral'],
      ['Effectiveness follow-up', 'neutral'],
    ]);
    const steps = main(container).querySelector('[data-testid="steps"]');
    expect(steps?.textContent).toContain('Waiting for Quality reviewer');
    expect(steps?.textContent).toContain('opens when the 2 open steps above are done');
    // Approvals and the decision are made on another tab; their rows lead there.
    const links = [...(steps?.querySelectorAll('a') ?? [])].map((a) => [
      a.textContent,
      a.getAttribute('href')?.includes('tab=approvals'),
    ]);
    expect(links).toContainEqual(['Open the approval', true]);
    expect(links).toContainEqual(['Go to the decision', true]);
    // Node ids only inside "Technical details".
    const visible = steps?.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('details').forEach((details) => {
      details.remove();
    });
    expect(visible.textContent).not.toContain('collectContainment');
  });

  it('shows the progress and who is next, and opens the viewer’s step with its task', async () => {
    const { container } = await mountShell(path, routes());
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="participant-task"] form')).not.toBeNull();
    });
    const ring = main(container).querySelector('[data-testid="run-progress"] svg');
    expect(ring?.getAttribute('aria-label')).toBe('1 of 4 done');
    expect(main(container).querySelector('[data-testid="run-next"]')?.textContent).toBe(
      'Next: you · Containment, then Independent quality review',
    );
    const open = main(container).querySelector('.pos-step--expanded');
    expect(open?.getAttribute('data-obligation')).toBe('containment');
    expect(open?.querySelector('[data-testid="participant-task"]')).not.toBeNull();
    const evidence = [...(open?.querySelectorAll('a') ?? [])].find(
      (a) => a.textContent === 'Add evidence',
    );
    expect(evidence?.getAttribute('href')).toBe(`${path}?tab=evidence`);
  });

  const evidenceRoutes = (kind: string, permitted: boolean) => ({
    getRequiredEvidence: okResponse({
      ...requiredEvidence(false),
      required: [
        {
          ...requiredEvidence(false).required[0],
          stepIds: [CONTAINMENT.stepId],
          nextAction: { kind, permitted, roleKey: 'supplier-quality' },
        },
      ],
    }),
  });
  const containment = (container: HTMLElement) =>
    main(container).querySelector('li.pos-step[data-obligation="containment"]');

  it('waits for the reviewer once the evidence is in, and asks nothing more of the submitter', async () => {
    const { container } = await mountShell(path, routes(evidenceRoutes('ASSESS', false)));
    await waitFor(() => {
      expect(containment(container)?.textContent).toContain(
        'Waiting for Supplier quality to check the evidence',
      );
    });
    expect(containment(container)?.getAttribute('data-state')).toBe('waiting');
    expect(containment(container)?.textContent).not.toContain('Add evidence');
  });

  it('sends the reviewer to the evidence, without the submitter’s task', async () => {
    const { container } = await mountShell(path, routes(evidenceRoutes('ASSESS', true)));
    await waitFor(() => {
      expect(containment(container)?.textContent).toContain('Check the evidence');
    });
    expect(containment(container)?.getAttribute('data-state')).toBe('turn');
    expect(containment(container)?.querySelector('a')?.getAttribute('href')).toBe(
      `${path}?tab=evidence`,
    );
    expect(containment(container)?.querySelector('[data-testid="participant-task"]')).toBeNull();
  });

  it('says an approval and the decision are the viewer’s turn when the server does', async () => {
    const open = runView({
      activeSteps: [REVIEW, { ...DECISION, state: 'READY' }],
      nextActions: [
        { kind: 'recordQualificationDecision', stepId: DECISION.stepId, allowed: true },
      ],
    });
    const mine = okResponse(
      taskDetail({
        stepId: REVIEW.stepId,
        nodeId: 'qualityReview',
        nodeType: 'approval',
        form: undefined,
        actions: { complete: { allowed: false }, decide: { allowed: true } },
      }),
    );
    const { container } = await mountShell(
      path,
      routes({ getExecution: okResponse(open), getTaskDetail: mine }),
    );
    const row = (selector: string) =>
      main(container).querySelector(`[data-testid="steps"] li.pos-step[${selector}]`);
    await waitFor(() => {
      expect(row('data-obligation="independentQuality"')?.getAttribute('data-state')).toBe('turn');
    });
    const approval = row('data-obligation="independentQuality"');
    expect(approval?.textContent).not.toContain('Waiting for');
    expect(approval?.querySelector('a')?.textContent).toBe('Approve or reject');
    expect(approval?.querySelector('a')?.getAttribute('href')).toBe(`${path}?tab=approvals`);
    expect(approval?.querySelector('[data-testid="participant-task"]')).toBeNull();
    const decision = row('data-step="recordQualificationDecision"');
    expect(decision?.getAttribute('data-state')).toBe('turn');
    expect(decision?.querySelector('a')?.textContent).toBe('Record the decision');
    expect(main(container).querySelector('[data-testid="run-next"]')?.textContent).toContain(
      'Next: you · Independent quality review',
    );
  });

  it('says completing the step is what is left once the evidence is accepted', async () => {
    const { container } = await mountShell(path, routes(evidenceRoutes('NONE', true)));
    await waitFor(() => {
      expect(containment(container)?.querySelector('button[type="submit"]')?.textContent).toBe(
        'Mark step complete',
      );
    });
    expect(containment(container)?.textContent).toContain('The evidence was accepted');
    expect(containment(container)?.textContent).not.toContain('Add evidence');
    expect(containment(container)?.querySelector('button[type="submit"]')?.className).toContain(
      'pos-button--primary',
    );
  });

  it('says an ongoing condition is followed in its linked case once the decision is recorded', async () => {
    const decided = runView({
      state: 'COMPLETED',
      activeSteps: [],
      terminal: { outcome: 'COMPLETED', at: NOW },
    });
    const { container } = await mountShell(path, routes({ getExecution: okResponse(decided) }));
    const row = () =>
      main(container).querySelector('li.pos-step[data-obligation="effectivenessFollowUp"]');
    await waitFor(() => {
      expect(row()?.textContent).toContain('In the linked case');
    });
    expect(row()?.textContent).toContain('No step here closes it');
    expect(row()?.textContent).not.toContain('Later');
  });

  it('explains the route as finding, clause and route, and lists who started the run', async () => {
    const { container } = await mountShell(path, routes());
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="run-people"]')).not.toBeNull();
    });
    const why = [...main(container).querySelectorAll('[data-testid="why-route"] .pos-chain__link')];
    expect(why.map((link) => link.querySelector('.pos-chain__tag')?.textContent)).toEqual([
      'JIRA',
      'SOP',
      'RUN',
    ]);
    expect(why[0]?.textContent).toContain('NCR-204');
    expect(why[1]?.textContent).toContain('Clause SQ-4.5:');
    expect(why[1]?.textContent).toContain('Open quality risk on this scope');
    expect(why[2]?.querySelector('.pos-chain__text')?.textContent).toBe(
      'Enhanced route: adds Containment evidence.',
    );
    const people = main(container).querySelector('[data-testid="run-people"]');
    expect(people?.querySelectorAll('[data-testid="person-chip"]')).toHaveLength(1);
    expect(people?.textContent).toContain('Started the run');
    expect(people?.textContent).not.toContain('acct-engineer');
    expect(main(container).querySelector('[data-testid="access-note"]')).toBeNull();
  });
});

describe('buildChecklist', () => {
  it('falls back to the active steps and the run counts without obligations', () => {
    const list = buildChecklist(
      {
        ...run,
        nextActions: [{ kind: 'completeStep', stepId: CONTAINMENT.stepId, allowed: false }],
        obligations: { ...run.obligations, active: 3, satisfied: 1 },
      } as unknown as Parameters<typeof buildChecklist>[0],
      undefined,
    );
    expect(list.grouped).toBe(false);
    expect(list.rows.map((row) => [row.key, row.status, row.stage])).toEqual([
      ['collectContainment', 'waiting', 'before'],
      ['qualityReview', 'waiting', 'before'],
      ['recordQualificationDecision', 'later', 'decision'],
    ]);
    expect([list.done, list.total]).toEqual([1, 4]);
    expect(list.next?.key).toBe('collectContainment');
  });
});

describe('step order and progress note', () => {
  const doneAt = (seed: string, key: string, at: string) =>
    obligation(seed, key, { status: 'SATISFIED', nodeId: key, satisfiedAt: at });
  const base = { nextActions: [], obligations: runView().obligations };
  const asView = (items: unknown[]) => items as unknown as Parameters<typeof buildChecklist>[1];

  it('lists completed steps by when they were completed, then the rest in server order', () => {
    const list = buildChecklist(
      { ...base, activeSteps: [] },
      asView([
        obligation('01JOB1', 'complianceReview', { nodeId: 'complianceReview' }),
        doneAt('01JOB2', 'supplierIdentity', '2026-12-16T09:00:00.000Z'),
        doneAt('01JOB3', 'containment', '2026-12-16T09:30:00.000Z'),
        doneAt('01JOB4', 'financeApproval', '2026-12-16T09:10:00.000Z'),
      ]),
    );
    expect(list.rows.map((row) => row.key)).toEqual([
      'supplierIdentity',
      'financeApproval',
      'containment',
      'complianceReview',
    ]);
  });

  it('calls a finished run with only later steps left "decision recorded"', () => {
    const list = buildChecklist(
      { ...base, activeSteps: [] },
      asView([
        doneAt('01JOB5', 'supplierIdentity', '2026-12-16T09:00:00.000Z'),
        obligation('01JOB6', 'effectivenessFollowUp', {
          lifecycle: 'QUALIFICATION_CONDITION',
          nodeId: 'recordQualificationDecision',
        }),
      ]),
    );
    expect(progressNote({ state: 'COMPLETED' }, list)).toEqual({ kind: 'followUps', count: 1 });
    expect(progressNote({ state: 'RUNNING' }, list)).toEqual({ kind: 'steps' });
  });
});
