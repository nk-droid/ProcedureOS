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
import { registerQualificationSlot } from '../register.js';
import { RUN_ID, SCOPE_ID, STEP_ID, qualificationRun, recorded, statusView } from './data.js';

// Records carry account IDs; the screen shows Jira display names.
vi.mock('../../../app/bridge/forge.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ForgeBridge>()),
  getJiraDisplayName: (accountId: string) =>
    Promise.resolve(accountId === 'acct-quality-owner' ? 'Quinn Owner' : undefined),
}));

beforeEach(registerQualificationSlot);
afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.qualification;
});

const path = `/executions/${RUN_ID}?tab=approvals`;
const routes = (extra = {}, run = qualificationRun()) =>
  baseRoutes({
    getExecution: okResponse(run),
    getDecisionExplanation: errResponse('NOT_FOUND'),
    ...extra,
  });

const fillAndRecord = async (container: HTMLElement) => {
  await waitFor(() => {
    expect(main(container).querySelector('[data-testid="qualification-form"]')).not.toBeNull();
  });
  await setFieldValue(
    findField(container, 'textarea[name="rationale"]'),
    'Containment verified and reviewed.',
  );
  await click(buttonNamed(container, 'Record qualification decision'));
  await click(buttonNamed(container, 'Confirm and record'));
};

