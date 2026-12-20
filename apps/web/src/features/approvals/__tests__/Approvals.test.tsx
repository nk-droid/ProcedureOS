/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import type * as ForgeBridge from '../../../app/bridge/forge.js';
import { registerApprovalsSlot } from '../register.js';
import { RECORD, RUN_ID, STEP_ID, approvalRun, approvalTask, decideResult } from './data.js';

// The record carries the decider's account ID; the screen shows the Jira display name.
vi.mock('../../../app/bridge/forge.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ForgeBridge>()),
  getJiraDisplayName: (accountId: string) =>
    Promise.resolve(accountId === 'acct-dana' ? 'Dana Whitfield' : undefined),
}));

beforeEach(registerApprovalsSlot);
afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.approvals;
});

const path = `/executions/${RUN_ID}?tab=approvals`;
const routes = (extra = {}) =>
  baseRoutes({
    getExecution: okResponse(approvalRun()),
    getTaskDetail: okResponse(approvalTask()),
    getApprovalHistory: okResponse({ items: [RECORD] }),
    getDecisionExplanation: errResponse('NOT_FOUND'),
    ...extra,
  });

const open = async (extra = {}) => {
  const view = await mountShell(path, routes(extra));
  await waitFor(() => {
    expect(buttonNamed(view.container, 'Decide')).toBeDefined();
  });
  await click(buttonNamed(view.container, 'Decide'));
  return view;
};

