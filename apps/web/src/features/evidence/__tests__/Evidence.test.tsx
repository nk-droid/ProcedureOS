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
  uid,
  unmountShell,
} from '../../__tests__/harness.js';
import { EXECUTION_SLOTS } from '../../executions/slots.js';
import { taskDetail } from '../../participant/__tests__/data.js';
import { registerEvidenceSlot } from '../register.js';
import {
  EVIDENCE_ID,
  OBLIGATION_ID,
  RUN_ID,
  assessmentResult,
  missing,
  pendingReview,
  runView,
  satisfied,
  submissionResult,
} from './data.js';

beforeEach(registerEvidenceSlot);
afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.evidenceSubmission;
});

const path = `/executions/${RUN_ID}?tab=evidence`;
const routes = (evidence: unknown, extra = {}) =>
  baseRoutes({
    getExecution: okResponse(runView()),
    getRequiredEvidence: okResponse(evidence),
    getDecisionExplanation: errResponse('NOT_FOUND'),
    ...extra,
  });
const text = (container: HTMLElement, selector: string) =>
  find(main(container), selector).textContent;
const stateOf = (container: HTMLElement) =>
  find(main(container), '[data-testid="evidence-state"]').getAttribute('data-state');
const loaded = (container: HTMLElement, selector: string) =>
  waitFor(() => {
    expect(main(container).querySelector(selector)).not.toBeNull();
  });

