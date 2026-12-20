/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDataProvider } from '../../app/AppDataProvider.js';
import type * as ForgeBridge from '../../app/bridge/forge.js';
import {
  SAMPLE_DECISION_EXAMPLE,
  sampleEvidenceExamples,
  sampleIssueKey,
} from '../../app/sample/sampleExamples.js';
import { createSampleStore } from '../../app/sample/sampleStore.js';
import type { SampleStore } from '../../app/sample/sampleStore.js';
import { WorkspaceShell } from '../../app/WorkspaceApp.js';
import { createMemoryHistory } from '../../app/routing/history.js';
import { render, waitFor } from '../../test/render.js';
import type { Rendered } from '../../test/render.js';
import {
  errResponse,
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../test/transport.js';
import type { Answer } from '../../test/transport.js';
import { baseRoutes, main, named, page } from '../__tests__/harness.js';
import { runView } from '../executions/__tests__/data.js';
import { parseFollowUpCase } from '../qualification/DecisionForm.js';

const { jiraKeys } = vi.hoisted(() => ({
  jiraKeys: vi.fn<(issueId: string) => Promise<string | undefined>>(() =>
    Promise.resolve('FAC-39'),
  ),
}));
vi.mock('../../app/bridge/forge.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ForgeBridge>()),
  getJiraIssueKey: jiraKeys,
}));

const TENANT = `tnt_${'01JSAMPLE'.padEnd(26, '0')}`;
const PERSONAS = [
  { key: 'requester-author', displayName: 'Maya Okafor', roles: ['Procurement Requester'] },
  { key: 'quality-reviewer', displayName: 'Tomas Lindqvist', roles: ['Quality Reviewer'] },
  { key: 'control-owner', displayName: 'Priya Raman', roles: ['Control Owner', 'Publisher'] },
];
const workspaceView = (workspace: 'LIVE' | 'SAMPLE', status: string, sopPageVersion = 1) => ({
  workspace,
  status,
  ...(status === 'NONE' ? {} : { sampleTenantId: TENANT }),
  label: 'Sample · synthetic data',
  contextLabel: 'Sample context, not from your Jira',
  personas: PERSONAS,
  ...(workspace === 'SAMPLE'
    ? {
        counts: {
          sources: 1,
          procedures: 1,
          procedureVersions: 2,
          drafts: 1,
          runs: 3,
          qualificationRecords: 1,
        },
        sopPageVersion,
      }
    : {}),
});
const tour = (done: number) => ({
  steps: [
    'SEE_SOP_CLAUSES',
    'WATCH_COMPILER_REFUSE',
    'TRY_EARLY_DECISION',
    'RECORD_RESTRICTED_DECISION',
    'IMPORT_SOP_REVISION',
    'DRAFT_WITH_AI',
  ].map((key, index) => ({ key, done: index < done })),
  completed: done,
});
const NOT_FOUND = errResponse('PRECONDITION_FAILED', {
  fieldErrors: [
    {
      path: 'headers.x-pos-workspace',
      code: 'CUSTOM:SAMPLE_WORKSPACE_NOT_FOUND',
      message: 'No sample workspace',
    },
  ],
});

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

async function mount(
  routes: Readonly<Record<string, Answer | ((call: number) => Answer)>>,
  sample: SampleStore = createSampleStore({ storage: null }),
) {
  const fake = fakeTransport(
    baseRoutes({
      listProcedures: page([]),
      listExecutions: page([]),
      listSources: page([]),
      getTenantSettings: okResponse({ administrationClaimable: false }),
      ...routes,
    }),
  );
  const layer = testDataLayer(fake.transport, noRetryQueryClient(), sample);
  view = await render(
    <AppDataProvider harness={false} layer={layer}>
      <WorkspaceShell history={createMemoryHistory('/overview')} />
    </AppDataProvider>,
  );
  return { container: view.container, requests: fake.requests, sample };
}

const button = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label);

async function click(element: HTMLElement | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(async () => {
    element?.click();
    await Promise.resolve();
  });
}

async function choose(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
}

const sampleRoutes = (extra = {}) => ({
  getSampleWorkspace: okResponse(workspaceView('SAMPLE', 'READY')),
  getSampleTourProgress: okResponse(tour(2)),
  ...extra,
});

const headersOf = (requests: readonly { headers: Readonly<Record<string, string>> }[]) =>
  requests.map((request) => request.headers['x-pos-workspace']);

