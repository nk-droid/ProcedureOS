/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click } from '../../../test/input.js';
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
import { IR, PROCEDURE, SUMMARY_BASE, VERSION_DRAFT } from '../../__tests__/procedureData.js';
import { CLAUSES, SNAPSHOT_ID, SOURCE_ID, SOURCE_SUMMARY, SOURCE_VIEW } from './data.js';

afterEach(unmountShell);

const NEW_SNAPSHOT_ID = uid('snp', '01JSNP2');
const SYNC = {
  sourceId: SOURCE_ID,
  status: 'HEALTHY',
  freshness: 'CURRENT',
  latestKnownVersion: 3,
  lastImportedVersion: 3,
  nextCheckAt: SOURCE_VIEW.updatedAt,
  checkIntervalSeconds: 900,
  detectionModel: 'EVENTUAL',
  maxExpectedEventDelaySeconds: 180,
};
const OLD_SNAPSHOT = SOURCE_VIEW.snapshots[0];

/** The source as the server shows it at each step of the story. */
const VIEWS = {
  imported: { ...SOURCE_VIEW, sync: SYNC },
  detected: { ...SOURCE_VIEW, sync: { ...SYNC, latestKnownVersion: 4 } },
  reimported: {
    ...SOURCE_VIEW,
    latestImportedVersion: 4,
    sync: { ...SYNC, latestKnownVersion: 4, lastImportedVersion: 4 },
    snapshots: [{ ...OLD_SNAPSHOT, snapshotId: NEW_SNAPSHOT_ID, sourceVersion: 4 }, OLD_SNAPSHOT],
  },
};

const DIFF = {
  advisory: true,
  fromSnapshotId: SNAPSHOT_ID,
  toSnapshotId: NEW_SNAPSHOT_ID,
  fromVersion: 3,
  toVersion: 4,
  summary: { UNCHANGED: 1, EDITORIAL: 0, MODIFIED: 1, ADDED: 1, REMOVED: 0 },
  entries: [
    {
      kind: 'MODIFIED',
      fromClauseId: uid('cls', '01JCLS2'),
      toClauseIds: [uid('cls', '01JCLS5')],
      fromAnchor: 'id:SQ-4.5',
      toAnchor: 'id:SQ-4.5',
      lineageKey: 'id:SQ-4.5',
      similarity: 0.8,
      textChange: 'WORDING',
    },
    {
      kind: 'ADDED',
      toClauseIds: [uid('cls', '01JCLS6')],
      toAnchor: 'id:SQ-3.3',
      lineageKey: 'id:SQ-3.3',
    },
  ],
};

const NEW_CLAUSES = [
  ...CLAUSES.map((clause) => ({ ...clause, snapshotId: NEW_SNAPSHOT_ID })),
  {
    ...CLAUSES[0],
    clauseId: uid('cls', '01JCLS6'),
    snapshotId: NEW_SNAPSHOT_ID,
    anchor: 'id:SQ-3.3',
    explicitClauseId: 'SQ-3.3',
    text: 'A first article inspection is required before supply.',
  },
];

const REFRESHED = {
  sourceId: SOURCE_ID,
  latestKnownVersion: 4,
  lastImportedVersion: 3,
  detected: true,
  lastSuccessfulCheckAt: SOURCE_VIEW.updatedAt,
  detectionModel: 'EVENTUAL',
};

function story(stage: () => keyof typeof VIEWS) {
  return baseRoutes({
    listSources: page([SOURCE_SUMMARY]),
    getSource: () => okResponse(VIEWS[stage()]),
    diffSourceSnapshots: okResponse(DIFF),
    getSourceClauses: (call) => page(call % 2 === 1 ? CLAUSES : NEW_CLAUSES),
    listProcedures: page([PROCEDURE]),
    listProcedureVersions: okResponse({ items: [VERSION_DRAFT] }),
    getCompilationResult: okResponse({ ...SUMMARY_BASE, ir: IR }),
  });
}

