/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDataProvider } from '../../../app/AppDataProvider.js';
import { buttonNamed, click, findField, setFieldValue } from '../../../test/input.js';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import {
  errResponse,
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../../test/transport.js';
import type { Answer } from '../../../test/transport.js';
import { explanation, fact, runView, RUN_ID } from '../../executions/__tests__/data.js';
import { bodyOf, named, NOW, uid } from '../../__tests__/harness.js';
import { IssuePanel } from '../IssuePanel.js';

const openInWorkspace = vi.fn<(route: string) => Promise<void>>();
vi.mock('../../../app/routing/crossSurface.js', () => ({
  openInWorkspace: (route: string) => openInWorkspace(route),
}));

const requestJira = vi.fn();
vi.mock('@forge/bridge', () => ({ requestJira }));

let view: Rendered | undefined;
beforeEach(() => {
  openInWorkspace.mockReset();
  openInWorkspace.mockResolvedValue(undefined);
  requestJira.mockReset();
  requestJira.mockRejectedValue(new Error('no Jira here'));
});
afterEach(() => {
  view?.unmount();
  view = undefined;
});

const ISSUE = { id: '10101', key: 'QR-101' };
const link = (overrides: Record<string, unknown> = {}) => ({
  linkId: uid('ilk', '01JLNK1'),
  runId: RUN_ID,
  linkRole: 'ORIGIN_REQUEST',
  linkState: 'ACTIVE',
  jiraIssueId: ISSUE.id,
  viewerAccess: 'VISIBLE',
  issue: { key: 'QR-101', statusName: 'In Progress', statusCategory: 'IN_PROGRESS' },
  mirrorNotice: 'JIRA_STATUS_IS_NOT_PROCEDURE_STATE',
  createdAt: NOW,
  ...overrides,
});
const scopeDimensions = {
  supplierId: 'SUP-ACME',
  supplierSiteId: 'SITE-02',
  receivingPlantId: 'PLT-1',
  componentId: 'CMP-77',
  componentRevision: 'B',
};
const runRoutes = (extra: Record<string, Answer | ((call: number) => Answer)> = {}) => ({
  getExecution: okResponse(runView({ scopeDimensions })),
  getDecisionExplanation: okResponse(explanation([fact()])),
  ...extra,
});

async function mount(
  routes: Record<string, Answer | ((call: number) => Answer)>,
  issue: { id: string; key?: string } | undefined | 'none' = ISSUE,
) {
  const fake = fakeTransport(routes);
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <IssuePanel issue={issue === 'none' ? undefined : issue} />
    </AppDataProvider>,
  );
  const container = view.container;
  if (issue !== 'none') {
    await waitFor(() => {
      expect(container.textContent).not.toContain('Reading the scope');
    });
  }
  return { container, requests: fake.requests };
}
const text = (container: HTMLElement, selector: string) =>
  container.querySelector(selector)?.textContent ?? '';

