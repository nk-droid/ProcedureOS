/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  bodyOf,
  baseRoutes,
  main,
  mountShell,
  named,
  page,
  unmountShell,
} from '../../__tests__/harness.js';
import {
  COMPILATION_ID,
  IR,
  PROCEDURE,
  SUMMARY_BASE,
  VERSION_DRAFT,
} from '../../__tests__/procedureData.js';
import {
  CLAUSES,
  SNAPSHOT_ID,
  UNNUMBERED,
  SOURCE_ID,
  SOURCE_SUMMARY,
  SOURCE_VIEW,
} from './data.js';

afterEach(unmountShell);

const detailRoutes = {
  getSource: okResponse(SOURCE_VIEW),
  getSourceClauses: page(CLAUSES),
  listProcedures: page([PROCEDURE]),
  listProcedureVersions: okResponse({ items: [VERSION_DRAFT] }),
  getCompilationResult: okResponse({ ...SUMMARY_BASE, ir: IR }),
};

const ready = (container: HTMLElement) => () => {
  expect(container.querySelector('[data-pos-region="LOADING"]')).toBeNull();
};

describe('Sources list (T08-030)', () => {
  it('lists imported sources with the page version', async () => {
    const { container } = await mountShell(
      '/sources',
      baseRoutes({ listSources: page([SOURCE_SUMMARY]) }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('Supplier Qualification SOP');
    });
    expect(main(container).textContent).toContain('Page version 3');
    const link = [...main(container).querySelectorAll('a')].find(
      (a) => a.textContent === 'Supplier Qualification SOP',
    );
    expect(link?.getAttribute('href')).toBe(`/sources/${SOURCE_ID}`);
  });

  it('shows the empty state with the import form', async () => {
    const { container } = await mountShell('/sources', baseRoutes({ listSources: page([]) }));
    await waitFor(() => {
      expect(main(container).textContent).toContain('No sources yet');
    });
    expect(findField(main(container), 'input[name="source"]')).toBeDefined();
  });

  it('shows the error state when the list fails', async () => {
    const { container } = await mountShell(
      '/sources',
      baseRoutes({ listSources: errResponse('INTERNAL_ERROR') }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-pos-region="ERROR"]')).not.toBeNull();
    });
  });

  it('imports by page ID, then by URL', async () => {
    const result = okResponse({
      sourceId: SOURCE_ID,
      snapshotId: SNAPSHOT_ID,
      sourceVersion: 3,
      alreadyImported: false,
      contentHash: SOURCE_VIEW.snapshots[0]?.contentHash,
      clauseCount: 2,
      warnings: [],
    });
    const { container, requests } = await mountShell(
      '/sources',
      baseRoutes({ listSources: page([]), importSource: result }),
    );
    await waitFor(ready(container));
    const input = findField(main(container), 'input[name="source"]');
    await setFieldValue(input, ' 123456 ');
    await click(buttonNamed(main(container), 'Import page'));
    await waitFor(() => {
      expect(main(container).textContent).toContain('Imported page version 3 with 2 clauses.');
    });
    expect(bodyOf(named(requests, 'importSource')[0])?.payload).toEqual({
      source: { kind: 'CONFLUENCE_PAGE', pageId: '123456' },
    });
    expect(
      [...main(container).querySelectorAll('a')]
        .find((a) => a.textContent === 'Open source')
        ?.getAttribute('href'),
    ).toBe(`/sources/${SOURCE_ID}`);

    await setFieldValue(
      findField(main(container), 'input[name="source"]'),
      'https://example.atlassian.net/wiki/spaces/Q/pages/123456/SOP',
    );
    await click(buttonNamed(main(container), 'Import page'));
    await waitFor(() => {
      expect(named(requests, 'importSource')).toHaveLength(2);
    });
    expect(bodyOf(named(requests, 'importSource')[1])?.payload).toEqual({
      source: {
        kind: 'CONFLUENCE_URL',
        url: 'https://example.atlassian.net/wiki/spaces/Q/pages/123456/SOP',
      },
    });
  });

  it('shows the server refusal and keeps the typed value', async () => {
    const { container } = await mountShell(
      '/sources',
      baseRoutes({ listSources: page([]), importSource: errResponse('FORBIDDEN') }),
    );
    await waitFor(ready(container));
    await setFieldValue(findField(main(container), 'input[name="source"]'), '99');
    await click(buttonNamed(main(container), 'Import page'));
    await waitFor(() => {
      expect(main(container).querySelector('[role="alert"], [data-pos-state]')).not.toBeNull();
    });
    expect(findField(main(container), 'input[name="source"]').value).toBe('99');
  });
});

