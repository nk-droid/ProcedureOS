/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  baseRoutes,
  bodyOf,
  main,
  mountShell,
  named,
  unmountShell,
} from '../../__tests__/harness.js';
import { EXECUTION_SLOTS } from '../../executions/slots.js';
import { registerParticipantSlot } from '../register.js';
import { RUN_ID, STEP_ID, completeResult, runView, taskDetail } from './data.js';

beforeEach(registerParticipantSlot);
afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.participantTask;
});

const path = `/executions/${RUN_ID}`;
const routes = (extra = {}) =>
  baseRoutes({
    getExecution: okResponse(runView()),
    getTaskDetail: okResponse(taskDetail()),
    getDecisionExplanation: errResponse('NOT_FOUND'),
    ...extra,
  });

const ready = async (container: HTMLElement) =>
  waitFor(() => {
    expect(main(container).querySelector('[data-testid="participant-task"] form')).not.toBeNull();
  });

describe('Participant task view (T17-022)', () => {
  it('shows the task, its form fields and keeps technical identifiers behind a disclosure', async () => {
    const { container, requests } = await mountShell(path, routes());
    await ready(container);
    const card = find(main(container), '[data-testid="participant-task"]');
    // In its row the card does not repeat the step title; the row carries it.
    expect(card.textContent).not.toContain('Record the containment actions');
    expect(card.textContent).toContain('Confirm affected lots are quarantined.');
    expect(card.querySelector('textarea[name="containmentSummary"]')).not.toBeNull();
    expect(
      card.querySelector('select[name="disposition"]')?.querySelectorAll('option'),
    ).toHaveLength(3);
    expect(card.querySelector('input[name="attested"][type="checkbox"]')).not.toBeNull();
    expect(card.querySelector('[data-field="containmentSummary"]')?.textContent).toContain(
      'What was isolated, and where.',
    );
    expect(bodyOf(named(requests, 'getTaskDetail')[0])?.params).toEqual({ stepId: STEP_ID });
    // No identifiers and no repeated "Technical details" inside the row.
    expect(card.querySelector('[data-testid="task-technical"]')).toBeNull();
    expect(card.textContent).not.toContain('containmentReview');
    expect(card.textContent).not.toContain(STEP_ID);
  });

  it('submits the typed inputs with the step and decision revisions and shows the closed state', async () => {
    const { container, requests } = await mountShell(
      path,
      routes({
        completeStep: okResponse(completeResult),
        getTaskDetail: (call: number) =>
          okResponse(call === 1 ? taskDetail() : taskDetail({ state: 'COMPLETED' })),
      }),
    );
    await ready(container);
    await setFieldValue(
      findField(container, 'textarea[name="containmentSummary"]'),
      ' Lots 14 held ',
    );
    await setFieldValue(findField(container, 'input[name="lotsQuarantined"]'), '3');
    await setFieldValue(findField(container, 'select[name="disposition"]'), 'SCRAP');
    await click(findField(container, 'input[name="attested"]'));
    await click(buttonNamed(container, 'Submit and complete step'));
    await waitFor(() => {
      expect(named(requests, 'completeStep')).toHaveLength(1);
    });
    const body = bodyOf(named(requests, 'completeStep')[0]);
    expect(body?.payload).toEqual({
      runId: RUN_ID,
      stepId: STEP_ID,
      inputs: {
        containmentSummary: ' Lots 14 held ',
        lotsQuarantined: 3,
        disposition: 'SCRAP',
        attested: true,
      },
      expectedRevisions: { decisionRevision: 1, obligationRevision: 1 },
    });
    expect(body?.expected).toEqual([{ aggregate: 'step_execution', id: STEP_ID, revision: 4 }]);
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="task-closed"]')).not.toBeNull();
    });
    expect(find(main(container), '[data-testid="task-closed"]').textContent).toContain(
      'cannot be changed',
    );
    expect(main(container).querySelector('form')).toBeNull();
  });

  it('maps server validation errors to their fields and keeps what was typed', async () => {
    const { container } = await mountShell(
      path,
      routes({
        completeStep: errResponse('VALIDATION_FAILED', {
          fieldErrors: [
            { path: 'lotsQuarantined', code: 'CUSTOM:TYPE_MISMATCH', message: 'x' },
            { path: 'containmentSummary', code: 'REQUIRED', message: 'x' },
            { path: '', code: 'CUSTOM:ASSERT_FAILED', message: 'x' },
          ],
        }),
      }),
    );
    await ready(container);
    await setFieldValue(findField(container, 'input[name="lotsQuarantined"]'), 'three');
    await click(buttonNamed(container, 'Submit and complete step'));
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-field="lotsQuarantined"] [role="alert"]'),
      ).not.toBeNull();
    });
    const lots = find(main(container), '[data-field="lotsQuarantined"]');
    expect(lots.textContent).toContain('wrong type');
    expect(lots.querySelector('input')?.getAttribute('aria-invalid')).toBe('true');
    expect(lots.querySelector('input')?.getAttribute('aria-describedby')).toBeTruthy();
    expect(find(main(container), '[data-field="containmentSummary"]').textContent).toContain(
      'This field is required.',
    );
    expect(main(container).textContent).toContain('cross-field rule');
    expect(findField(container, 'input[name="lotsQuarantined"]').value).toBe('three');
  });

  it('does not call a step the viewer’s turn when it is assigned to someone else', async () => {
    const { container } = await mountShell(
      path,
      routes({
        getTaskDetail: okResponse(
          taskDetail({
            actions: {
              complete: { allowed: false, reasonCode: 'NOT_ASSIGNEE' },
              decide: { allowed: false },
            },
          }),
        ),
      }),
    );
    await waitFor(() => {
      expect(find(main(container), '[data-testid="steps"]').textContent).toContain(
        'Waiting for the person it is assigned to',
      );
    });
    expect(main(container).querySelector('[data-testid="participant-task"]')).toBeNull();
    expect(main(container).textContent).not.toContain('NOT_ASSIGNEE');
    expect(main(container).textContent).not.toContain('Your turn');
  });

  it('shows the server refusal and no way to submit when the caller may not complete the step', async () => {
    const { container, requests } = await mountShell(
      path,
      routes({
        getTaskDetail: okResponse(
          taskDetail({
            actions: {
              complete: { allowed: false, reasonCode: 'SOD_CONFLICT' },
              decide: { allowed: false },
            },
          }),
        ),
      }),
    );
    await ready(container);
    expect(find(main(container), '[data-testid="task-not-actionable"]').textContent).toContain(
      'SOD_CONFLICT',
    );
    expect(findField(container, 'textarea[name="containmentSummary"]').disabled).toBe(true);
    await click(buttonNamed(container, 'Submit and complete step'));
    expect(named(requests, 'completeStep')).toHaveLength(0);
  });

  it('asks to start a ready step before showing its form', async () => {
    const { container, requests } = await mountShell(
      path,
      routes({
        getTaskDetail: okResponse(taskDetail({ state: 'READY' })),
        startStep: okResponse({ stepId: STEP_ID, state: 'IN_PROGRESS' }),
      }),
    );
    await ready(container);
    expect(main(container).querySelector('textarea[name="containmentSummary"]')).toBeNull();
    await click(buttonNamed(container, 'Start this step'));
    await waitFor(() => {
      expect(named(requests, 'startStep')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'startStep')[0])?.expected).toEqual([
      { aggregate: 'step_execution', id: STEP_ID, revision: 4 },
    ]);
  });

  it('offers an evidence step to start and complete, with no form fields of its own', async () => {
    const evidenceStep = {
      stepId: STEP_ID,
      nodeId: 'collectContainment',
      nodeType: 'evidence_collection',
      state: 'READY',
      dueAt: '2026-12-17T10:00:00.000Z',
      blockReasons: [],
    };
    const { container, requests } = await mountShell(
      path,
      routes({
        getExecution: okResponse(runView({ activeSteps: [evidenceStep] })),
        getTaskDetail: okResponse(
          taskDetail({
            nodeId: 'collectContainment',
            nodeType: 'evidence_collection',
            state: 'READY',
            form: undefined,
          }),
        ),
        startStep: okResponse({ stepId: STEP_ID, state: 'IN_PROGRESS' }),
      }),
    );
    await ready(container);
    await click(buttonNamed(container, 'Start this step'));
    await waitFor(() => {
      expect(named(requests, 'startStep')).toHaveLength(1);
    });
  });

  it('renders nothing for a run with no active human step', async () => {
    const { container } = await mountShell(
      path,
      routes({ getExecution: okResponse(runView({ activeSteps: [] })) }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="steps"]')).not.toBeNull();
    });
    expect(main(container).querySelector('[data-testid="participant-tasks"]')).toBeNull();
  });
});