describe('sample entry card', () => {
  it('shows the large card while the live workspace has no procedures', async () => {
    const { container } = await mount({
      getSampleWorkspace: okResponse(workspaceView('LIVE', 'NONE')),
    });
    await waitFor(() => {
      expect(main(container).querySelector('.pos-sample-card--prominent')).not.toBeNull();
    });
    expect(main(container).textContent).toContain('Try it with sample data');
  });

  it('shows the compact card once there are procedures', async () => {
    const { container } = await mount({
      listProcedures: page([{ id: 'x' }]),
      getSampleWorkspace: okResponse(workspaceView('LIVE', 'NONE')),
    });
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="sample-entry"]')).not.toBeNull();
    });
    expect(main(container).querySelector('.pos-sample-card--prominent')).toBeNull();
  });

  it('loads the sample without headers, then enters it and shows the banner', async () => {
    const sample = createSampleStore({ storage: null });
    const { container, requests } = await mount(
      {
        getSampleWorkspace: () =>
          okResponse(
            sample.getState().mode === 'sample'
              ? workspaceView('SAMPLE', 'READY')
              : workspaceView('LIVE', 'NONE'),
          ),
        loadSampleWorkspace: okResponse({ status: 'READY', sampleTenantId: TENANT, created: true }),
        getSampleTourProgress: okResponse(tour(0)),
      },
      sample,
    );
    await waitFor(() => {
      expect(button(container, 'Try it with sample data')).toBeDefined();
      expect(named(requests, 'getMyCapabilities').length).toBeGreaterThan(0);
    });
    // The screen remounts once when capabilities land; let that pass before clicking.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    await click(button(container, 'Try it with sample data'));
    await waitFor(() => {
      expect(sample.getState().mode).toBe('sample');
      expect(container.querySelector('.pos-sample-bar')).not.toBeNull();
    });
    const [load] = named(requests, 'loadSampleWorkspace');
    expect(load?.headers['x-pos-workspace']).toBeUndefined();
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="sample-checklist"]')).not.toBeNull();
    });
  });

  it('waits for a load that is still running, showing progress', async () => {
    let ready = false;
    const sample = createSampleStore({ storage: null });
    const { container } = await mount(
      {
        getSampleWorkspace: () =>
          okResponse(
            sample.getState().mode === 'sample'
              ? workspaceView('SAMPLE', 'READY')
              : workspaceView('LIVE', ready ? 'READY' : 'LOADING'),
          ),
        loadSampleWorkspace: okResponse({
          status: 'LOADING',
          sampleTenantId: TENANT,
          created: true,
        }),
        getSampleTourProgress: okResponse(tour(0)),
      },
      sample,
    );
    await waitFor(() => {
      expect(button(container, 'Try it with sample data')).toBeDefined();
    });
    await click(button(container, 'Try it with sample data'));
    await waitFor(() => {
      expect(container.querySelector('[aria-busy="true"]')?.textContent).toContain(
        'Loading the sample workspace',
      );
    });
    expect(sample.getState().mode).toBe('live');
    ready = true;
    await waitFor(() => {
      expect(sample.getState().mode).toBe('sample');
    }, 4_000);
  });

  it('offers to open a sample workspace that is already loaded', async () => {
    const sample = createSampleStore({ storage: null });
    const { container } = await mount(
      {
        getSampleWorkspace: () =>
          okResponse(
            workspaceView(sample.getState().mode === 'sample' ? 'SAMPLE' : 'LIVE', 'READY'),
          ),
        getSampleTourProgress: okResponse(tour(0)),
      },
      sample,
    );
    await waitFor(() => {
      expect(button(container, 'Open the sample workspace')).toBeDefined();
    });
    await click(button(container, 'Open the sample workspace'));
    expect(sample.getState().mode).toBe('sample');
  });

  it('says so when the sample workspace is gone, and returns to live', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container } = await mount(
      {
        getSampleWorkspace: NOT_FOUND,
        getSampleTourProgress: NOT_FOUND,
        listProcedures: NOT_FOUND,
      },
      store,
    );
    await waitFor(() => {
      expect(store.getState()).toMatchObject({ mode: 'live', gone: true });
    });
    await waitFor(() => {
      expect(main(container).textContent).toContain('no longer available');
    });
    expect(container.querySelector('.pos-sample-bar')).toBeNull();
  });
});

describe('headers', () => {
  it('sends no sample header in live mode', async () => {
    const { container, requests } = await mount({
      getSampleWorkspace: okResponse(workspaceView('LIVE', 'NONE')),
    });
    await waitFor(() => {
      expect(main(container).textContent).toContain('Try it with sample data');
    });
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.headers['x-pos-workspace']).toBeUndefined();
      expect(request.headers['x-pos-persona']).toBeUndefined();
    }
  });

  it('sends both headers on every query in sample mode', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container, requests } = await mount(sampleRoutes(), store);
    await waitFor(() => {
      expect(container.querySelector('[data-testid="sample-checklist"]')).not.toBeNull();
    });
    expect(new Set(headersOf(requests))).toEqual(new Set(['sample']));
    expect(new Set(requests.map((r) => r.headers['x-pos-persona']))).toEqual(
      new Set(['requester-author']),
    );
  });
});

