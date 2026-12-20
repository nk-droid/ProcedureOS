/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  baseRoutes,
  bodyOf,
  main,
  mountShell,
  named,
  page,
  uid,
  unmountShell,
} from '../../__tests__/harness.js';
import { PROCEDURE } from '../../__tests__/procedureData.js';
import { EXECUTION_SLOTS } from '../slots.js';
import {
  DECISION_ID,
  REJECTED_ENTRY,
  RUN_ID,
  STATE_ENTRY,
  explanation,
  fact,
  requiredEvidence,
  runView,
} from './data.js';

afterEach(() => {
  unmountShell();
  delete EXECUTION_SLOTS.approvals;
  delete EXECUTION_SLOTS.evidenceSubmission;
});

const path = `/executions/${RUN_ID}`;
const routes = (extra = {}) =>
  baseRoutes({
    getExecution: okResponse(runView()),
    getDecisionExplanation: okResponse(explanation([fact()])),
    getRequiredEvidence: okResponse(requiredEvidence(false)),
    getExecutionTimeline: okResponse({ entries: [STATE_ENTRY, REJECTED_ENTRY] }),
    ...extra,
  });

const text = (container: HTMLElement, selector: string) =>
  container.querySelector(selector)?.textContent ?? '';

describe('Execution workspace first view (T17-021, SEQ-05)', () => {
  it('shows the run scope from the view in the header, and says so when it has none', async () => {
    const withScope = await mountShell(
      path,
      routes({
        getExecution: okResponse(
          runView({
            scopeDimensions: { supplierSiteId: 'SUP-ACME-SITE-01', componentRevision: 'C' },
          }),
        ),
      }),
    );
    await waitFor(() => {
      expect(
        text(withScope.container, '[data-testid="run-header"] [data-testid="scope-chip"]'),
      ).toContain('SUP-ACME-SITE-01');
    });
    expect(text(withScope.container, '[data-testid="scope-chip"]')).toContain('C');
    unmountShell();
    const without = await mountShell(path, routes());
    await waitFor(() => {
      expect(
        without.container.querySelector('[data-testid="run-header"] [data-testid="scope-chip"]'),
      ).not.toBeNull();
    });
    expect(
      without.container.querySelector('[data-testid="scope-chip"]')?.getAttribute('data-scope'),
    ).toBe('none');
  });

  it('shows version, route, context label and the decision trace with freshness and coverage', async () => {
    const { container, requests } = await mountShell(path, routes());
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="context-label"]')).not.toBeNull();
    });
    // The header names the procedure in people's words; the key sits in technical details.
    const header = text(container, '[data-testid="run-header"]');
    expect(main(container).querySelector('h1')?.textContent).toBe('Scoped supplier qualification');
    expect(header).not.toContain('manufacturing.scoped-supplier-qualification');
    expect(header).toContain('version 1.0.0');
    expect(header).toContain('Running');
    expect(text(container, '[data-testid="run-technical"]')).toContain(
      'manufacturing.scoped-supplier-qualification',
    );
    expect(text(container, '[data-testid="context-label"]')).toBe('LIVE · Jira direct');
    expect(text(container, '[data-testid="header-route"]')).toBe('Enhanced');
    expect(
      main(container).querySelector('[data-testid="header-route"]')?.getAttribute('data-route'),
    ).toBe('ENHANCED');
    // The trace, folded behind "Full decision trace": finding, fact, source, rule with clause and
    // page version.
    expect(
      main(container).querySelector('[data-testid="run-trace-disclosure"]')?.hasAttribute('open'),
    ).toBe(false);
    const trace = text(container, '[data-testid="decision-trace"]');
    expect(trace).toContain('Enhanced');
    expect(trace).toContain('qualityContext.applicableQualityRisk');
    expect(trace).toContain('NCR-204');
    expect(trace).toContain('id:SQ-4.5');
    expect(trace).toContain('page version 3');
    expect(trace).toContain('NCR-219 was not used: REVISION_MISMATCH');
    expect(text(container, '[data-testid="trace-coverage"]')).toContain('complete');
    expect(text(container, '[data-testid="trace-freshness"]')).not.toContain('Stale');
    expect(bodyOf(named(requests, 'getDecisionExplanation')[0])?.params).toEqual({
      decisionId: DECISION_ID,
    });
    // Steps tab by default, the step in people's words; its node id in technical details.
    expect(text(container, '[data-testid="steps"]')).toContain('Containment review');
    expect(text(container, '[data-testid="steps"]')).not.toContain('containmentReview');
    expect(text(container, '[data-testid="run-technical"]')).toContain('containmentReview');
  });

  it('says when the context was checked, without the limit, once the run is past its decision', async () => {
    const { container } = await mountShell(
      path,
      routes({ getExecution: okResponse(runView({ state: 'COMPLETED' })) }),
    );
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="decision-trace"] [data-fact]'),
      ).not.toBeNull();
    });
    const trace = text(container, '[data-testid="trace-freshness"]');
    expect(trace).toContain('Context checked for the decision:');
    expect(trace).not.toContain('limit');
    expect(text(container, '[data-testid="why-route"]')).not.toContain('limit');
    // The rule is named in words; its raw id and version stay in the tooltip.
    const rule = main(container).querySelector('[data-testid="decision-trace"] dd span[title]');
    expect(rule?.textContent).toBe('Open quality risk on this scope');
    expect(rule?.getAttribute('title')).toBe('applicableQualityRisk 1.0.0');
  });

  it('routes an unresolved scope to context review and shows the unknown fact as unknown', async () => {
    const { container } = await mountShell(
      path,
      routes({
        getExecution: okResponse(
          runView({
            currentDecision: {
              decisionId: DECISION_ID,
              route: 'CONTEXT_REVIEW',
              matchedRuleIds: [],
              permittedDispositions: [],
              evaluatedAt: '2026-12-16T10:00:00.000Z',
            },
            lastCheckpoint: {
              checkpointId: uid('chk', '01JCHK1'),
              kind: 'RUN_START',
              checkedAt: '2026-12-16T10:00:00.000Z',
              freshnessOk: false,
              coverageOk: false,
            },
          }),
        ),
        getDecisionExplanation: okResponse(
          explanation([fact({ state: 'unknown', value: null, coverage: [] })]),
        ),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-fact]')).not.toBeNull();
    });
    expect(text(container, '[data-testid="context-review"]')).toContain('never counts as low risk');
    expect(text(container, '[data-testid="trace-route"]')).toContain('Context review');
    const row = main(container).querySelector('[data-fact="qualityContext.applicableQualityRisk"]');
    expect(row?.getAttribute('data-state')).toBe('unknown');
    expect(row?.textContent).toContain('Unknown');
    expect(row?.textContent).toContain('No value');
    expect(text(container, '[data-testid="trace-coverage"]')).toContain('gaps');
  });

  it('shows why a blocked run is blocked and what to do next', async () => {
    const { container } = await mountShell(
      path,
      routes({
        getExecution: okResponse(
          runView({
            state: 'BLOCKED',
            blockReasons: [
              {
                code: 'EVIDENCE_MISSING',
                messageKey: 'pos.runtime.block.evidenceMissing',
                responsibleRoleKey: 'qualityEngineer',
                nextAction: 'SUBMIT_EVIDENCE',
                refs: {},
              },
            ],
          }),
        ),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="run-blocked"]')).not.toBeNull();
    });
    const blocked = text(container, '[data-testid="run-blocked"]');
    expect(blocked).toContain('Required evidence has not been submitted.');
    expect(blocked).toContain('submit the evidence');
    expect(blocked).toContain('Quality engineer');
  });

  it('limits the trace to the action when the viewer has no source access', async () => {
    const limited = explanation([], {
      chains: [
        {
          ...explanation([]).chains[0],
          disclosureLevel: 'ACTION_ONLY',
          facts: [],
          exclusions: [],
        },
      ],
      notices: ['SOURCES_LIMITED_TO_VIEWER_ACCESS'],
    });
    const { container } = await mountShell(
      path,
      routes({ getDecisionExplanation: okResponse(limited) }),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="decision-trace"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-testid="access-note"]')).toBeNull();
    expect(text(container, '[data-testid="decision-trace"]')).not.toContain('Sources are limited');
    expect(main(container).querySelector('[data-fact]')).toBeNull();
    expect(main(container).querySelector('[data-testid="context-label"]')).toBeNull();
  });

  it('keeps the run visible when the explanation is not served', async () => {
    const { container } = await mountShell(
      path,
      routes({ getDecisionExplanation: errResponse('NOT_FOUND') }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="trace-route"]')).not.toBeNull();
    });
    expect(text(container, '[data-testid="trace-route"]')).toContain('Enhanced');
    expect(main(container).querySelector('[data-testid="context-label"]')).toBeNull();
  });

  it('shows the error and not-available states', async () => {
    const failed = await mountShell(path, routes({ getExecution: errResponse('INTERNAL_ERROR') }));
    await waitFor(() => {
      expect(main(failed.container).querySelector('[data-pos-region="ERROR"]')).not.toBeNull();
    });
    unmountShell();
    const missing = await mountShell(path, routes({ getExecution: errResponse('NOT_FOUND') }));
    await waitFor(() => {
      expect(
        main(missing.container).querySelector('[data-pos-region="NOT_AVAILABLE"]'),
      ).not.toBeNull();
    });
  });
});

