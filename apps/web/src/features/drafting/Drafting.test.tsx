/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../../test/render.js';
import { okResponse } from '../../test/transport.js';
import {
  NOW,
  baseRoutes,
  bodyOf,
  main,
  mountShell,
  named,
  page,
  uid,
  unmountShell,
} from '../__tests__/harness.js';
import { DRAFT_ID, PROCEDURE, PROCEDURE_ID, VERSION_DRAFT } from '../__tests__/procedureData.js';
import {
  CLAUSES,
  SNAPSHOT_ID,
  SOURCE_ID,
  SOURCE_SUMMARY,
  SOURCE_VIEW,
} from '../sources/__tests__/data.js';

afterEach(unmountShell);

const RUN_ID = uid('exr', '01JRUN1');
const clauseId = (seq: number) => uid('cls', `01JCLS${String(seq)}`);

const run = (extra: Record<string, unknown> = {}) => ({
  runId: RUN_ID,
  sourceId: SOURCE_ID,
  snapshotId: SNAPSHOT_ID,
  baseSnapshotId: null,
  procedureId: PROCEDURE_ID,
  baseVersionId: null,
  requestedMode: 'AI',
  mode: 'AI',
  kind: 'FULL',
  status: 'SUCCEEDED',
  stage: 'DONE',
  fallbackReason: null,
  passes: [],
  coverage: { total: 2, covered: [clauseId(1)], uncovered: [clauseId(2)] },
  reviewItems: [
    {
      id: 'UNBOUND_ROLE:1',
      kind: 'UNBOUND_ROLE',
      severity: 'ADVISORY',
      code: 'ROLE-01',
      clauseIds: [clauseId(1)],
      item: 'step:collectIdentity',
      pointer: '/steps/0',
      detail: 'Role needs a mapping.',
    },
    {
      id: 'AMBIGUITY:1',
      kind: 'AMBIGUITY',
      severity: 'BLOCKING',
      code: 'AMB-01',
      clauseIds: [],
      item: null,
      pointer: null,
      detail: 'The SOP conflicts with itself.',
    },
  ],
  diagnostics: {
    errors: 1,
    warnings: 0,
    remaining: [
      {
        code: 'PDL-101',
        severity: 'ERROR',
        pointer: '/steps/1',
        message: 'A step needs an actor.',
        fixHint: 'Add a role.',
      },
    ],
  },
  draftId: DRAFT_ID,
  counts: { items: 7, groundingFailures: 0, repairRounds: 1, providerCalls: 3 },
  tokens: { input: 1200, output: 340 },
  latencyMs: 4200,
  provider: { key: 'ollama', model: 'demo-model' },
  promptHashes: {},
  error: null,
  createdAt: NOW,
  startedAt: NOW,
  completedAt: NOW,
  ...extra,
});

const summary = (extra: Record<string, unknown> = {}) => ({
  runId: RUN_ID,
  snapshotId: SNAPSHOT_ID,
  procedureId: PROCEDURE_ID,
  baseVersionId: null,
  requestedMode: 'AI',
  mode: 'AI',
  kind: 'FULL',
  status: 'SUCCEEDED',
  stage: 'DONE',
  fallbackReason: null,
  draftId: DRAFT_ID,
  reviewItemCount: 2,
  uncoveredClauseCount: 1,
  createdAt: NOW,
  completedAt: NOW,
  ...extra,
});

const detail = (extra = {}) =>
  baseRoutes({
    getSource: okResponse(SOURCE_VIEW),
    getSourceClauses: page(CLAUSES),
    listProcedures: page([PROCEDURE]),
    listProcedureVersions: okResponse({ items: [] }),
    listDraftingRuns: page([]),
    ...extra,
  });

const button = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label);

async function click(element: HTMLElement | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(async () => {
    element?.click();
    await Promise.resolve();
  });
}