describe('Jira issue panel (T17-030)', () => {
  it('shows the linked run with status, route, scope chip and the context label', async () => {
    const { container, requests } = await mount(
      runRoutes({ getIssueLinks: okResponse({ links: [link()] }) }),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="context-label"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'getIssueLinks')[0])?.params).toEqual({ jiraIssueId: '10101' });
    const run = text(container, '[data-testid="linked-run"]');
    expect(run).toContain('manufacturing.scoped-supplier-qualification');
    expect(run).toContain('Running');
    expect(text(container, '[data-testid="run-route"]')).toContain('ENHANCED');
    expect(text(container, '[data-testid="context-label"]')).toBe('LIVE · Jira direct');
    const chip = text(container, '[data-testid="scope-chip"]');
    for (const value of ['SUP-ACME', 'SITE-02', 'PLT-1', 'CMP-77', 'B']) {
      expect(chip).toContain(value);
    }
    expect(text(container, '[data-testid="jira-status"]')).toContain('work tracking only');
    expect(text(container, '[data-testid="run-next"]')).toContain('Containment review');
  });

  it('shows what blocks a run instead of the next step', async () => {
    const { container } = await mount(
      runRoutes({
        getIssueLinks: okResponse({ links: [link()] }),
        getExecution: okResponse(
          runView({
            state: 'BLOCKED',
            blockReasons: [{ code: 'EVIDENCE_MISSING', nextAction: 'SUBMIT_EVIDENCE', refs: {} }],
          }),
        ),
      }),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="run-blocked"]')).not.toBeNull();
    });
    expect(text(container, '[data-testid="run-blocked"]')).toContain('submit the evidence');
  });

  it('says the scope is not shown when the run view carries none, never a wildcard', async () => {
    const { container } = await mount(
      runRoutes({
        getIssueLinks: okResponse({ links: [link()] }),
        getExecution: okResponse(runView()),
      }),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="scope-chip"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-testid="scope-chip"]')?.getAttribute('data-scope')).toBe(
      'none',
    );
  });

  it('opens the run in the workspace', async () => {
    const { container } = await mount(
      runRoutes({ getIssueLinks: okResponse({ links: [link()] }) }),
    );
    await waitFor(() => {
      expect(buttonNamed(container, 'Open in ProcedureOS')).toBeDefined();
    });
    await click(buttonNamed(container, 'Open in ProcedureOS'));
    expect(openInWorkspace).toHaveBeenCalledWith(`/executions/${RUN_ID}`);
  });

  it('reports a run that is no longer readable without a hole or a count', async () => {
    const { container } = await mount({
      getIssueLinks: okResponse({ links: [link()] }),
      getExecution: errResponse('NOT_FOUND'),
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="run-unavailable"]')).not.toBeNull();
    });
    expect(text(container, '[data-testid="run-unavailable"]')).toContain('not available to you');
  });

  it('shows a neutral empty state when nothing is linked', async () => {
    const { container } = await mount({ getIssueLinks: okResponse({ links: [] }) });
    await waitFor(() => {
      expect(container.textContent).toContain('No runs for this issue');
    });
    expect(buttonNamed(container, 'Start qualification')).toBeDefined();
  });

  it('shows an error state when the links cannot be read', async () => {
    const { container } = await mount({ getIssueLinks: errResponse('INTERNAL_ERROR') });
    await waitFor(() => {
      expect(container.textContent).toContain('Something went wrong');
    });
    expect(container.textContent).not.toContain('No runs for this issue');
  });

  it('shows a loading state while the links load', async () => {
    const { container } = await mount({ getIssueLinks: 'hang' });
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('offers nothing when Forge sent no issue', async () => {
    const { container, requests } = await mount({}, 'none');
    expect(container.textContent).toContain('Issue not available');
    expect(buttonNamed(container, 'Start qualification')).toBeUndefined();
    expect(requests).toHaveLength(0);
  });

  it('starts a run from the issue and records the origin link', async () => {
    const { container, requests } = await mount(
      runRoutes({
        getIssueLinks: okResponse({ links: [] }),
        startExecution: okResponse({
          runId: RUN_ID,
          state: 'RUNNING',
          versionId: uid('pv', '01JPV1'),
          artifactHash: `sha256:${'a'.repeat(64)}`,
          revisions: { execution: 1, context: 1, decision: 1, obligation: 1 },
          pendingCheckpoint: false,
        }),
        linkExecutionToIssue: okResponse({ link: link(), replayed: false }),
      }),
    );
    await waitFor(() => {
      expect(container.textContent).toContain('No runs for this issue');
    });
    await setFieldValue(findField(container, 'input[name="supplierId"]'), 'SUP-ACME');
    await setFieldValue(findField(container, 'input[name="componentRevision"]'), 'B');
    await click(container.querySelector<HTMLButtonElement>('button[type="submit"]') ?? undefined);
    await waitFor(() => {
      expect(named(requests, 'linkExecutionToIssue')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'startExecution')[0])?.payload).toEqual({
      procedureKey: 'manufacturing.scoped-supplier-qualification',
      inputs: {
        qualificationRequestKey: 'QR-101',
        supplierId: 'SUP-ACME',
        componentRevision: 'B',
      },
      linkedIssueRef: { issueId: '10101' },
    });
    expect(bodyOf(named(requests, 'linkExecutionToIssue')[0])?.payload).toEqual({
      runId: RUN_ID,
      jiraIssueId: '10101',
      linkRole: 'ORIGIN_REQUEST',
    });
    await waitFor(() => {
      expect(named(requests, 'getIssueLinks').length).toBeGreaterThan(1);
    });
  });

  it('shows the refusal, keeps what was typed and does not link', async () => {
    const { container, requests } = await mount({
      getIssueLinks: okResponse({ links: [] }),
      startExecution: errResponse('NO_ELIGIBLE_VERSION'),
    });
    await waitFor(() => {
      expect(container.textContent).toContain('No runs for this issue');
    });
    await setFieldValue(findField(container, 'input[name="supplierId"]'), 'SUP-ACME');
    await click(container.querySelector<HTMLButtonElement>('button[type="submit"]') ?? undefined);
    await waitFor(() => {
      expect(container.querySelector('form [role="alert"]')).not.toBeNull();
    });
    expect(findField(container, 'input[name="supplierId"]').value).toBe('SUP-ACME');
    expect(named(requests, 'linkExecutionToIssue')).toHaveLength(0);
  });

  it('sends the declared criticality the procedure requires', async () => {
    const { container, requests } = await mount({
      getIssueLinks: okResponse({ links: [] }),
      startExecution: errResponse('NO_ELIGIBLE_VERSION'),
    });
    await waitFor(() => {
      expect(container.textContent).toContain('No runs for this issue');
    });
    await setFieldValue(findField(container, 'select[name="declaredCriticality"]'), 'high');
    await click(container.querySelector<HTMLButtonElement>('button[type="submit"]') ?? undefined);
    await waitFor(() => {
      expect(named(requests, 'startExecution')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'startExecution')[0])?.payload).toMatchObject({
      inputs: { qualificationRequestKey: 'QR-101', declaredCriticality: 'high' },
    });
  });

  it('names the start input the server found missing instead of a generic message', async () => {
    const { container } = await mount({
      getIssueLinks: okResponse({ links: [] }),
      startExecution: errResponse('VALIDATION_FAILED', {
        messageKey: 'pos.error.validationFailed',
        fieldErrors: [
          { path: 'payload.inputs.supplierSiteId', code: 'CUSTOM:INPUT_REQUIRED', message: 'x' },
          {
            path: 'payload.inputs.declaredCriticality',
            code: 'CUSTOM:INPUT_REQUIRED',
            message: 'x',
          },
        ],
      }),
    });
    await waitFor(() => {
      expect(container.textContent).toContain('No runs for this issue');
    });
    await click(container.querySelector<HTMLButtonElement>('button[type="submit"]') ?? undefined);
    await waitFor(() => {
      expect(container.querySelector('[data-testid="start-input-problems"]')).not.toBeNull();
    });
    const problems = text(container, '[data-testid="start-input-problems"]');
    expect(problems).toContain('Supplier site: This field is required.');
    expect(problems).toContain('Declared criticality: This field is required.');
    expect(problems).not.toContain('CUSTOM');
  });

  describe('scope prefilled from the issue fields', () => {
    const issueBody = (extra: Record<string, unknown> = {}) => ({
      key: 'QR-101',
      names: {
        customfield_10001: 'POS Supplier ID',
        customfield_10002: 'POS Supplier Site ID',
        customfield_10003: 'POS Receiving Plant ID',
        customfield_10004: 'POS Component ID',
        customfield_10005: 'POS Component Revision',
        components: 'Components',
      },
      fields: {
        // Labels fields come back as lists.
        customfield_10001: ['SUP-ACME'],
        customfield_10002: 'SUP-ACME-SITE-01',
        customfield_10003: { value: 'NS-PLANT-01' },
        customfield_10004: ['BRK-17'],
        customfield_10005: 'C',
        components: [{ name: 'ignored' }],
        ...extra,
      },
    });
    const reply = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
    const noRuns = runRoutes({ getIssueLinks: okResponse({ links: [] }) });

    it('shows the values as a summary and sends them without typing', async () => {
      requestJira.mockResolvedValue(reply(issueBody()));
      const { container, requests } = await mount({
        ...noRuns,
        startExecution: errResponse('NO_ELIGIBLE_VERSION'),
      });
      expect(requestJira).toHaveBeenCalledWith('/rest/api/3/issue/10101?expand=names', {
        headers: { Accept: 'application/json' },
      });
      expect(text(container, '[data-testid="scope-summary"]')).toContain(
        'From this issue' + 'SUP-ACME · SUP-ACME-SITE-01 · NS-PLANT-01 · BRK-17 · rev C',
      );
      expect(container.querySelector('input[name="supplierId"]')).toBeNull();
      await click(container.querySelector<HTMLButtonElement>('button[type="submit"]') ?? undefined);
      await waitFor(() => {
        expect(named(requests, 'startExecution')).toHaveLength(1);
      });
      expect(bodyOf(named(requests, 'startExecution')[0])?.payload).toMatchObject({
        inputs: {
          qualificationRequestKey: 'QR-101',
          supplierId: 'SUP-ACME',
          supplierSiteId: 'SUP-ACME-SITE-01',
          receivingPlantId: 'NS-PLANT-01',
          componentId: 'BRK-17',
          componentRevision: 'C',
        },
      });
    });

    it('reveals the inputs, filled, behind Edit', async () => {
      requestJira.mockResolvedValue(reply(issueBody()));
      const { container } = await mount(noRuns);
      await click(buttonNamed(container, 'Edit'));
      expect(findField(container, 'input[name="supplierId"]').value).toBe('SUP-ACME');
      await setFieldValue(findField(container, 'input[name="componentRevision"]'), 'D');
      expect(findField(container, 'input[name="componentRevision"]').value).toBe('D');
      expect(container.querySelector('[data-testid="scope-summary"]')).toBeNull();
    });

    it('shows the inputs with what was found when a value is missing', async () => {
      requestJira.mockResolvedValue(reply(issueBody({ customfield_10003: null })));
      const { container } = await mount(noRuns);
      expect(container.querySelector('[data-testid="scope-summary"]')).toBeNull();
      expect(findField(container, 'input[name="supplierId"]').value).toBe('SUP-ACME');
      expect(findField(container, 'input[name="receivingPlantId"]').value).toBe('');
    });

    it('falls back to empty inputs when Jira cannot be read', async () => {
      requestJira.mockResolvedValue({ ok: false, status: 403, json: () => Promise.resolve({}) });
      const { container } = await mount(noRuns);
      expect(container.querySelector('[data-testid="scope-summary"]')).toBeNull();
      expect(findField(container, 'input[name="supplierId"]').value).toBe('');
    });
  });
});