describe('Qualification decision and record (T17-028, SEQ-07, SEQ-08)', () => {
  it('shows the backend rejection with the missing obligations and the correlation ID (beat 5)', async () => {
    const { container, requests } = await mountShell(
      path,
      routes({
        recordQualificationDecision: errResponse('OBLIGATION_UNSATISFIED', {
          messageKey: 'pos.error.obligationUnsatisfied',
          fieldErrors: [
            {
              path: 'obligations.containmentEvidence',
              code: 'CUSTOM:OBLIGATION_UNSATISFIED',
              message: 'x',
            },
            {
              path: 'obligations.independentReview',
              code: 'CUSTOM:OBLIGATION_UNSATISFIED',
              message: 'x',
            },
          ],
        }),
      }),
    );
    await fillAndRecord(container);
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="qualification-rejection"]'),
      ).not.toBeNull();
    });
    const panel = find(main(container), '[data-testid="qualification-rejection"]');
    expect(panel.getAttribute('data-error-code')).toBe('OBLIGATION_UNSATISFIED');
    expect(
      [...panel.querySelectorAll('[data-obligation]')].map((li) =>
        li.getAttribute('data-obligation'),
      ),
    ).toEqual(['containmentEvidence', 'independentReview']);
    expect(panel.textContent).toContain('cor_01JSERVER');
    expect(panel.textContent).toContain('Decision not recorded');
    expect(panel.textContent).toContain('2 steps are still open. Nothing was changed.');
    expect(panel.textContent).toContain('Containment evidence');
    expect(main(container).querySelector('[data-testid="qualification-record"]')).toBeNull();
    // What was typed stays, and the request carried the revisions and scope the user looked at.
    expect(findField(container, 'textarea[name="rationale"]').value).toBe(
      'Containment verified and reviewed.',
    );
    expect(bodyOf(named(requests, 'recordQualificationDecision')[0])?.payload).toEqual({
      runId: RUN_ID,
      stepId: STEP_ID,
      scopeVersionId: SCOPE_ID,
      expectedDecisionRevision: 2,
      expectedObligationRevision: 5,
      requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
      rationale: 'Containment verified and reviewed.',
    });
  });

  it('sends no scope version for a run that pins none: the server derives it', async () => {
    const { container, requests } = await mountShell(
      path,
      routes(
        { recordQualificationDecision: okResponse(recorded) },
        qualificationRun({ scope: undefined }),
      ),
    );
    await fillAndRecord(container);
    await waitFor(() => {
      expect(named(requests, 'recordQualificationDecision')).toHaveLength(1);
    });
    const payload = bodyOf(named(requests, 'recordQualificationDecision')[0])?.payload;
    expect(payload).toMatchObject({ runId: RUN_ID, stepId: STEP_ID });
    expect(payload).not.toHaveProperty('scopeVersionId');
  });

  it("shows the run's resolved scope in the record when no scope version is pinned", async () => {
    const { container } = await mountShell(
      path,
      routes(
        { recordQualificationDecision: okResponse(recorded) },
        qualificationRun({
          scope: undefined,
          scopeDimensions: {
            supplierId: 'SUP-ACME',
            componentId: 'BRK-17',
            componentRevision: 'C',
          },
        }),
      ),
    );
    await fillAndRecord(container);
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="record-scope"]')).not.toBeNull();
    });
    const scope = find(main(container), '[data-testid="record-scope"]').textContent;
    expect(scope).toContain('SUP-ACME');
    expect(scope).toContain('BRK-17');
    expect(scope).not.toContain('Unresolved');
  });

  it('offers the form for the decision step while it is still locked (beat 5)', async () => {
    const locked = qualificationRun({
      activeSteps: [
        {
          stepId: STEP_ID,
          nodeId: 'recordQualificationDecision',
          nodeType: 'service_action',
          state: 'LOCKED',
          blockReasons: [],
        },
      ],
    });
    const { container } = await mountShell(path, routes({}, locked));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="qualification-form"]')).not.toBeNull();
    });
  });

  it('sends the follow-up case for the ongoing condition: a Jira issue ID or a CAPA link ID', async () => {
    const { container, requests } = await mountShell(
      path,
      routes({ recordQualificationDecision: okResponse(recorded) }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="qualification-form"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'input[name="followUpCase"]'), 'CAPA-88');
    await setFieldValue(
      findField(container, 'textarea[name="rationale"]'),
      'Pilot supply only while NCR-204 stays open.',
    );
    expect(main(container).querySelector('[data-testid="follow-up-invalid"]')).not.toBeNull();
    await click(buttonNamed(container, 'Record qualification decision'));
    expect(main(container).querySelector('[data-testid="qualification-confirm"]')).toBeNull();
    await setFieldValue(findField(container, 'input[name="followUpCase"]'), ' 10432 ');
    expect(main(container).querySelector('[data-testid="follow-up-invalid"]')).toBeNull();
    await click(buttonNamed(container, 'Record qualification decision'));
    await click(buttonNamed(container, 'Confirm and record'));
    await waitFor(() => {
      expect(named(requests, 'recordQualificationDecision')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'recordQualificationDecision')[0])?.payload).toMatchObject({
      conditionFollowUps: [{ obligationKey: 'effectivenessFollowUp', jiraIssueId: '10432' }],
    });
  });

  it('needs a rationale and a confirmation before anything is sent', async () => {
    const { container, requests } = await mountShell(path, routes());
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="qualification-form"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'textarea[name="rationale"]'), 'too short');
    await click(buttonNamed(container, 'Record qualification decision'));
    expect(main(container).querySelector('[data-testid="qualification-confirm"]')).toBeNull();
    await setFieldValue(
      findField(container, 'textarea[name="rationale"]'),
      'A long enough reason.',
    );
    await click(buttonNamed(container, 'Record qualification decision'));
    expect(main(container).querySelector('[data-testid="qualification-confirm"]')).not.toBeNull();
    expect(named(requests, 'recordQualificationDecision')).toHaveLength(0);
    await click(buttonNamed(container, 'Back'));
    expect(main(container).querySelector('[data-testid="qualification-confirm"]')).toBeNull();
  });

  it('shows the restricted record: restrictions, conditions with owner and due date, expiry, internal authority, and no green badge', async () => {
    const { container, requests } = await mountShell(
      path,
      routes({ recordQualificationDecision: okResponse(recorded) }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="qualification-form"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'input[name="validUntil"]'), '2026-12-23');
    await setFieldValue(findField(container, 'input[name="receivingInspectionPlanRef"]'), 'RIP-17');
    await setFieldValue(
      findField(container, 'input[name="namedQualityOwnerAccountId"]'),
      'acct-quality-owner',
    );
    await setFieldValue(
      findField(container, 'textarea[name="rationale"]'),
      'Reviews are complete.',
    );
    await click(buttonNamed(container, 'Record qualification decision'));
    await click(buttonNamed(container, 'Confirm and record'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="qualification-record"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'recordQualificationDecision')[0])?.payload).toMatchObject({
      requestedValidUntil: '2026-12-23T23:59:59.000Z',
      restrictionInputs: {
        namedQualityOwnerAccountId: 'acct-quality-owner',
        receivingInspectionPlanRef: 'RIP-17',
      },
    });
    const record = find(main(container), '[data-testid="qualification-record"]');
    const badge = find(record, '[data-pos-domain="disposition"]');
    expect(badge.getAttribute('data-pos-value')).toBe('QUALIFIED_WITH_RESTRICTIONS');
    expect(badge.getAttribute('data-pos-tone')).toBe('warning');
    expect(badge.textContent).toBe('Qualified with restrictions');
    expect(record.querySelector('[data-pos-tone="success"]')).toBeNull();
    expect(record.textContent).toContain('Restricted: this is not a general qualification.');
    expect(find(record, '[data-testid="record-scope"]').textContent).toBe(SCOPE_ID);
    expect(find(record, '[data-testid="record-valid-until"]').textContent).toContain(
      'Dec 23, 2026',
    );
    const restrictions = find(record, '[data-testid="record-restrictions"]');
    expect(restrictions.textContent).toContain('Permitted use only');
    expect(restrictions.textContent).toContain('Receiving inspection required');
    const conditions = find(record, '[data-testid="record-conditions"]');
    expect(conditions.textContent).toContain('Effectiveness follow-up');
    await waitFor(() => {
      expect(conditions.textContent).toContain('Quinn Owner');
    });
    expect(conditions.textContent).not.toContain('acct-quality-owner');
    expect(conditions.textContent).toContain('Dec 20, 2026');
    const authority = find(record, '[data-testid="record-authority"]');
    expect(authority.getAttribute('data-authority')).toBe('INTERNAL_RECORD');
    expect(authority.textContent).toContain('no external system was changed');
    // Technical identifiers sit behind a disclosure.
    expect(find(record, 'details').textContent).toContain(recorded.recordId);
  });

  it('shows another refusal with the server reason and keeps the form', async () => {
    const { container } = await mountShell(
      path,
      routes({
        recordQualificationDecision: errResponse('SOD_VIOLATION', {
          messageKey: 'pos.error.sodViolation',
          fieldErrors: [
            { path: 'reasons.0', code: 'CUSTOM:DECIDER_NOT_INDEPENDENT', message: 'x' },
          ],
        }),
      }),
    );
    await fillAndRecord(container);
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="refusal-reason"]')).not.toBeNull();
    });
    // The rule is the title and the server's reason the body, inside the one panel.
    const panel = find(main(container), '[data-testid="pos-error-state"]');
    expect(panel.querySelector('h5')?.textContent).toBe('Someone else must decide');
    const reason = find(panel, '[data-testid="refusal-reason"]').textContent;
    expect(reason).toContain('You gave one of the independent reviews');
    expect(reason).not.toContain('DECIDER_NOT_INDEPENDENT');
    expect(panel.textContent).not.toContain('Separation-of-duties rules do not allow you');
    // The codes and the correlation ID are folded away.
    const details = find(panel, 'details').textContent;
    expect(details).toContain('SOD_VIOLATION · DECIDER_NOT_INDEPENDENT');
    expect(details).toContain('cor_01JSERVER');
    expect(main(container).querySelector('[data-testid="qualification-form"]')).not.toBeNull();
  });

  it('shows the recorded decision after a reload and the empty state without a decision step', async () => {
    const acked = await mountShell(
      path,
      routes(
        { getQualificationStatus: okResponse(statusView) },
        qualificationRun({
          activeSteps: [],
          finalDecisionAck: {
            qualificationRecordId: recorded.recordId,
            status: 'INTERNAL_RECORDED',
            at: '2026-12-16T10:30:00.000Z',
          },
        }),
      ),
    );
    await waitFor(() => {
      expect(
        main(acked.container).querySelector('[data-testid="qualification-acknowledged"]'),
      ).not.toBeNull();
    });
    await waitFor(() => {
      const record = main(acked.container).querySelector('[data-testid="qualification-record"]');
      expect(record).not.toBeNull();
      expect(record?.textContent).toContain('Acme Metals / Site 1 / Plant 2 / Bracket rev C');
      expect(record?.textContent).toContain('Quinn Owner');
      expect(record?.textContent).not.toContain('acct-quality-owner');
      expect(
        main(acked.container).querySelector('[data-testid="record-conditions"]')?.textContent,
      ).toContain('Due');
      expect(
        main(acked.container).querySelector('[data-testid="record-authority"]')?.textContent,
      ).toContain('Internal ProcedureOS');
    });
    unmountShell();
    const idle = await mountShell(path, routes({}, qualificationRun({ activeSteps: [] })));
    await waitFor(() => {
      expect(main(idle.container).textContent).toContain('No decision is waiting');
    });
  });
});