describe('persona switcher', () => {
  it('lists the personas with their roles and refetches as the chosen one', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container, requests } = await mount(sampleRoutes(), store);
    await waitFor(() => {
      expect(container.querySelectorAll('.pos-sample-bar__select option')).toHaveLength(3);
    });
    const select = container.querySelector<HTMLSelectElement>('.pos-sample-bar__select');
    expect(select?.textContent).toContain('Tomas Lindqvist · Quality Reviewer');
    expect(select?.textContent).toContain('Priya Raman · Control Owner, Publisher');
    expect(container.querySelector('.pos-sample-bar')?.textContent).toContain(
      'Sample workspace · synthetic data',
    );
    const before = requests.length;
    await choose(select!, 'quality-reviewer');
    expect(store.getState().persona).toBe('quality-reviewer');
    // The names stay while everything refetches; a raw role key never shows.
    expect(container.querySelectorAll('.pos-sample-bar__select option')).toHaveLength(3);
    expect(select?.textContent).not.toContain('quality-reviewer');
    await waitFor(() => {
      const later = requests.slice(before);
      expect(later.length).toBeGreaterThan(0);
      expect(new Set(later.map((r) => r.headers['x-pos-persona']))).toEqual(
        new Set(['quality-reviewer']),
      );
    });
  });

  it('goes back to the live workspace', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container } = await mount(sampleRoutes(), store);
    await waitFor(() => {
      expect(button(container, 'Back to your workspace')).toBeDefined();
    });
    await click(button(container, 'Back to your workspace'));
    expect(store.getState().mode).toBe('live');
    await waitFor(() => {
      expect(container.querySelector('.pos-sample-bar')).toBeNull();
    });
  });
});

describe('guided checklist', () => {
  it('ticks the done steps, marks the next one and links each to its screen', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container } = await mount(sampleRoutes(), store);
    await waitFor(() => {
      expect(container.querySelectorAll('[data-sample-step]')).toHaveLength(6);
    });
    const rows = [...container.querySelectorAll<HTMLElement>('[data-sample-step]')];
    expect(rows.map((row) => row.dataset['state'])).toEqual([
      'done',
      'done',
      'turn',
      'neutral',
      'neutral',
      'neutral',
    ]);
    expect(container.querySelector('[data-testid="sample-checklist"]')?.textContent).toContain(
      '2 of 6 done',
    );
    expect(container.querySelector('[data-testid="sample-checklist"]')?.textContent).toContain(
      'In the sample workspace, why did QR-101 get the enhanced route?',
    );
    const hrefs = rows.map((row) => row.querySelector('a')?.getAttribute('href'));
    expect(hrefs).toEqual([
      '/sources',
      '/procedures',
      '/executions',
      '/executions',
      '/sources',
      '/procedures',
    ]);
    expect(rows[5]?.textContent).not.toContain('Coming soon');
  });

  it('refreshes the progress after a command acted in the sample', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container, requests } = await mount(
      sampleRoutes({
        getSampleTourProgress: okResponse(tour(4)),
        getSampleWorkspace: (call: number) =>
          okResponse(workspaceView('SAMPLE', 'READY', call === 1 ? 1 : 2)),
        publishSampleSopRevision: okResponse({ sopPageVersion: 2, changed: true }),
      }),
      store,
    );
    await waitFor(() => {
      expect(button(container, 'Publish SOP v1.1 in the sample')).toBeDefined();
    });
    await click(button(container, 'Publish SOP v1.1 in the sample'));
    await waitFor(() => {
      expect(container.textContent).toContain('SOP v1.1 is published');
      expect(named(requests, 'getSampleTourProgress').length).toBeGreaterThanOrEqual(2);
    });
    const [publish] = named(requests, 'publishSampleSopRevision');
    expect(publish?.headers['x-pos-workspace']).toBe('sample');
  });

  it('resets only after a confirm, from the live tenant', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    const { container, requests } = await mount(
      sampleRoutes({
        getSampleWorkspace: () =>
          okResponse(
            workspaceView(store.getState().mode === 'sample' ? 'SAMPLE' : 'LIVE', 'READY'),
          ),
        resetSampleWorkspace: okResponse({
          status: 'READY',
          sampleTenantId: TENANT,
          created: true,
        }),
      }),
      store,
    );
    await waitFor(() => {
      expect(button(container, 'Reset sample data')).toBeDefined();
    });
    await click(button(container, 'Reset sample data'));
    expect(named(requests, 'resetSampleWorkspace')).toHaveLength(0);
    expect(container.textContent).toContain('Reset the sample workspace?');
    await click(button(container, 'Reset sample data'));
    await waitFor(() => {
      expect(named(requests, 'resetSampleWorkspace')).toHaveLength(1);
      expect(store.getState().mode).toBe('sample');
    });
    expect(named(requests, 'resetSampleWorkspace')[0]?.headers['x-pos-workspace']).toBeUndefined();
  });

  it('stays in the sample through a reset, and reads the fresh workspace again', async () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    let fresh = false;
    const { container } = await mount(
      sampleRoutes({
        getSampleTourProgress: () => okResponse(tour(fresh ? 0 : 5)),
        resetSampleWorkspace: () => {
          fresh = true;
          return okResponse({ status: 'READY', sampleTenantId: TENANT, created: true });
        },
      }),
      store,
    );
    const modes = new Set<string>();
    store.subscribe(() => modes.add(store.getState().mode));
    await waitFor(() => {
      expect(container.textContent).toContain('5 of 6 done');
    });
    await click(button(container, 'Reset sample data'));
    await click(button(container, 'Reset sample data'));
    await waitFor(() => {
      expect(container.textContent).toContain('0 of 6 done');
    });
    expect([...modes]).toEqual(['sample']);
  });
});

