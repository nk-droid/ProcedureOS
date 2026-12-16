import { describe, expect, it } from 'vitest';
import { compileClauseIdPattern } from '../domain/segment/clause-id.js';
import type { ConfluencePageContent } from '../ports/confluence-source.port.js';
import { buildSnapshot } from './snapshot-builder.js';

/**
 * The demo SOP is authored as storage XML (`fixtures/manufacturing/sources/confluence/sop-sq-001`,
 * plain `<h3>SQ-4.5 title</h3>` headings, no anchor macros) and pasted into Confluence. The import
 * asks Confluence for `atlas_doc_format` (`representation: 'ADF'`; the gateway sends
 * `body-format=atlas_doc_format`), and Confluence converts storage to ADF on read. This is that
 * conversion by hand for a few clauses of v1.0: headings stay headings, an info macro becomes a
 * panel, a table stays a table.
 * [VERIFY: SPK-03 Q10] the live conversion has not been recorded.
 */
const text = (value: string) => ({ type: 'text', text: value });
const heading = (level: number, value: string) => ({
  type: 'heading',
  attrs: { level },
  content: [text(value)],
});
const paragraph = (value: string) => ({ type: 'paragraph', content: [text(value)] });
const cell = (type: 'tableHeader' | 'tableCell', value: string) => ({
  type,
  attrs: {},
  content: [paragraph(value)],
});

const ADF = {
  version: 1,
  type: 'doc',
  content: [
    {
      type: 'panel',
      attrs: { panelType: 'info' },
      content: [paragraph('SYNTHETIC — Northstar demo')],
    },
    heading(2, 'Section 2 — Roles and independence'),
    heading(3, 'SQ-2.1 Roles'),
    paragraph('The following roles take part in a supplier qualification.'),
    {
      type: 'table',
      attrs: { isNumberColumnEnabled: false, layout: 'default' },
      content: [
        {
          type: 'tableRow',
          content: [cell('tableHeader', 'Role'), cell('tableHeader', 'Responsibility')],
        },
        {
          type: 'tableRow',
          content: [
            cell('tableCell', 'Procurement Requester'),
            cell('tableCell', 'Raises the request'),
          ],
        },
      ],
    },
    heading(2, 'Section 4 — Findings'),
    heading(3, 'SQ-4.4 Critical non-waivable findings'),
    paragraph(
      'An applicable finding classified as critical and non-waivable holds the qualification.',
    ),
    heading(3, 'SQ-4.5 Open findings or unverified effectiveness require enhanced review'),
    paragraph(
      'If an applicable finding is not closed, the qualification must follow enhanced review. Only a restricted qualification may then be granted.',
    ),
    heading(3, 'SQ-4.6 Jira status is not effectiveness'),
    paragraph(
      'Moving an issue to Done in Jira does not show that the corrective action was effective.',
    ),
  ],
};

const page = (body: unknown): ConfluencePageContent =>
  ({
    pageId: '1',
    spaceId: '2',
    version: 1,
    status: 'CURRENT',
    title: 'SOP-SQ-001',
    webPath: '/spaces/X/pages/1',
    representation: 'ADF',
    body: new TextEncoder().encode(JSON.stringify(body)),
  }) as unknown as ConfluencePageContent;

describe('a storage-authored SOP read back as ADF', () => {
  it('imports with plain "SQ-n.n" heading ids, including SQ-4.5', () => {
    const compiled = compileClauseIdPattern();
    if (!compiled.ok) throw new Error('default pattern must compile');
    const built = buildSnapshot(page(ADF), compiled.matcher);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const ids = built.snapshot.clauses.map((c) => c.explicitClauseId);
    expect(ids).toEqual(expect.arrayContaining(['SQ-2.1', 'SQ-4.4', 'SQ-4.5', 'SQ-4.6']));
    const clause = built.snapshot.clauses.find((c) => c.explicitClauseId === 'SQ-4.5');
    expect(clause?.text).toContain('restricted qualification');
    // The restricted-qualification rule is operative language, so it is a requirement candidate.
    expect(clause?.operativeHint).not.toBe('NONE');
  });
});