describe('Execution workspace tabs (T17-021)', () => {
  it('shows the required evidence and its open gate on the evidence tab', async () => {
    const { container } = await mountShell(`${path}?tab=evidence`, routes());
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="evidence-summary"] [data-obligation]'),
      ).not.toBeNull();
    });
    const summary = text(container, '[data-testid="evidence-summary"]');
    expect(summary).toContain('Containment record');
    expect(summary).toContain('1 piece of evidence is still needed.');
    expect(summary).toContain('Required evidence has not been submitted.');
    expect(summary).toContain('Reviewer: Quality manager');
  });

  it('shows an empty evidence state', async () => {
    const { container } = await mountShell(
      `${path}?tab=evidence`,
      routes({
        getRequiredEvidence: okResponse({
          runRevision: 1,
          obligationRevision: 0,
          required: [],
          resolved: [],
        }),
      }),
    );
    await waitFor(() => {
      expect(text(container, '[data-testid="evidence-summary"]')).toContain('No evidence required');
    });
  });

  it('mounts the evidence submission slot when one is registered', async () => {
    EXECUTION_SLOTS.evidenceSubmission = ({ runId }) => <p>Submit for {runId}</p>;
    const { container } = await mountShell(`${path}?tab=evidence`, routes());
    await waitFor(() => {
      expect(text(container, '[data-testid="evidence-summary"]')).toContain(`Submit for ${RUN_ID}`);
    });
  });

  it('shows the audit timeline with the rejected attempt, its reason and correlation ID', async () => {
    const { container, requests } = await mountShell(`${path}?tab=timeline`, routes());
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-rejected-code="OBLIGATION_UNSATISFIED"]'),
      ).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'getExecutionTimeline')[0])?.params).toEqual({
      runId: RUN_ID,
      includeRejected: true,
    });
    const rejected = main(container).querySelector('[data-rejected-code]');
    expect(rejected?.textContent).toContain(
      'recordQualificationDecision was refused (OBLIGATION_UNSATISFIED).',
    );
    expect(rejected?.textContent).toContain('An applicable obligation is not yet satisfied.');
    expect(rejected?.textContent).toContain(`cor_${'01JREJECT'.padEnd(26, '0')}`);
    expect(text(container, '[data-testid="timeline"]')).toContain('ExecutionStarted');
  });

  it('shows the empty timeline and the approvals slot', async () => {
    const timeline = await mountShell(
      `${path}?tab=timeline`,
      routes({ getExecutionTimeline: okResponse({ entries: [] }) }),
    );
    await waitFor(() => {
      expect(text(timeline.container, '[data-testid="timeline"]')).toContain('No events');
    });
    unmountShell();
    const empty = await mountShell(`${path}?tab=approvals`, routes());
    await waitFor(() => {
      expect(main(empty.container).textContent).toContain('No approvals to show');
    });
    unmountShell();
    EXECUTION_SLOTS.approvals = () => <p>Approval requests</p>;
    const filled = await mountShell(`${path}?tab=approvals`, routes());
    await waitFor(() => {
      expect(main(filled.container).textContent).toContain('Approval requests');
    });
  });

  it('switches tabs through links that keep the run', async () => {
    const { container, history } = await mountShell(path, routes());
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="steps"]')).not.toBeNull();
    });
    const link = [...main(container).querySelectorAll('a')].find(
      (a) => a.textContent === 'Timeline',
    );
    expect(link?.getAttribute('href')).toBe(`${path}?tab=timeline`);
    await click(link);
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="timeline"]')).not.toBeNull();
    });
    expect(history.current()).toContain('tab=timeline');
  });
});

