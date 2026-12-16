import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { repoRoot } from '../src/paths.js';
import { ClauseMap, clauseChanges, clauseTexts } from '../src/validate/clause-map.js';
import { validateContent, type ContentFiles } from '../src/validate/index.js';
import { loadContentFiles } from '../src/validate/load.js';
import { storageBlocks, wellFormednessErrors } from '../src/validate/storage.js';

const DIR = 'fixtures/manufacturing/sources/confluence/sop-sq-001';
const XML = `${DIR}/v1.0.storage.xml`;
const MAP = `${DIR}/clause-map.v1.0.yaml`;
const files = loadContentFiles(repoRoot);
const xml = files.get(XML)!;
const map = ClauseMap.parse(parse(files.get(MAP)!));
const entry = (id: string) => map.clauses.find((c) => c.clause === id)!;
const issuesWith = (path: string, edit: (t: string) => string): string[] =>
  validateContent(new Map([...files, [path, edit(files.get(path)!)]]) as ContentFiles).map(
    (i) => i.message,
  );

/** Clause references of the rules, obligations (design §5.3) and evidence contracts (§3.4.4). */
const REFERENCES: Record<string, string[]> = {
  unresolvedContext: ['SQ-4.2'],
  otherwise: ['SQ-4.2'],
  nonWaivableQualityBlock: ['SQ-4.4'],
  applicableQualityRisk: ['SQ-4.5', 'SQ-4.6'],
  verifiedOrdinaryContext: ['SQ-6.4'],
  supplierIdentity: ['SQ-3.1'],
  financeApproval: ['SQ-6.1'],
  containment: ['SQ-5.1'],
  independentQuality: ['SQ-5.2'],
  complianceReview: ['SQ-5.2'],
  restrictedDisposition: ['SQ-5.3'],
  effectivenessFollowUp: ['SQ-5.4'],
  'evidence:supplier-identity@1.0.0': ['SQ-3.1', 'SQ-3.2'],
  'evidence:scoped-containment@1.0.0': ['SQ-5.1'],
  'evidence:quality-review@1.0.0': ['SQ-5.2'],
  'evidence:compliance-review@1.0.0': ['SQ-5.2'],
  'evidence:restricted-disposition@1.0.0': ['SQ-5.3', 'SQ-5.4'],
  'evidence:capa-effectiveness@1.0.0': ['SQ-5.4'],
};

