import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * S19-AC-009/011: the Northstar applicability matrix (fixtures/manufacturing/jira/
 * applicability-matrix.yaml) is what the reference finding-applicability rule (QLF-004, design
 * §3.4.2, package/policies/finding-applicability@1.0.0.yaml) yields for the authored records and
 * scopes. The rule is restated here as a test oracle;
 * S05/S13 own the production evaluation and must agree with this matrix.
 */

const fixtures = fileURLToPath(new URL('../../../../fixtures/manufacturing/', import.meta.url));
const read = (path: string): unknown => parse(readFileSync(`${fixtures}${path}`, 'utf8'));

type Scope = { key: string } & Record<Dimension, string>;
type Dimension = 'supplier' | 'supplierSite' | 'component' | 'revision';
const policy = parse(
  readFileSync(
    fileURLToPath(
      new URL('../../package/policies/finding-applicability@1.0.0.yaml', import.meta.url),
    ),
    'utf8',
  ),
) as { dimensions: { dimension: Dimension; findingField: string; mismatchReason: string }[] };
const DIMENSIONS = policy.dimensions.map(
  (d) => [d.dimension, d.findingField, d.mismatchReason] as const,
);

const scopes = (read('identifiers.yaml') as { scopes: Scope[] }).scopes;
const records = readdirSync(`${fixtures}jira/records`).map(
  (f) => read(`jira/records/${f}`) as { fixtureKey: string; fields: Record<string, unknown> },
);
const matrix = (
  read('jira/applicability-matrix.yaml') as {
    matrix: Record<string, Record<string, string>>;
  }
).matrix;

/** Only stable canonical IDs resolve a dimension here; free text stays an unreviewed candidate. */
function applicability(fields: Record<string, unknown>, scope: Scope): string {
  let unresolved = false;
  for (const [dim, field, reason] of DIMENSIONS) {
    const value = fields[field];
    if (typeof value !== 'string') unresolved = true;
    else if (value !== scope[dim]) return `NOT_APPLICABLE/${reason}`;
  }
  return unresolved ? 'UNRESOLVED/IDENTITY_UNRESOLVED' : 'APPLICABLE';
}

describe('finding applicability matrix (T19-016)', () => {
  it('covers every finding record against every scope', () => {
    const findings = records
      .filter(
        (r) => r.fields['recordType'] === 'NCR' || r.fields['recordType'] === 'INCOMING_INSPECTION',
      )
      .map((r) => r.fixtureKey)
      .sort();
    expect(Object.keys(matrix).sort()).toEqual(findings);
    for (const row of Object.values(matrix))
      expect(Object.keys(row)).toEqual(scopes.map((s) => s.key));
  });

  it('S19-AC-009/011: the reference rule reproduces the matrix', () => {
    const actual = Object.fromEntries(
      Object.keys(matrix).map((key) => {
        const fields = records.find((r) => r.fixtureKey === key)!.fields;
        return [key, Object.fromEntries(scopes.map((s) => [s.key, applicability(fields, s)]))];
      }),
    );
    expect(actual).toEqual(matrix);
  });

  it('matches the design §3.6 summary for NCR-204 and NCR-219', () => {
    expect(matrix['NCR-204']).toEqual({
      'SCOPE-A': 'APPLICABLE',
      'SCOPE-B': 'NOT_APPLICABLE/SITE_MISMATCH',
      'SCOPE-C': 'NOT_APPLICABLE/REVISION_MISMATCH',
      'SCOPE-D': 'NOT_APPLICABLE/COMPONENT_MISMATCH',
      'SCOPE-E': 'APPLICABLE',
    });
    expect(new Set(Object.values(matrix['NCR-219']!))).toEqual(
      new Set(['NOT_APPLICABLE/SUPPLIER_MISMATCH']),
    );
    expect(matrix['NCR-226']!['SCOPE-E']).toBe('UNRESOLVED/IDENTITY_UNRESOLVED');
  });
});