describe('Execution Center and start action', () => {
  it('lists runs', async () => {
    const summary = {
      runId: RUN_ID,
      procedure: {
        id: uid('prc', '01JPRC1'),
        key: 'manufacturing.scoped-supplier-qualification',
        versionId: uid('pv', '01JPV1'),
        versionLabel: '1.0.0',
      },
      state: 'RUNNING',
      blockReasonCodes: [],
      dataOrigin: 'LIVE',
      route: 'ENHANCED',
      updatedAt: '2026-12-16T10:00:00.000Z',
    };
    const { container } = await mountShell(
      '/executions',
      baseRoutes({ listExecutions: page([summary]) }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('Enhanced');
    });
    const link = [...main(container).querySelectorAll('a')].find(
      (a) => a.getAttribute('href') === path,
    );
    expect(link).toBeDefined();
  });

  it('shows the empty list', async () => {
    const { container } = await mountShell('/executions', baseRoutes({ listExecutions: page([]) }));
    await waitFor(() => {
      expect(main(container).textContent).toContain('No runs yet');
    });
  });

  it('puts the runs first and folds the start form away', async () => {
    const { container } = await mountShell('/executions', baseRoutes({ listExecutions: page([]) }));
    await waitFor(() => {
      expect(main(container).textContent).toContain('No runs yet');
    });
    const start = main(container).querySelector('[data-testid="start-run"]');
    expect(start?.tagName).toBe('DETAILS');
    expect(start?.hasAttribute('open')).toBe(false);
    expect(start?.querySelector('form')).not.toBeNull();
    const list = main(container).querySelector('section h2');
    expect(list?.compareDocumentPosition(start as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('suggests the published procedures for the procedure key', async () => {
    const { container } = await mountShell(
      '/executions',
      baseRoutes({
        listExecutions: page([]),
        listProcedures: page([
          { ...PROCEDURE, latestPublishedSemver: '1.1.1' },
          { ...PROCEDURE, id: `${PROCEDURE.id}X`, key: 'draft.only', latestPublishedSemver: null },
        ]),
      }),
    );
    await waitFor(() => {
      expect(
        main(container).querySelectorAll('[data-testid="procedure-suggestions"] option'),
      ).toHaveLength(1);
    });
    const option = main(container).querySelector('[data-testid="procedure-suggestions"] option');
    expect(option?.getAttribute('value')).toBe('manufacturing.scoped-supplier-qualification');
    expect(option?.getAttribute('label')).toBe('Scoped supplier qualification');
    const input = findField(main(container), 'input[name="procedureKey"]');
    expect(input.getAttribute('list')).toBe(
      main(container).querySelector('[data-testid="procedure-suggestions"]')?.id,
    );
  });

  it('starts a run from a Jira issue key and opens it', async () => {
    const { container, requests, history } = await mountShell(
      '/executions',
      baseRoutes({
        listExecutions: page([]),
        startExecution: okResponse({
          runId: RUN_ID,
          state: 'RUNNING',
          versionId: uid('pv', '01JPV1'),
          artifactHash: `sha256:${'a'.repeat(64)}`,
          revisions: { execution: 1, context: 1, decision: 1, obligation: 1 },
          pendingCheckpoint: false,
        }),
        getExecution: okResponse(runView()),
        getDecisionExplanation: okResponse(explanation([fact()])),
        getExecutionTimeline: okResponse({ entries: [] }),
      }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('No runs yet');
    });
    // Both the procedure and the issue are needed before anything is sent.
    await click(buttonNamed(main(container), 'Start run'));
    expect(named(requests, 'startExecution')).toHaveLength(0);
    await setFieldValue(
      findField(main(container), 'input[name="procedureKey"]'),
      'manufacturing.scoped-supplier-qualification',
    );
    await setFieldValue(findField(main(container), 'input[name="issueKey"]'), ' QR-101 ');
    await setFieldValue(findField(main(container), 'input[name="supplierId"]'), 'SUP-ACME');
    await click(buttonNamed(main(container), 'Start run'));
    await waitFor(() => {
      expect(history.current()).toBe(path);
    });
    expect(bodyOf(named(requests, 'startExecution')[0])?.payload).toEqual({
      procedureKey: 'manufacturing.scoped-supplier-qualification',
      inputs: { qualificationRequestKey: 'QR-101', supplierId: 'SUP-ACME' },
    });
  });

  it('shows the refusal and keeps what was typed', async () => {
    const { container } = await mountShell(
      '/executions',
      baseRoutes({
        listExecutions: page([]),
        startExecution: errResponse('PRECONDITION_FAILED', {
          messageKey: 'pos.error.preconditionFailed',
        }),
      }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('No runs yet');
    });
    await setFieldValue(findField(main(container), 'input[name="procedureKey"]'), 'p.key');
    await setFieldValue(findField(main(container), 'input[name="issueKey"]'), 'QR-105');
    await click(buttonNamed(main(container), 'Start run'));
    await waitFor(() => {
      expect(main(container).querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(findField(main(container), 'input[name="issueKey"]').value).toBe('QR-105');
  });
});
