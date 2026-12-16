import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileFailureDraft } from '../src/compile-failures.js';
import { repoRoot } from '../src/paths.js';

const V10 = join(
  repoRoot,
  'packages/industry-manufacturing/package/procedures/scoped-supplier-qualification/1.0.0.pdl.yaml',
);

describe('compile-failure drafts (T19-009)', () => {
  it('differs from v1.0.0 by exactly the fixture edit', () => {
    const base = readFileSync(V10, 'utf8').split('\n');
    const draft = compileFailureDraft(repoRoot, 'CF-UNAUTHORIZED-SUCCESS-PATH').split('\n');
    expect(draft).toHaveLength(base.length);
    expect(draft.filter((line, i) => line !== base[i])).toEqual([
      '  - { id: t18, from: collectContainment, to: complianceReview, on: COMPLETED }',
    ]);
  });

  it('refuses a key that is not a compile-failure fixture', () => {
    expect(() => compileFailureDraft(repoRoot, '../identifiers')).toThrow('not a compile-failure');
    expect(() => compileFailureDraft(repoRoot, 'CF-NO-SUCH')).toThrow();
  });
});