describe('SOP-SQ-001 v1.0 and its clause map (T19-013)', () => {
  it('the page and the map validate', () => {
    expect(wellFormednessErrors(xml)).toEqual([]);
    expect(validateContent(files)).toEqual([]);
  });

  it('every rule, obligation and evidence clause reference resolves in the clause map', () => {
    for (const [element, clauses] of Object.entries(REFERENCES))
      for (const clause of clauses) {
        const e = entry(clause);
        const mapped = element.includes(':')
          ? (e.artifacts ?? []).includes(element)
          : e.targets.some((t) => t.elementKey === element);
        expect(`${element} -> ${clause}: ${String(mapped)}`).toBe(`${element} -> ${clause}: true`);
      }
  });

  it('S04 convention: explicit IDs open heading clauses whose anchors are id:<ID>', () => {
    const ids = storageBlocks(xml)
      .filter((b) => b.explicitId !== null)
      .map((b) => `${b.kind}:${b.explicitId!}`);
    expect(ids).toEqual(map.clauses.map((c) => `HEADING:${c.clause}`));
    expect(map.clauses.every((c) => c.anchor === `id:${c.clause}`)).toBe(true);
  });

  it('carries the demo beats: SQ-4.5 rule/evidence/role and the planted SQ-4.3 ambiguity', () => {
    expect(entry('SQ-4.5').targets.map((t) => `${t.kind}:${t.elementKey}`)).toEqual([
      'RULE:applicableQualityRisk',
      'CONTEXT_FACT:qualityContext',
      'OBLIGATION:containment',
      'ROLE:qualityReviewer',
    ]);
    expect(entry('SQ-4.3')).toMatchObject({ initialStatus: 'UNRESOLVED', status: 'MAPPED_RULE' });
    expect(xml).toContain(
      '<p>Findings for the supplier must be considered before qualification.</p>',
    );
  });

  it('page states that 120 s and 7 days are synthetic sample policy', () => {
    expect(
      issuesWith(XML, (t) => t.replace('synthetic sample policy values', 'policy values')),
    ).toContain(
      'v1.0.storage.xml: no banner stating that 120 seconds and 7 days are synthetic sample policy',
    );
  });

  it('rejects an ID that S04 would not see in a heading, or one that opens a paragraph', () => {
    expect(issuesWith(XML, (t) => t.replace('<h3>SQ-1.2 ', '<h3>[SQ-1.2] ')).join('\n')).toMatch(
      /clause order differs/,
    );
    expect(
      issuesWith(XML, (t) => t.replace('<p>Finance approval', '<p>SQ-6.1 Finance approval')),
    ).toContain('v1.0.storage.xml: PARAGRAPH starts with clause ID SQ-6.1; use a heading');
  });

  it('enforces S04-DR-061 ledger validity and informative derived clauses', () => {
    const messages = issuesWith(MAP, (t) =>
      t.replace(
        '- { kind: RULE, elementKey: verifiedOrdinaryContext, pdlPath: /decisionRules/rules/3 }',
        '- { kind: NODE, elementKey: endQualified }',
      ),
    );
    expect(messages).toContain('SQ-6.4: MAPPED_RULE needs a RULE target');
    const derived = issuesWith(XML, (t) =>
      t.replace('Owner: Supplier Quality,', 'Owner: Supplier Quality must approve,'),
    ).join('\n');
    expect(derived).toMatch(
      /"Owner: Supplier Quality must approve.*" has operative keywords: must, approve/,
    );
  });

  it('reports malformed storage format and normalizes invisible characters', () => {
    expect(wellFormednessErrors('<p>a &nbsp; <b>b</p>')).toEqual([
      'unexpected </p> at offset 16',
      'unclosed <p>',
      'undefined entity at offset 5',
    ]);
    const [block] = storageBlocks('<h3>SQ-4.5\u00A0Open\u200B findings</h3>');
    expect(block).toMatchObject({ explicitId: 'SQ-4.5', text: 'SQ-4.5 Open findings' });
  });
});

describe('SOP-SQ-001 v1.1 against v1.0 (T19-014)', () => {
  const XML11 = `${DIR}/v1.1.storage.xml`;
  const MAP11 = `${DIR}/clause-map.v1.1.yaml`;
  const changes = clauseChanges(
    clauseTexts(storageBlocks(xml)),
    clauseTexts(storageBlocks(files.get(XML11)!)),
  );

  it('changes exactly SQ-3.3 and SQ-7.3 (added) and SQ-1.1 (editorial)', () => {
    const changed = [...changes].filter(([, kind]) => kind !== 'UNCHANGED');
    expect(changed).toEqual([
      ['SQ-1.1', 'EDITORIAL'],
      ['SQ-3.3', 'ADDED'],
      ['SQ-7.3', 'ADDED'],
    ]);
    const map11 = ClauseMap.parse(parse(files.get(MAP11)!));
    expect(map11.clauses.map((c) => [c.clause, c.change])).toEqual(
      [...changes].map(([id, kind]) => [id, kind]),
    );
  });

  it('flags a wrong declared change, a removed clause and a substantive edit', () => {
    expect(
      issuesWith(MAP11, (t) => t.replace('change: EDITORIAL', 'change: UNCHANGED')).join('\n'),
    ).toMatch(/SQ-1\.1: S04 would classify it EDITORIAL, map says UNCHANGED/);
    expect(
      issuesWith(XML11, (t) =>
        t.replace('Findings for the supplier must', 'Findings for the supplier may'),
      ).join('\n'),
    ).toMatch(/SQ-4\.3: S04 would classify it MODIFIED, map says UNCHANGED/);
    expect(clauseChanges(new Map([['SQ-9.9', 'x']]), new Map()).get('SQ-9.9')).toBe('REMOVED');
  });
});
