import { describe, expect, it } from 'vitest';
import { diffClauses } from './diff.js';
import type { DiffClause } from './diff.js';

let n = 0;
function clause(anchor: string, text: string, extra: Partial<DiffClause> = {}): DiffClause {
  n += 1;
  return {
    id: `cls_${String(n)}`,
    seq: n,
    anchor,
    lineageKey: `ln:${anchor}@v1`,
    headingPath: ['SOP'],
    text,
    contentHash: `c:${text}`,
    looseHash: `l:${text.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
    ...extra,
  };
}

describe('diffClauses', () => {
  it('lists an added clause as ADDED and counts the unchanged ones', () => {
    const a = clause('id:SQ-1.1', 'Suppliers must be qualified.');
    const b = clause('id:SQ-1.1', 'Suppliers must be qualified.');
    const added = clause('id:SQ-3.3', 'A first article inspection is required.');
    const result = diffClauses([a], [b, added]);
    expect(result.summary).toMatchObject({ UNCHANGED: 1, ADDED: 1, REMOVED: 0 });
    expect(result.entries).toEqual([
      expect.objectContaining({ kind: 'ADDED', toAnchor: 'id:SQ-3.3', toClauseIds: [added.id] }),
    ]);
  });

  it('classifies a case and punctuation change under the same ID as EDITORIAL', () => {
    const before = clause('id:SQ-1.1', 'Supplier mustbe qualified');
    const after = clause('id:SQ-1.1', 'Supplier mustbe qualified.', {
      looseHash: before.looseHash,
    });
    const [entry] = diffClauses([before], [after]).entries;
    expect(entry).toMatchObject({
      kind: 'EDITORIAL',
      textChange: 'FORMAT_ONLY',
      fromAnchor: 'id:SQ-1.1',
      fromClauseId: before.id,
    });
  });

  it('classifies a reworded clause under the same ID as MODIFIED', () => {
    const [entry] = diffClauses(
      [clause('id:SQ-4.5', 'Quality must approve the restricted disposition.')],
      [clause('id:SQ-4.5', 'Quality and finance must approve the restricted disposition.')],
    ).entries;
    expect(entry).toMatchObject({ kind: 'MODIFIED', textChange: 'WORDING' });
    expect(entry?.similarity).toBeGreaterThan(0.5);
  });

  it('lists a clause that is gone as REMOVED', () => {
    const gone = clause('id:SQ-9.9', 'Retired rule.');
    const result = diffClauses([gone], []);
    expect(result.summary.REMOVED).toBe(1);
    expect(result.entries).toEqual([
      expect.objectContaining({ kind: 'REMOVED', fromAnchor: 'id:SQ-9.9', fromClauseId: gone.id }),
    ]);
  });

  it('pairs reworded clauses without IDs by heading path and wording, not by anchor', () => {
    const before = clause('h:a/p1~aaaa1111', 'Inspect incoming material against the drawing.');
    const after = clause(
      'h:a/p1~bbbb2222',
      'Inspect incoming material against the current drawing.',
    );
    const result = diffClauses([before], [after]);
    expect(result.summary).toMatchObject({ MODIFIED: 1, ADDED: 0, REMOVED: 0 });
  });

  it('keeps unrelated clauses unpaired', () => {
    const result = diffClauses(
      [clause('h:a/p1~1', 'Alpha beta gamma delta.')],
      [clause('h:b/p1~2', 'Totally different words here.', { headingPath: ['Other'] })],
    );
    expect(result.summary).toMatchObject({ ADDED: 1, REMOVED: 1, MODIFIED: 0 });
  });

  it('is empty for identical snapshots', () => {
    const one = clause('id:A', 'Same.');
    const two = clause('id:A', 'Same.');
    const result = diffClauses([one], [two]);
    expect(result.entries).toEqual([]);
    expect(result.summary.UNCHANGED).toBe(1);
  });
});
