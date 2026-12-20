/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  NOW,
  baseRoutes,
  main,
  mountShell,
  named,
  page,
  uid,
  unmountShell,
} from '../../__tests__/harness.js';
import { capabilities } from '../../admin/__tests__/data.js';
import { IR, PROCEDURE, SUMMARY_BASE, VERSION_DRAFT } from '../../__tests__/procedureData.js';
import { RUN_ID, runView } from '../../executions/__tests__/data.js';
import { CLAUSES, SNAPSHOT_ID, SOURCE_ID, SOURCE_SUMMARY, SOURCE_VIEW } from './data.js';

afterEach(unmountShell);

const NEWEST = uid('snp', '01JSNP2');
const LATER = '2026-12-17T10:00:00.000Z';
const AFTER = '2026-12-18T10:00:00.000Z';
const [FIRST] = SOURCE_VIEW.snapshots;
const TWICE = {
  ...SOURCE_VIEW,
  latestImportedVersion: 4,
  snapshots: [
    { ...FIRST, snapshotId: NEWEST, sourceVersion: 4, retrievedAt: LATER },
    { ...FIRST, retrievedAt: '2026-12-15T10:00:00.000Z' },
  ],
};
const DIFF = {
  advisory: true,
  fromSnapshotId: SNAPSHOT_ID,
  toSnapshotId: NEWEST,
  fromVersion: 3,
  toVersion: 4,
  summary: { UNCHANGED: 1, MODIFIED: 1, ADDED: 1 },
  entries: [
    {
      kind: 'MODIFIED',
      toClauseIds: [],
      fromAnchor: 'id:SQ-4.5',
      toAnchor: 'id:SQ-4.5',
      lineageKey: 'a',
    },
    { kind: 'ADDED', toClauseIds: [], toAnchor: 'id:SQ-3.3', lineageKey: 'b' },
  ],
};
const PUBLISHED = { ...VERSION_DRAFT, state: 'PUBLISHED' };

const routes = (extra = {}) =>
  baseRoutes({
    listSources: page([SOURCE_SUMMARY]),
    getSource: okResponse(TWICE),
    listProcedures: page([PROCEDURE]),
    listProcedureVersions: okResponse({ items: [PUBLISHED] }),
    getCompilationResult: okResponse({ ...SUMMARY_BASE, ir: IR }),
    diffSourceSnapshots: okResponse(DIFF),
    getSourceClauses: page(CLAUSES),
    getExecution: okResponse(runView()),
    getDecisionExplanation: errResponse('NOT_FOUND'),
    listExecutions: page([
      {
        runId: RUN_ID,
        procedure: runView().procedure,
        state: 'RUNNING',
        blockReasonCodes: [],
        dataOrigin: 'LIVE',
        updatedAt: NOW,
      },
    ]),
    ...extra,
  });
const AUTHOR_CAPS = capabilities({
  'execution.read': 'ALLOWED',
  'procedure.read': 'ALLOWED',
  'procedure.author': 'ALLOWED',
});
const path = `/executions/${RUN_ID}`;
const notice = (container: HTMLElement, where: 'run' | 'overview') =>
  main(container).querySelector(`[data-testid="${where}-sop-change"]`);

describe('A run that follows an older SOP', () => {
  it('names the clauses the run does not follow and leads to the comparison and the update', async () => {
    const { container } = await mountShell(path, routes({ getMyCapabilities: AUTHOR_CAPS }));
    await waitFor(() => {
      expect(notice(container, 'run')?.textContent).toContain('Draft the update');
    });
    const text = notice(container, 'run')?.textContent ?? '';
    expect(text).toContain('this run follows the older one');
    expect(text).toContain('procedure version 1.0.0, written from page version 3');
    expect(text).toContain('page version 4');
    expect(text).toContain('New: SQ-3.3');
    expect(text).toContain('Changed: SQ-4.5');
    expect(text).toContain('No updated procedure has been published yet');
    const links = [...(notice(container, 'run')?.querySelectorAll('a') ?? [])].map((a) => [
      a.textContent,
      a.getAttribute('href'),
    ]);
    expect(links).toEqual([
      ['See what changed', '/sources'],
      ['Draft the update', `/sources/${SOURCE_ID}`],
    ]);
  });

  it('points to the updated version once one is published', async () => {
    const updated = {
      ...PUBLISHED,
      versionId: uid('pv', '01JPV2'),
      semver: '1.1.0',
      createdAt: AFTER,
    };
    const { container } = await mountShell(
      path,
      routes({ listProcedureVersions: okResponse({ items: [updated, PUBLISHED] }) }),
    );
    await waitFor(() => {
      expect(notice(container, 'run')?.textContent).toContain('version 1.1.0 was published after');
    });
    expect(notice(container, 'run')?.textContent).not.toContain('Draft the update');
  });

  it('says nothing for a version written after the change, or for a run that has ended', async () => {
    const current = await mountShell(
      path,
      routes({
        listProcedureVersions: okResponse({ items: [{ ...PUBLISHED, createdAt: AFTER }] }),
      }),
    );
    await waitFor(() => {
      expect(named(current.requests, 'getCompilationResult')).toHaveLength(1);
    });
    expect(notice(current.container, 'run')).toBeNull();
    expect(named(current.requests, 'diffSourceSnapshots')).toHaveLength(0);
    unmountShell();
    const ended = await mountShell(
      path,
      routes({
        getExecution: okResponse(
          runView({ state: 'COMPLETED', terminal: { outcome: 'COMPLETED', at: NOW } }),
        ),
      }),
    );
    await waitFor(() => {
      expect(main(ended.container).textContent).toContain('1.0.0');
    });
    expect(named(ended.requests, 'getSource')).toHaveLength(0);
  });

  it('reads no procedure while the source was imported only once', async () => {
    const { requests } = await mountShell(path, routes({ getSource: okResponse(SOURCE_VIEW) }));
    await waitFor(() => {
      expect(named(requests, 'getSource')).toHaveLength(1);
    });
    expect(named(requests, 'listProcedureVersions')).toHaveLength(0);
  });

  it('lists the runs in progress on Overview', async () => {
    const { container } = await mountShell('/overview', routes());
    await waitFor(() => {
      expect(notice(container, 'overview')?.textContent).toContain('1 run follows the older one');
    });
    expect(
      notice(container, 'overview')?.querySelector(`a[href="/executions/${RUN_ID}"]`),
    ).not.toBeNull();
  });
});
