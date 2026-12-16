import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { ENVIRONMENT, OPTIONS, qualification } from '../support.js';

type Item = Record<string, unknown>;
const anchors = new Map([
  ['quality-context-and-qualification', { snapshotId: 'snp_01', length: 400 }],
  ['containment', { snapshotId: 'snp_01', length: 120 }],
]);
const withProvenance = (containment: unknown) => {
  const base = qualification();
  return qualification({
    steps: (base['steps'] as Item[]).map((step) =>
      step['id'] === 'collectContainment' ? { ...step, provenance: [containment] } : step,
    ),
    metadata: {
      sourceMap: { entries: [{ pointer: '/completion', clauses: ['config:completion-policy'] }] },
    },
  });
};
const run = (document: Item, purpose: 'DRAFT' | 'PUBLICATION' = 'DRAFT') =>
  compile({ text: JSON.stringify(document) }, { ...ENVIRONMENT, anchors }, { ...OPTIONS, purpose });

describe('clause provenance (T06-031, S06-AC-020)', () => {
  it('emits one provenance entry per element with snapshot, anchor and span', () => {
    const output = run(
      withProvenance({
        clause: 'source-clause:containment',
        span: { start: 10, end: 80 },
        grounding: 'EXPLICIT_SOURCE',
        extractionItem: 'exi_01J9ZQ4X8M2K7R5T3V6W9Y0A1B',
      }),
    );
    expect(output.diagnostics).toEqual([]);
    expect(output.ir?.provenance).toEqual([
      {
        id: 'field:/completion',
        target: { kind: 'field', id: '/completion', pointer: '/completion' },
        clauses: [],
        config: 'completion-policy',
        grounding: 'AUTHOR',
        extractionItemId: null,
      },
      {
        id: 'node:collectContainment',
        target: { kind: 'node', id: 'collectContainment', pointer: '/steps/7' },
        clauses: [{ anchor: 'containment', snapshotId: 'snp_01', span: { start: 10, end: 80 } }],
        config: null,
        grounding: 'EXPLICIT_SOURCE',
        extractionItemId: 'exi_01J9ZQ4X8M2K7R5T3V6W9Y0A1B',
      },
      {
        id: 'policy:decisionRules',
        target: { kind: 'policy', id: 'decisionRules', pointer: '/decisionRules' },
        clauses: [
          { anchor: 'quality-context-and-qualification', snapshotId: 'snp_01', span: null },
        ],
        config: null,
        grounding: 'AUTHOR',
        extractionItemId: null,
      },
    ]);
  });

  it('reports unknown anchors (W in DRAFT, E in PUBLICATION) and spans outside the clause', () => {
    const unknown = withProvenance('source-clause:retired-clause');
    expect(run(unknown).diagnostics.map((d) => [d.code, d.severity, d.location.pointer])).toEqual([
      ['PROVENANCE_ANCHOR_UNKNOWN', 'WARNING', '/steps/7/provenance/0'],
    ]);
    const published = run(unknown, 'PUBLICATION');
    expect(published.diagnostics.map((d) => [d.code, d.severity])).toEqual([
      ['PROVENANCE_ANCHOR_UNKNOWN', 'ERROR'],
    ]);
    expect(published.ir).toBeNull();
    const wide = withProvenance({
      clause: 'source-clause:containment',
      span: { start: 0, end: 500 },
    });
    expect(run(wide).diagnostics.map((d) => d.code)).toEqual(['PROVENANCE_SPAN_INVALID']);
  });
});
