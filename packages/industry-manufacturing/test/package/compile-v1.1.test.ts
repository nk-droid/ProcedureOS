import { describe, expect, it } from 'vitest';
import { compile, semanticDiff, type ProcedureIR } from '@procedureos/compiler';
import {
  procedureText,
  procedureTextV11,
  PUBLICATION_OPTIONS,
  referenceEnvironment,
} from './support/compile-env.js';

/**
 * T19-024 (thin T19-025): v1.1.0 compiles with zero errors and differs from v1.0.0 by the
 * declared change-story deltas (S06-AC-036): a first-article inspection obligation, node and
 * evidence contract, and a new effectivity.
 */

const ACCEPTED = ['INFO IMPORT_INTEGRITY_DEFERRED'];

const v10 = compile({ text: procedureText() }, referenceEnvironment('1.0.0'), PUBLICATION_OPTIONS);
const v11 = compile(
  { text: procedureTextV11() },
  referenceEnvironment('1.1.0'),
  PUBLICATION_OPTIONS,
);

function irOf(out: typeof v10): ProcedureIR {
  if (out.ir === null) throw new Error('no IR');
  return out.ir;
}

describe('reference procedure v1.1.0 (T19-024)', () => {
  it('compiles with zero ERROR diagnostics and only the accepted ones', () => {
    expect(v11.status).toBe('SUCCEEDED');
    expect(v11.diagnostics.map((d) => `${d.severity} ${d.code}`)).toEqual(ACCEPTED);
    expect(v11.hashes.irHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('compiles to the same hashes twice and to other hashes than v1.0.0', () => {
    const again = compile(
      { text: procedureTextV11() },
      referenceEnvironment('1.1.0'),
      PUBLICATION_OPTIONS,
    );
    expect(again.hashes).toEqual(v11.hashes);
    expect(v11.hashes.semanticHash).not.toBe(v10.hashes.semanticHash);
  });

  it('keeps every v1.0.0 node and adds only inspectFirstArticle', () => {
    const before = irOf(v10).nodes.map((n) => n.id);
    const after = irOf(v11).nodes.map((n) => n.id);
    expect(before.every((id) => after.includes(id))).toBe(true);
    expect(after.filter((id) => !before.includes(id))).toEqual(['inspectFirstArticle']);
  });

  it('shows the material semantic diff of the change story', () => {
    const result = semanticDiff(irOf(v10), irOf(v11));
    if (!result.ok) throw new Error(result.reason);
    const { diff } = result;
    expect(diff.identical).toBe(false);
    expect(diff.material).toBe(true);
    for (const cls of [
      'OBLIGATION_CHANGED',
      'EVIDENCE_CHANGED',
      'NODE_ADDED',
      'EFFECTIVITY_CHANGED',
    ] as const) {
      expect(diff.changes.filter((c) => c.class === cls && c.material).length).toBeGreaterThan(0);
    }
    expect(diff.changes.find((c) => c.class === 'NODE_ADDED')?.subject).toEqual({
      kind: 'node',
      id: 'inspectFirstArticle',
    });
    expect(
      diff.changes.some(
        (c) =>
          c.class === 'EVIDENCE_CHANGED' && JSON.stringify(c).includes('first-article-inspection'),
      ),
    ).toBe(true);
    expect(diff.changes.some((c) => c.path === '/obligations/firstArticleInspection')).toBe(true);
    expect(diff.nodeMapping).toContainEqual({
      from: null,
      to: 'inspectFirstArticle',
      class: 'ADDED',
    });
  });
});