describe('draft from a source', () => {
  it('starts an AI run into the chosen procedure and shows the run', async () => {
    const { container, requests } = await mountShell(
      `/sources/${SOURCE_ID}`,
      detail({
        startProcedureDrafting: okResponse({
          runId: RUN_ID,
          status: 'QUEUED',
          kind: 'FULL',
          snapshotId: SNAPSHOT_ID,
        }),
        getDraftingRun: okResponse(run()),
      }),
    );
    await waitFor(() => {
      expect(button(container, 'Draft a procedure from this SOP')).toBeDefined();
    });
    expect(button(container, 'Start from a plain skeleton (no AI)')).toBeDefined();
    await click(button(container, 'Draft a procedure from this SOP'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="drafting-run"]')).not.toBeNull();
    });
    const [start] = named(requests, 'startProcedureDrafting');
    expect(bodyOf(start)?.payload).toEqual({
      sourceId: SOURCE_ID,
      procedureId: PROCEDURE_ID,
      mode: 'AI',
    });
  });

  it('starts a skeleton run', async () => {
    const { container, requests } = await mountShell(
      `/sources/${SOURCE_ID}`,
      detail({
        startProcedureDrafting: okResponse({
          runId: RUN_ID,
          status: 'QUEUED',
          kind: 'FULL',
          snapshotId: SNAPSHOT_ID,
        }),
        getDraftingRun: okResponse(
          run({ mode: 'SKELETON', requestedMode: 'SKELETON', fallbackReason: 'REQUESTED' }),
        ),
      }),
    );
    await waitFor(() => {
      expect(container.querySelector('select')).not.toBeNull();
    });
    await click(button(container, 'Start from a plain skeleton (no AI)'));
    await waitFor(() => {
      expect(named(requests, 'startProcedureDrafting')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'startProcedureDrafting')[0])?.payload).toMatchObject({
      mode: 'SKELETON',
    });
  });

  it('offers the update only when the source moved past a published version', async () => {
    const quiet = await mountShell(`/sources/${SOURCE_ID}`, detail());
    await waitFor(() => {
      expect(button(quiet.container, 'Draft a procedure from this SOP')).toBeDefined();
    });
    expect(button(quiet.container, 'Draft the update from what changed')).toBeUndefined();
    unmountShell();

    const versionId = uid('pv', '01JPV1');
    const drifted = await mountShell(
      `/sources/${SOURCE_ID}`,
      detail({
        getSource: okResponse({
          ...SOURCE_VIEW,
          snapshots: [
            ...SOURCE_VIEW.snapshots,
            { ...SOURCE_VIEW.snapshots[0], snapshotId: uid('snp', '01JSNP2'), sourceVersion: 4 },
          ],
        }),
        listProcedures: page([
          { ...PROCEDURE, latestPublishedVersionId: versionId, latestPublishedSemver: '1.0.0' },
        ]),
        startProcedureDrafting: okResponse({
          runId: RUN_ID,
          status: 'QUEUED',
          kind: 'PATCH',
          snapshotId: SNAPSHOT_ID,
        }),
        getDraftingRun: okResponse(run({ kind: 'PATCH', baseVersionId: versionId })),
      }),
    );
    await waitFor(() => {
      expect(button(drifted.container, 'Draft the update from what changed')).toBeDefined();
    });
    await click(button(drifted.container, 'Draft the update from what changed'));
    await waitFor(() => {
      expect(named(drifted.requests, 'startProcedureDrafting')).toHaveLength(1);
    });
    expect(bodyOf(named(drifted.requests, 'startProcedureDrafting')[0])?.payload).toMatchObject({
      mode: 'AI',
      baseVersionId: versionId,
    });
  });

  it('creates a procedure first when the library is empty', async () => {
    const { container, requests } = await mountShell(
      `/sources/${SOURCE_ID}`,
      detail({
        listProcedures: page([]),
        createProcedure: okResponse({ procedureId: PROCEDURE_ID, key: 'drafted.x', revision: 1 }),
        startProcedureDrafting: okResponse({
          runId: RUN_ID,
          status: 'QUEUED',
          kind: 'FULL',
          snapshotId: SNAPSHOT_ID,
        }),
        getDraftingRun: okResponse(run()),
      }),
    );
    await waitFor(() => {
      expect(button(container, 'Draft a procedure from this SOP')).toBeDefined();
    });
    await click(button(container, 'Draft a procedure from this SOP'));
    await waitFor(() => {
      expect(named(requests, 'startProcedureDrafting')).toHaveLength(1);
    });
    const [create] = named(requests, 'createProcedure');
    expect(bodyOf(create)?.payload).toMatchObject({ name: 'Supplier Qualification SOP' });
    expect(bodyOf(named(requests, 'startProcedureDrafting')[0])?.payload).toMatchObject({
      procedureId: PROCEDURE_ID,
    });
  });

  it('lists recent runs and opens one', async () => {
    const { container } = await mountShell(
      `/sources/${SOURCE_ID}`,
      detail({ listDraftingRuns: page([summary()]), getDraftingRun: okResponse(run()) }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-runs"]')?.textContent).toContain(
        '2 suggestions to review',
      );
    });
    await click(button(container, 'View'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="coverage"]')).not.toBeNull();
    });
  });
});