describe('Approvals and the decision dialog (T17-024, SEQ-08)', () => {
  it('lists the approval request and the decision record', async () => {
    const { container, requests } = await mountShell(path, routes());
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="approval-request"] h4')).not.toBeNull();
    });
    const card = find(main(container), '[data-testid="approval-request"]').textContent;
    expect(card).toContain('Finance approval');
    expect(card).toContain('Decision by Finance approver');
    await waitFor(() => {
      expect(main(container).querySelector('[data-record]')).not.toBeNull();
    });
    await waitFor(() => {
      expect(find(main(container), '[data-record]').textContent).toContain('Dana Whitfield');
    });
    const record = find(main(container), '[data-record]');
    expect(record.textContent).not.toContain('acct-dana');
    expect(record.textContent).toContain('Approve');
    expect(record.textContent).toContain('COUNTED');
    expect(find(main(container), '[data-testid="approval-comment"]').textContent).toBe(
      'Budget confirmed.',
    );
    expect(bodyOf(named(requests, 'getApprovalHistory')[0])?.params).toEqual({ runId: RUN_ID });
  });

  it('opens a dialog with the policy outcomes, confirms, and sends the revisions it was shown', async () => {
    const { container, requests } = await open({ decideApproval: okResponse(decideResult) });
    const dialog = find(main(container), '[role="dialog"]');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(document.activeElement?.textContent).toContain('Decide: Finance approval');
    expect(
      [...dialog.querySelectorAll('input[type="radio"]')].map((r) => r.getAttribute('value')),
    ).toEqual(['APPROVE', 'REJECT', 'REQUEST_CHANGES']);
    // No decision chosen: nothing happens.
    await click(buttonNamed(container, 'Review decision'));
    expect(main(container).querySelector('[data-testid="decision-confirm"]')).toBeNull();
    await click(findField(container, 'input[value="APPROVE"]'));
    await click(buttonNamed(container, 'Review decision'));
    expect(named(requests, 'decideApproval')).toHaveLength(0);
    expect(find(main(container), '[data-testid="decision-confirm"]').textContent).toContain(
      'Approve',
    );
    await click(buttonNamed(container, 'Confirm decision'));
    await waitFor(() => {
      expect(named(requests, 'decideApproval')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'decideApproval')[0])?.payload).toEqual({
      stepId: STEP_ID,
      outcome: 'APPROVE',
      expected: { stepRevision: 6, decisionRevision: 2, obligationRevision: 3 },
    });
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="approval-decided"]')).not.toBeNull();
    });
    expect(main(container).querySelector('[role="dialog"]')).toBeNull();
    expect(find(main(container), '[data-testid="approval-decided"]').textContent).toContain(
      'approval is resolved',
    );
  });

  it('says that anything but an approval ends the run, before it is confirmed', async () => {
    const { container } = await open({ decideApproval: okResponse(decideResult) });
    const warning = () => main(container).querySelector('[data-testid="outcome-ends-run"]');
    await click(findField(container, 'input[value="APPROVE"]'));
    expect(warning()).toBeNull();
    await click(findField(container, 'input[value="REQUEST_CHANGES"]'));
    expect(warning()?.textContent).toContain('requesting changes ends the run as not qualified');
    await click(findField(container, 'input[value="REJECT"]'));
    expect(warning()?.textContent).toContain('rejecting ends the run as not qualified');
  });

  it('requires a comment for reject and request changes, and sends it', async () => {
    const { container, requests } = await open({ decideApproval: okResponse(decideResult) });
    await click(findField(container, 'input[value="REJECT"]'));
    expect(find(main(container), '[role="dialog"]').textContent).toContain(
      'Comment (required for this decision)',
    );
    await click(buttonNamed(container, 'Review decision'));
    expect(main(container).querySelector('[data-testid="decision-confirm"]')).toBeNull();
    await setFieldValue(findField(container, 'textarea[name="comment"]'), 'Budget not approved');
    await click(buttonNamed(container, 'Review decision'));
    await click(buttonNamed(container, 'Confirm decision'));
    await waitFor(() => {
      expect(named(requests, 'decideApproval')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'decideApproval')[0])?.payload).toMatchObject({
      outcome: 'REJECT',
      comment: 'Budget not approved',
    });
  });

  it.each([
    ['SOD_VIOLATION', 'pos.error.sodViolation', 'Someone else must decide'],
    ['FORBIDDEN', 'pos.error.forbidden', 'Your roles do not allow this'],
  ])(
    'shows the %s refusal with the server reason and keeps the comment',
    async (code, key, text) => {
      const { container } = await open({
        decideApproval: errResponse(code, {
          messageKey: key,
          fieldErrors: [{ path: 'payload.stepId', code: 'CUSTOM:NOT_AN_APPROVER', message: 'x' }],
        }),
      });
      await click(findField(container, 'input[value="APPROVE"]'));
      await setFieldValue(findField(container, 'textarea[name="comment"]'), 'Looks fine');
      await click(buttonNamed(container, 'Review decision'));
      await click(buttonNamed(container, 'Confirm decision'));
      await waitFor(() => {
        expect(main(container).querySelector('[data-testid="approval-refusal"]')).not.toBeNull();
      });
      const refusal = find(main(container), '[data-testid="approval-refusal"]');
      expect(refusal.getAttribute('data-error-code')).toBe(code);
      expect(refusal.querySelector('h6')?.textContent).toBe(text);
      // The server's reason is the panel's body; the correlation ID is under Technical details.
      expect(find(refusal, '[data-testid="refusal-reason"]').textContent).toBe(
        'You are not an approver for this step.',
      );
      expect(find(refusal, 'details').textContent).toContain('cor_01JSERVER');
      expect(findField(container, 'textarea[name="comment"]').value).toBe('Looks fine');
      expect(main(container).querySelector('[role="dialog"]')).not.toBeNull();
    },
  );

  it('shows ALREADY_DECIDED as the step refusal with its reason', async () => {
    const { container } = await open({
      decideApproval: errResponse('STEP_NOT_ACTIONABLE', {
        messageKey: 'pos.error.stepNotActionable',
        fieldErrors: [{ path: 'payload.stepId', code: 'CUSTOM:ALREADY_DECIDED', message: 'x' }],
      }),
    });
    await click(findField(container, 'input[value="APPROVE"]'));
    await click(buttonNamed(container, 'Review decision'));
    await click(buttonNamed(container, 'Confirm decision'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="refusal-reason"]')).not.toBeNull();
    });
    expect(find(main(container), '[data-testid="refusal-reason"]').textContent).toContain(
      'already decided this approval',
    );
    expect(
      find(main(container), '[data-testid="approval-refusal"]').getAttribute('data-error-code'),
    ).toBe('STEP_NOT_ACTIONABLE');
  });

  it('offers a refresh when the decision was superseded and closes on Escape', async () => {
    const { container } = await open({
      decideApproval: errResponse('DECISION_SUPERSEDED', {
        messageKey: 'pos.error.decisionSuperseded',
      }),
    });
    await click(findField(container, 'input[value="APPROVE"]'));
    await click(buttonNamed(container, 'Review decision'));
    await click(buttonNamed(container, 'Confirm decision'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="approval-refusal"]')).not.toBeNull();
    });
    expect(main(container).textContent).toContain('input is kept');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitFor(() => {
      expect(main(container).querySelector('[role="dialog"]')).toBeNull();
    });
    expect(buttonNamed(container, 'Decide')).toBeDefined();
  });

  it('notes when the server does not list the caller as an approver, and still lets them try', async () => {
    const { container } = await mountShell(
      path,
      routes({
        getTaskDetail: okResponse(
          approvalTask({
            actions: {
              complete: { allowed: false },
              decide: { allowed: false, reasonCode: 'SOD_VIOLATION' },
            },
          }),
        ),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="approval-advisory"]')).not.toBeNull();
    });
    // The code is folded into "Technical details", not the advisory sentence.
    expect(find(main(container), '[data-testid="approval-advisory"]').textContent).not.toContain(
      'SOD_VIOLATION',
    );
    expect(find(main(container), '[data-testid="technical-details"]').textContent).toContain(
      'SOD_VIOLATION',
    );
    expect(buttonNamed(container, 'Decide')).toBeDefined();
  });

  it('shows the empty states', async () => {
    const { container } = await mountShell(
      path,
      routes({
        getExecution: okResponse(approvalRun({ activeSteps: [] })),
        getApprovalHistory: okResponse({ items: [] }),
      }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('No decision recorded');
    });
    expect(main(container).textContent).toContain('No approval is waiting');
  });
});