describe('Required evidence submission (T12-032, SEQ-08)', () => {
  it('shows EVIDENCE_MISSING with a submit form, then submits structured values with the revisions', async () => {
    const { container, requests } = await mountShell(
      path,
      routes(missing(), { submitEvidence: okResponse(submissionResult) }),
    );
    await loaded(container, '[data-testid="evidence-submit-form"]');
    expect(stateOf(container)).toBe('EVIDENCE_MISSING');
    expect(find(main(container), '[data-testid="evidence-state"]').textContent).toContain(
      'Evidence missing',
    );
    await setFieldValue(findField(container, 'input[name="field-key-0"]'), 'lotsContained');
    await setFieldValue(findField(container, 'input[name="field-value-0"]'), '4');
    await click(buttonNamed(container, 'Add a value'));
    await setFieldValue(findField(container, 'input[name="field-key-1"]'), 'inspector');
    await setFieldValue(findField(container, 'input[name="field-value-1"]'), 'J. Rivera');
    await click(buttonNamed(container, 'Submit evidence'));
    await waitFor(() => {
      expect(named(requests, 'submitEvidence')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'submitEvidence')[0])?.payload).toEqual({
      runId: RUN_ID,
      obligationId: OBLIGATION_ID,
      stepId: uid('stp', '01JSTP1'),
      expectedRevisions: { decisionRevision: 1, obligationRevision: 1 },
      contractRef: 'evidence:containment-record@1.0.0',
      content: { type: 'STRUCTURED_VALUE', fields: { lotsContained: 4, inspector: 'J. Rivera' } },
    });
    await loaded(container, '[data-testid="evidence-submitted"]');
    const done = find(main(container), '[data-testid="evidence-submitted"]');
    // Checks, method and acceptance are separate fields; nothing is called verified.
    expect(done.querySelector('[data-check="integrity"]')?.textContent).toContain('Not evaluated');
    expect(done.querySelector('[data-testid="evidence-method"]')?.textContent).toBe(
      'Submitted, not verified',
    );
    expect(done.querySelector('[data-testid="evidence-acceptance"]')?.textContent).toBe(
      'Pending review',
    );
    expect(done.textContent.replaceAll('not verified', '')).not.toMatch(/verified/i);
  });

  it('submits against the step the obligation names, not a guessed one', async () => {
    const named9 = missing();
    named9.required[0] = {
      ...named9.required[0],
      stepIds: [uid('stp', '01JSTP9')],
    } as never;
    const [other] = runView().activeSteps;
    const steps = [
      other,
      { ...other, stepId: uid('stp', '01JSTP9'), nodeType: 'evidence_collection' },
    ];
    const { container, requests } = await mountShell(
      path,
      routes(named9, {
        getExecution: okResponse(runView({ activeSteps: steps })),
        submitEvidence: okResponse(submissionResult),
      }),
    );
    await loaded(container, '[data-testid="evidence-submit-form"]');
    await setFieldValue(findField(container, 'input[name="field-key-0"]'), 'lotsContained');
    await setFieldValue(findField(container, 'input[name="field-value-0"]'), '4');
    await click(buttonNamed(container, 'Submit evidence'));
    await waitFor(() => {
      expect(named(requests, 'submitEvidence')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'submitEvidence')[0])?.payload).toMatchObject({
      stepId: uid('stp', '01JSTP9'),
    });
  });

  it('offers no submit without a value and sends an attestation statement', async () => {
    const attest = missing();
    attest.required[0] = {
      ...attest.required[0],
      contract: { ...attest.required[0]?.contract, acceptedTypes: ['ATTESTATION', 'FILE_UPLOAD'] },
    } as never;
    const { container, requests } = await mountShell(
      path,
      routes(attest, { submitEvidence: okResponse(submissionResult) }),
    );
    await loaded(container, '[data-testid="evidence-submit-form"]');
    // No uploads under the R1 cut: only attestation is offered.
    expect(main(container).querySelector('select[name="type"]')).toBeNull();
    await click(buttonNamed(container, 'Submit evidence'));
    expect(named(requests, 'submitEvidence')).toHaveLength(0);
    await setFieldValue(
      findField(container, 'textarea[name="statement"]'),
      'Containment verified on site',
    );
    await click(buttonNamed(container, 'Submit evidence'));
    await waitFor(() => {
      expect(named(requests, 'submitEvidence')).toHaveLength(1);
    });
    expect(
      (bodyOf(named(requests, 'submitEvidence')[0])?.payload as { content: unknown }).content,
    ).toEqual({ type: 'ATTESTATION', statement: 'Containment verified on site' });
  });

  it('shows submitted evidence as not accepted yet and lets the reviewer accept it', async () => {
    const { container, requests } = await mountShell(
      path,
      routes(pendingReview(), { recordEvidenceAssessment: okResponse(assessmentResult) }),
    );
    await loaded(container, '[data-testid="evidence-assess-form"]');
    expect(stateOf(container)).toBe('EVIDENCE_NOT_ACCEPTED');
    expect(main(container).querySelector('[data-testid="evidence-submit-form"]')).toBeNull();
    // No statement yet: nothing is sent.
    await click(buttonNamed(container, 'Record assessment'));
    expect(named(requests, 'recordEvidenceAssessment')).toHaveLength(0);
    await setFieldValue(
      findField(container, 'textarea[name="statement"]'),
      'Checked the containment record',
    );
    await click(buttonNamed(container, 'Record assessment'));
    await waitFor(() => {
      expect(named(requests, 'recordEvidenceAssessment')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'recordEvidenceAssessment')[0])?.payload).toEqual({
      evidenceId: EVIDENCE_ID,
      obligationId: OBLIGATION_ID,
      expectedRevisions: { decisionRevision: 1, obligationRevision: 1 },
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
      statement: 'Checked the containment record',
    });
    await waitFor(() => {
      expect(find(main(container), '[data-testid="assess-status"]').textContent).toContain(
        'accepted',
      );
    });
  });

  it('needs a reason to reject and shows the server refusal when separation of duties blocks it', async () => {
    const { container, requests } = await mountShell(
      path,
      routes(pendingReview(), {
        recordEvidenceAssessment: errResponse('SOD_VIOLATION', {
          messageKey: 'pos.error.sodViolation',
        }),
      }),
    );
    await loaded(container, '[data-testid="evidence-assess-form"]');
    await click(findField(container, 'input[type="radio"][value="REJECTED"]'));
    await setFieldValue(findField(container, 'textarea[name="statement"]'), 'Record is incomplete');
    await click(buttonNamed(container, 'Record assessment'));
    expect(named(requests, 'recordEvidenceAssessment')).toHaveLength(0);
    await setFieldValue(findField(container, 'textarea[name="reason"]'), 'Missing lot numbers');
    await click(buttonNamed(container, 'Record assessment'));
    await waitFor(() => {
      expect(main(container).textContent).toContain('Someone else must review this evidence');
    });
    expect(main(container).textContent).toContain('a different reviewer must accept or reject it');
    expect(bodyOf(named(requests, 'recordEvidenceAssessment')[0])?.payload).toMatchObject({
      acceptance: 'REJECTED',
      reason: 'Missing lot numbers',
    });
    expect(findField(container, 'textarea[name="statement"]').value).toBe('Record is incomplete');
  });

  it('shows SATISFIED with no action, and no form for a caller who may not act', async () => {
    const done = await mountShell(path, routes(satisfied()));
    await loaded(done.container, '[data-collapsed="true"]');
    expect(main(done.container).textContent).toContain('Evidence accepted');
    expect(main(done.container).textContent).toContain('No more evidence is needed right now.');
    expect(main(done.container).querySelector('[data-testid="evidence-actions"] form')).toBeNull();
    unmountShell();
    const denied = await mountShell(path, routes(pendingReview(false)));
    await loaded(denied.container, '[data-collapsed="true"]');
    await click(buttonNamed(denied.container, 'Details'));
    await loaded(denied.container, '[data-testid="evidence-not-permitted"]');
    expect(
      main(denied.container).querySelector('form[data-testid="evidence-assess-form"]'),
    ).toBeNull();
    expect(
      find(main(denied.container), '[data-testid="evidence-not-permitted"]').textContent,
    ).toContain('Waiting for Quality manager to check it');
  });

  const STEP = uid('stp', '01JSTP1');
  const open = async (item: Record<string, unknown>, extra = {}) => {
    const evidence = missing();
    evidence.required[0] = { ...evidence.required[0], stepIds: [STEP], ...item } as never;
    const { container } = await mountShell(path, routes(evidence, extra));
    return container;
  };
  const note = (container: HTMLElement) =>
    main(container).querySelector('[data-testid="evidence-place"]')?.textContent;

  it('asks for new evidence when the last was not accepted', async () => {
    const container = await open({ nextAction: { kind: 'REPLACE', permitted: true } });
    await loaded(container, '[data-testid="evidence-submit-form"]');
    expect(
      main(container).querySelector('[data-testid="evidence-replace"]')?.textContent,
    ).toContain('was not accepted');
  });

  it('opens no form on a step that is someone else’s, not open yet, or an approval', async () => {
    const details = async (container: HTMLElement) => {
      await loaded(container, '[data-collapsed="true"]');
      await click(buttonNamed(container, 'Details'));
      expect(main(container).querySelector('[data-testid="evidence-submit-form"]')).toBeNull();
    };
    const theirs = await open(
      {},
      {
        getTaskDetail: okResponse(
          taskDetail({
            stepId: STEP,
            actions: {
              complete: { allowed: false, reasonCode: 'NOT_ASSIGNEE' },
              decide: { allowed: false, reasonCode: 'NOT_AN_APPROVAL' },
            },
          }),
        ),
      },
    );
    await waitFor(() => {
      expect(main(theirs).querySelector('[data-testid="evidence-submit-form"]')).toBeNull();
    });
    await details(theirs);
    await waitFor(() => {
      expect(note(theirs)).toContain('The person this step is assigned to');
    });
    unmountShell();
    const later = await open({ stepIds: [uid('stp', '01JSTPX')] });
    await details(later);
    expect(note(later)).toContain('when the steps before it are done');
    unmountShell();
    const approval = await open({
      contract: { ...missing().required[0]?.contract, acceptedTypes: ['APPROVAL_RECORD'] },
    });
    // Nobody submits an approval's own record, so it is one line and not a requirement to open.
    await loaded(approval, '[data-testid="evidence-approvals"]');
    expect(main(approval).querySelector('[data-testid="evidence-action"]')).toBeNull();
    expect(text(approval, '[data-testid="evidence-approvals"]')).toContain(
      'This approval writes its own record when decided',
    );
    expect(text(approval, '[data-testid="evidence-summary"]')).toContain(
      'No more evidence is needed right now.',
    );
  });

  const content = (review?: Record<string, unknown>) =>
    okResponse({
      versions: [],
      assessments: [],
      content: {
        evidenceId: EVIDENCE_ID,
        fields: {
          supplierId: 'SUP-ACME',
          containmentStatus: 'CONTAINED',
          effectiveAt: '2026-12-15T08:00:00.000Z',
          lots: ['LOT-1', 'LOT-2'],
          documents: [{ documentType: 'TAX_CERTIFICATE', issuer: 'Acme office' }],
        },
        ...(review === undefined ? {} : { review }),
      },
    });

  it('shows the reviewer what was submitted before they accept it', async () => {
    const pending = pendingReview();
    const [item] = pending.required;
    pending.required[0] = {
      ...item,
      contract: {
        ...item?.contract,
        fields: [
          { name: 'containmentStatus', valueType: 'enum', required: true, options: ['CONTAINED'] },
          {
            name: 'supplierId',
            valueType: 'string',
            required: true,
            default: 'SUP-ACME',
            defaultSource: 'SCOPE',
          },
        ],
      },
    } as never;
    const { container, requests } = await mountShell(
      path,
      routes(pending, { getEvidence: content() }),
    );
    await loaded(container, '[data-testid="evidence-content"]');
    expect(bodyOf(named(requests, 'getEvidence')[0])?.params).toEqual({ evidenceId: EVIDENCE_ID });
    const rows = find(main(container), '[data-testid="evidence-content"]');
    const pairs = [...rows.querySelectorAll(':scope > dt')].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]);
    expect(pairs).toEqual([
      ['Containment status', 'Contained'],
      ['Effective at', expect.stringContaining('Dec 15, 2026') as unknown],
      ['Lots', 'LOT-1LOT-2'],
      ['Documents', 'Document typeTax certificateIssuerAcme office'],
      // The run fixed the scope; the submitter did not choose it.
      ['Applies to', 'SUP-ACME'],
    ]);
    // The values come before the form that asks for a decision on them.
    const form = find(main(container), '[data-testid="evidence-assess-form"]');
    expect(rows.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('tells the submitter why their evidence was not accepted', async () => {
    const rejected = pendingReview();
    const [item] = rejected.required;
    rejected.required[0] = {
      ...item,
      current: [{ ...(item as { current: object[] }).current[0], acceptance: 'REJECTED' }],
      nextAction: { kind: 'REPLACE', permitted: true },
    } as never;
    const { container } = await mountShell(
      path,
      routes(rejected, {
        getEvidence: content({
          acceptance: 'REJECTED',
          reason: 'The lot numbers are missing.',
          assessedAt: '2026-12-16T09:00:00.000Z',
        }),
      }),
    );
    await loaded(container, '[data-testid="evidence-review"]');
    expect(text(container, '[data-testid="evidence-review"]')).toContain(
      'The lot numbers are missing.',
    );
    expect(main(container).querySelector('[data-testid="evidence-submit-form"]')).not.toBeNull();
  });

  it('keeps the evidence of finished steps on file, without repeating what is open above', async () => {
    const version = (n: string, obligationKey: string) => ({
      evidenceId: uid('evd', n),
      lineageId: uid('evd', n),
      versionNo: 1,
      recordKind: 'SUBMISSION',
      obligationId: OBLIGATION_ID,
      obligationKey,
      type: 'STRUCTURED_VALUE',
      contractRef: 'evidence:containment-record@1.0.0',
      submittedAt: '2026-12-16T09:00:00.000Z',
      checks: { schema: 'PASS', applicability: 'PASS', freshness: 'PASS', integrity: 'PASS' },
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
    });
    const { container } = await mountShell(
      path,
      routes(pendingReview(), {
        listEvidence: okResponse({
          items: [
            version('01JEVD1', 'containmentEvidence'),
            version('01JEVD2', 'supplierIdentity'),
          ],
        }),
        getEvidence: content(),
      }),
    );
    await loaded(container, '[data-testid="evidence-on-file"]');
    const onFile = main(container).querySelectorAll('[data-testid="evidence-on-file"]');
    expect([...onFile].map((row) => row.getAttribute('data-obligation'))).toEqual([
      'supplierIdentity',
    ]);
  });
});
