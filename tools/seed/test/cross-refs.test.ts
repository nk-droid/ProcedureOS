import { describe, expect, it } from 'vitest';
import { REGISTRY_PATH, repoRoot } from '../src/paths.js';
import { validateContent, type ContentFiles } from '../src/validate/index.js';
import { loadContentFiles } from '../src/validate/load.js';

const files = loadContentFiles(repoRoot);
const withFile = (path: string, text: string): ContentFiles => new Map([...files, [path, text]]);
const codes = (f: ContentFiles): string[] => validateContent(f).map((i) => `${i.code} ${i.file}`);

describe('cross-reference validation (T19-012)', () => {
  it('the committed content is clean', () => {
    expect(validateContent(files)).toEqual([]);
  });

  it('a typo (SUP-ACME-SITE-1) in any fixture fails validation', () => {
    // The registry declares the ID; every other file that uses it is a fixture.
    const carriers: [string, string][] = [
      ...[...files].filter(([p, t]) => p !== REGISTRY_PATH && t.includes('SUP-ACME-SITE-01')),
      ['fixtures/manufacturing/synthetic-carrier.yaml', 'supplierSiteId: SUP-ACME-SITE-01\n'],
    ];
    for (const [path, text] of carriers) {
      const issues = validateContent(
        withFile(path, text.replace('SUP-ACME-SITE-01', 'SUP-ACME-SITE-1')),
      );
      expect(issues.map((i) => `${i.code} ${i.file} ${i.message}`)).toContain(
        `UNDECLARED_IDENTIFIER ${path} SUP-ACME-SITE-1 is not declared in identifiers.yaml`,
      );
    }
  });

  it('finds identifiers inside Confluence storage XML and CSV cells', () => {
    const xml = '<h3>SQ-4.9 Unknown clause</h3><p>See <strong>NCR-999</strong>.</p>';
    expect(codes(withFile('fixtures/manufacturing/x.storage.xml', xml))).toEqual([
      'UNDECLARED_IDENTIFIER fixtures/manufacturing/x.storage.xml',
      'UNDECLARED_IDENTIFIER fixtures/manufacturing/x.storage.xml',
    ]);
    expect(codes(withFile('fixtures/manufacturing/x.csv', '"QR-101",QR-1010\n'))).toEqual([
      'UNDECLARED_IDENTIFIER fixtures/manufacturing/x.csv',
    ]);
  });

  it('reports identifiers written in the wrong case, but not namespaced labels', () => {
    const text = 'site: Sup-Acme-Site-01\nother: SUP-Acme-SITE-01\nlabel: pos-fx-ncr-204\n';
    const issues = validateContent(withFile('fixtures/manufacturing/x.yaml', text));
    expect(issues.map((i) => `${i.code}:${String(i.line)}`)).toEqual([
      'IDENTIFIER_CASE_MISMATCH:2',
      'IDENTIFIER_CASE_MISMATCH:1',
    ]);
  });

  it('accepts sentence punctuation and declared fixture variants', () => {
    const text = 'Clauses SQ-4.5, SQ-4.3.1. Fixture F-UNKNOWN/STALE; QR-100…QR-105 (BRK-17).';
    expect(validateContent(withFile('docs/DEMO-FIXTURES.md', text))).toEqual([]);
  });

  it('reports files listed in the fixture set that do not exist', () => {
    const set = files.get('fixtures/manufacturing/fixture-set.yaml')!;
    const broken = withFile(
      'fixtures/manufacturing/fixture-set.yaml',
      set.replace('identifiers: identifiers.yaml', 'identifiers: missing.yaml'),
    );
    expect(codes(broken)).toContain('FILE_MISSING fixtures/manufacturing/fixture-set.yaml');
  });
});