describe('a new install, before anyone claimed administration', () => {
  it('leads with the sample and shows no refused lists', async () => {
    const refused = errResponse('FORBIDDEN');
    const { container } = await mount({
      getSampleWorkspace: okResponse(workspaceView('LIVE', 'NONE')),
      getTenantSettings: okResponse({ administrationClaimable: true }),
      listProcedures: refused,
      listExecutions: refused,
      listSources: refused,
    });
    await waitFor(() => {
      expect(main(container).querySelector('.pos-sample-card--prominent')).not.toBeNull();
      expect(button(container, 'Claim administration')).toBeDefined();
      expect(main(container).textContent).not.toContain('You do not have access');
    });
    const labels = [...main(container).querySelectorAll('button')].map((b) => b.textContent);
    expect(labels.indexOf('Try it with sample data')).toBeLessThan(
      labels.indexOf('Claim administration'),
    );
    // One primary action: the sample.
    expect(
      [...main(container).querySelectorAll('.pos-button--primary')].map((b) => b.textContent),
    ).toEqual(['Try it with sample data']);
  });
});

describe('the sample workspace’s own content', () => {
  const RUN = `run_${'01JRN1'.padEnd(26, '0')}`;
  const summary = (runId: string, issueId: string) => ({
    ...runView({ runId }),
    blockReasonCodes: [],
    linkedIssueRef: { issueId },
    updatedAt: '2026-12-16T09:00:00.000Z',
  });
  const inSample = () => {
    const store = createSampleStore({ storage: null });
    store.enter();
    return store;
  };

  it('names runs by the sample’s request keys and never asks Jira for them', async () => {
    jiraKeys.mockClear();
    const { container } = await mount(
      sampleRoutes({
        listExecutions: page([summary(RUN, '10101'), summary(`${RUN.slice(0, -1)}2`, '10102')]),
      }),
      inSample(),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('Recent runs');
      expect(main(container).textContent).toContain('QR-101');
      expect(main(container).textContent).toContain('QR-102');
    });
    expect(jiraKeys).not.toHaveBeenCalled();
    // The walkthrough leads straight to the run its next step is about.
    await waitFor(() => {
      const open = [...main(container).querySelectorAll('a')].find(
        (a) => a.textContent === 'Open QR-101',
      );
      expect(open?.getAttribute('href')).toContain(RUN);
      expect(open?.getAttribute('href')).toContain('tab=approvals');
    });
    expect(main(container).querySelector('#pos-system-status')).toBeNull();
  });

  it('knows the made-up keys only', () => {
    expect(['10101', '10102', '10204', '10211'].map(sampleIssueKey)).toEqual([
      'QR-101',
      'QR-102',
      'NCR-204',
      'NCR-211',
    ]);
    expect(sampleIssueKey('66405')).toBeUndefined();
  });

  it('offers example values the forms can send', () => {
    const examples = sampleEvidenceExamples({ supplierId: 'S', supplierSiteId: 'S-1' });
    const documents = JSON.parse(examples['documents']?.text ?? '') as {
      appliesToSiteId: string;
    }[];
    expect(documents.map((d) => d.appliesToSiteId)).toEqual(['S-1', 'S-1', 'S-1']);
    const effective = Date.parse(examples['containmentEffectiveAt']?.text ?? '');
    expect(Date.now() - effective).toBeGreaterThan(0);
    expect(Date.now() - effective).toBeLessThan(3 * 86_400_000);
    expect(parseFollowUpCase(SAMPLE_DECISION_EXAMPLE.followUp)).toEqual({
      capaLinkId: SAMPLE_DECISION_EXAMPLE.followUp,
    });
  });
});