describe('Sources: what changed on Confluence (T04-016, T04-020)', () => {
  it('checks for changes, imports the newer version, then shows the diff and the affected versions', async () => {
    let stage: keyof typeof VIEWS = 'imported';
    const routes = {
      ...story(() => stage),
      refreshSource: (call: number) => {
        stage = call === 1 ? 'detected' : 'reimported';
        return okResponse(
          call === 1
            ? REFRESHED
            : { ...REFRESHED, lastImportedVersion: 4, snapshotId: NEW_SNAPSHOT_ID },
        );
      },
    };
    const { container, requests } = await mountShell('/sources', routes);
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="source-sync"]')?.textContent).toContain(
        'The last import is page version 3',
      );
    });
    expect(main(container).querySelector('[data-testid="source-diff"]')).toBeNull();

    await click(buttonNamed(main(container), 'Check for changes'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="source-sync"]')?.textContent).toContain(
        'Confluence is at page version 4. The last import is version 3.',
      );
    });
    expect(bodyOf(named(requests, 'refreshSource')[0])?.payload).toEqual({
      sourceId: SOURCE_ID,
      mode: 'CHECK_ONLY',
    });
    expect(named(requests, 'importSource')).toHaveLength(0);

    await click(buttonNamed(main(container), 'Import version 4'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="source-diff"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'refreshSource')[1])?.payload).toEqual({
      sourceId: SOURCE_ID,
      mode: 'CHECK_AND_IMPORT',
    });
    expect(bodyOf(named(requests, 'diffSourceSnapshots')[0])?.params).toEqual({
      fromSnapshotId: SNAPSHOT_ID,
      toSnapshotId: NEW_SNAPSHOT_ID,
    });

    const diff = main(container).querySelector('[data-testid="source-diff"]');
    expect(diff?.textContent).toContain('What changed from page version 3 to version 4');
    expect(diff?.querySelector('[data-kind="ADDED"]')?.textContent).toContain('SQ-3.3');
    await waitFor(() => {
      expect(diff?.querySelector('[data-kind="ADDED"]')?.textContent).toContain(
        'A first article inspection is required before supply.',
      );
    });
    expect(diff?.querySelector('[data-kind="MODIFIED"]')?.textContent).toContain('Changed');
    // The counts read as lozenges; a kind left out of the summary counts as zero.
    expect(diff?.querySelector('[data-testid="source-diff-counts"]')?.textContent).toBe(
      'Added 1Changed 11 clause unchanged',
    );

    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="affected-clauses"]')?.textContent).toBe(
        'CitesSQ-4.5',
      );
    });
    const affected = main(container).querySelector('[data-testid="affected-versions"]');
    const item = affected?.querySelector('[data-version="1.0.0"]');
    expect(item?.textContent).toContain('Scoped supplier qualification');
    expect(item?.textContent).toContain('Version 1.0.0');
    expect(item?.querySelector('a')?.getAttribute('href')).toBe(`/procedures/${PROCEDURE.id}`);
    expect(affected?.textContent).toContain('1 added clause is not cited by any procedure version');
  });

  it('says the page is up to date when nothing is newer', async () => {
    const routes = {
      ...story(() => 'imported'),
      refreshSource: okResponse({ ...REFRESHED, latestKnownVersion: 3, detected: false }),
    };
    const { container } = await mountShell('/sources', routes);
    await waitFor(() => {
      expect(buttonNamed(main(container), 'Check for changes')).toBeDefined();
    });
    await click(buttonNamed(main(container), 'Check for changes'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="source-sync"]')?.textContent).toContain(
        'page version 3 is the newest version on Confluence',
      );
    });
    expect(main(container).textContent).not.toContain('Import version');
  });

  it('shows the refusal as a sentence when the page cannot be read', async () => {
    const routes = {
      ...story(() => 'imported'),
      refreshSource: errResponse('SOURCE_ACCESS_DENIED'),
    };
    const { container } = await mountShell('/sources', routes);
    await waitFor(() => {
      expect(buttonNamed(main(container), 'Check for changes')).toBeDefined();
    });
    await click(buttonNamed(main(container), 'Check for changes'));
    await waitFor(() => {
      expect(main(container).querySelector('[role="alert"], [data-pos-state]')).not.toBeNull();
    });
  });

  it('says no procedure cites a changed clause when none does', async () => {
    const routes = {
      ...story(() => 'reimported'),
      diffSourceSnapshots: okResponse({
        ...DIFF,
        summary: { UNCHANGED: 2, ADDED: 1 },
        entries: [DIFF.entries[1]],
      }),
    };
    const { container } = await mountShell('/sources', routes);
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="affected-versions"]')?.textContent,
      ).toContain('No procedure version cites a changed or removed clause.');
    });
  });
});