describe('drafting run view', () => {
  const open = async (view: unknown, extra = {}) => {
    const mounted = await mountShell(
      `/sources/${SOURCE_ID}`,
      detail({ listDraftingRuns: page([summary()]), getDraftingRun: view, ...extra }),
    );
    await waitFor(() => {
      expect(button(mounted.container, 'View')).toBeDefined();
    });
    await click(button(mounted.container, 'View'));
    return mounted;
  };

  it('shows the stages while running and polls until done', async () => {
    let calls = 0;
    const { container, requests } = await open(() => {
      calls += 1;
      return calls < 2
        ? okResponse(run({ status: 'RUNNING', stage: 'PASS_RULES' }))
        : okResponse(run());
    });
    await waitFor(() => {
      expect(container.querySelector('[data-stage="rules"]')?.getAttribute('data-state')).toBe(
        'turn',
      );
    });
    expect(container.querySelector('[data-stage="reading"]')?.getAttribute('data-state')).toBe(
      'done',
    );
    expect(container.textContent).toContain('Checking citations');
    await waitFor(() => {
      expect(container.querySelector('[data-testid="summary"]')).not.toBeNull();
    }, 4_000);
    expect(named(requests, 'getDraftingRun').length).toBeGreaterThanOrEqual(2);
  });

  it('names the repair round', async () => {
    const { container } = await open(
      okResponse(
        run({
          status: 'RUNNING',
          stage: 'REPAIRING',
          counts: { items: 5, groundingFailures: 0, repairRounds: 2, providerCalls: 3 },
        }),
      ),
    );
    await waitFor(() => {
      expect(container.textContent).toContain('Repairing compile errors, round 2');
    });
  });

  it('shows coverage, grouped review items, diagnostics and the draft link', async () => {
    const { container } = await open(okResponse(run()));
    await waitFor(() => {
      expect(container.querySelector('[data-testid="coverage"]')).not.toBeNull();
    });
    const coverage = container.querySelector('[data-testid="coverage"]');
    expect(coverage?.textContent).toContain('1 of 2 rule clauses covered');
    expect(coverage?.textContent).toContain('SQ-4.5');
    const groups = [...container.querySelectorAll('.pos-draft__group')].map((g) =>
      g.getAttribute('data-kind'),
    );
    expect(groups).toEqual(['UNBOUND_ROLE', 'AMBIGUITY']);
    expect(container.textContent).toContain('Roles that need a role mapping');
    expect(container.textContent).toContain('Must fix');
    expect(container.querySelector('[data-testid="diagnostics"]')?.textContent).toContain(
      'A step needs an actor.',
    );
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Open the draft',
    );
    expect(link?.getAttribute('href')).toBe(`/procedures/${PROCEDURE_ID}/drafts/${DRAFT_ID}`);
  });

  it.each([
    ['AI_NOT_CONFIGURED', "AI isn't set up on this server, so this is a plain skeleton."],
    ['DAILY_CAP_REACHED', "Today's AI limit is reached, so this is a plain skeleton."],
    ['OUTPUT_REJECTED', "The model's answers didn't pass our checks, so this is a plain skeleton."],
  ])('says plainly why a skeleton was made: %s', async (reason, text) => {
    const { container } = await open(okResponse(run({ mode: 'SKELETON', fallbackReason: reason })));
    await waitFor(() => {
      expect(container.querySelector('[data-testid="fallback"]')?.textContent).toBe(text);
    });
  });

  it('says a failed run failed', async () => {
    const { container } = await open(
      okResponse(
        run({
          status: 'FAILED',
          stage: 'SAVING',
          draftId: null,
          error: { code: 'INTERNAL', reason: 'Saving failed.' },
        }),
      ),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="run-failed"]')?.textContent).toContain(
        'The drafting run failed',
      );
    });
  });
});

describe('draft banner', () => {
  const versions = okResponse({ items: [VERSION_DRAFT] });
  it('shows where a drafted version came from', async () => {
    const { container } = await mountShell(
      `/procedures/${PROCEDURE_ID}`,
      baseRoutes({
        getProcedure: okResponse(PROCEDURE),
        listProcedureVersions: versions,
        listSources: page([SOURCE_SUMMARY]),
        listDraftingRuns: page([summary()]),
      }),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-testid="drafted-banner"]')?.textContent).toContain(
        'Drafted with AI from Supplier Qualification SOP · 2 suggestions to review',
      );
    });
  });

  it('shows nothing for a draft written by hand', async () => {
    const { container } = await mountShell(
      `/procedures/${PROCEDURE_ID}`,
      baseRoutes({
        getProcedure: okResponse(PROCEDURE),
        listProcedureVersions: versions,
        listSources: page([SOURCE_SUMMARY]),
        listDraftingRuns: page([summary({ draftId: uid('drf', 'OTHER') })]),
      }),
    );
    await waitFor(() => {
      expect(container.querySelector('.pos-vtl__item')).not.toBeNull();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(container.querySelector('[data-testid="drafted-banner"]')).toBeNull();
  });
});