describe('Source detail with clause provenance (SEQ-02)', () => {
  it('shows SQ-4.5 beside its rule, evidence and role, and the page version', async () => {
    const { container, requests } = await mountShell(
      `/sources/${SOURCE_ID}`,
      baseRoutes(detailRoutes),
    );
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-clause="id:SQ-4.5"] .pos-clause__cites'),
      ).not.toBeNull();
    });
    expect(main(container).querySelector('[data-testid="source-version"]')?.textContent).toBe(
      'Page version 3',
    );
    const card = main(container).querySelector('[data-clause="id:SQ-4.5"]');
    const text = card?.textContent ?? '';
    expect(text).toContain('Open quality risk on this scope');
    expect(text).toContain('Containment record');
    expect(text).toContain('Quality engineer');
    expect(text).toContain('Rule');
    expect(text).toContain('Evidence');
    expect(text).toContain('Role');
    // Clause text is inert: markup in the source is shown as text.
    expect(card?.querySelector('b')).toBeNull();
    expect(text).toContain('<b>Containment</b>');
    // The other clause is not cited.
    expect(main(container).querySelector('[data-clause="id:SQ-4.4"]')?.textContent).toContain(
      'Not cited by this procedure.',
    );
    expect(bodyOf(named(requests, 'getCompilationResult')[0])?.params).toEqual({
      compilationId: COMPILATION_ID,
      include: ['ir'],
    });
  });

  it('names unnumbered paragraphs and cited elements in words', async () => {
    const target = (kind: string, id: string, pointer: string) => ({ kind, id, pointer });
    const entry = (t: object) => ({
      target: t,
      clauses: [{ anchor: 'h:_/p2~388badbf', snapshotId: null }],
      grounding: 'AUTHOR',
    });
    const ir = {
      ...IR,
      provenance: [
        entry(target('other', '/roles/complianceReviewer', '/roles/complianceReviewer')),
        entry(target('other', '/policies/approvalAuthority', '/policies/approvalAuthority')),
        entry(target('other', 'collectSupplierIdentity', '/steps/0')),
        entry(target('rule', 'applicableQualityRisk', '/decisionRules/0')),
      ],
    };
    const { container } = await mountShell(
      `/sources/${SOURCE_ID}`,
      baseRoutes({
        ...detailRoutes,
        getSourceClauses: page([...CLAUSES, UNNUMBERED]),
        getCompilationResult: okResponse({ ...SUMMARY_BASE, ir }),
      }),
    );
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-clause="h:_/p2~388badbf"] .pos-cite'),
      ).not.toBeNull();
    });
    const card = main(container).querySelector('[data-clause="h:_/p2~388badbf"]');
    expect(card?.querySelector('h3')?.textContent).toBe('Paragraph 2');
    expect(card?.querySelector('h3')?.getAttribute('title')).toBe('h:_/p2~388badbf');
    const chips = [...(card?.querySelectorAll('.pos-cite') ?? [])].map((c) => c.textContent);
    expect(chips).toEqual([
      'Rule Open quality risk on this scope',
      'Role Compliance reviewer',
      'Policy Approval authority',
      'Step Collect supplier identity',
    ]);
    expect(card?.querySelector('.pos-cite__id')?.getAttribute('title')).toBe('/decisionRules/0');
  });

  it('can limit the list to cited clauses', async () => {
    const { container } = await mountShell(`/sources/${SOURCE_ID}`, baseRoutes(detailRoutes));
    await waitFor(() => {
      expect(main(container).querySelector('.pos-clause__cites')).not.toBeNull();
    });
    await click(
      main(container).querySelector<HTMLInputElement>('input[type="checkbox"]') ?? undefined,
    );
    expect(main(container).querySelector('[data-clause="id:SQ-4.4"]')).toBeNull();
    expect(main(container).querySelector('[data-clause="id:SQ-4.5"]')).not.toBeNull();
  });

  it('still shows the clauses when no compiled procedure exists', async () => {
    const { container } = await mountShell(
      `/sources/${SOURCE_ID}`,
      baseRoutes({ ...detailRoutes, listProcedures: page([]) }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('No compiled procedure to compare with yet');
    });
    expect(main(container).querySelector('[data-clause="id:SQ-4.5"]')).not.toBeNull();
    expect(main(container).querySelector('.pos-clause__cites')).toBeNull();
  });

  it('says so when the version query is not served, and keeps the clauses', async () => {
    const { container } = await mountShell(
      `/sources/${SOURCE_ID}`,
      baseRoutes({ ...detailRoutes, listProcedureVersions: errResponse('NOT_FOUND') }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('could not be read');
    });
    expect(main(container).querySelector('[data-clause="id:SQ-4.4"]')).not.toBeNull();
  });

  it('shows not available for a restricted source', async () => {
    const { container } = await mountShell(
      `/sources/${SOURCE_ID}`,
      baseRoutes({ getSource: okResponse({ id: SOURCE_ID, restricted: true }) }),
    );
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-pos-state="NOT_AVAILABLE"], [data-pos-region]'),
      ).not.toBeNull();
    });
    expect(main(container).textContent).not.toContain('Supplier Qualification SOP');
  });
});
