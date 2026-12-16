import { sha256Of } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { ClauseRow } from '../../infra/source-repository.js';
import { blockSpansOf, resolveClauseSpan } from './source-queries.js';

const HASH = `sha256:${'a'.repeat(64)}`;

/** A clause of two blocks, "Wear gloves." and "Then 😀 sign.", joined by a line break. */
function clause(text: string, spans: unknown[]): ClauseRow {
  return {
    id: 'cls_01JF0000000000000000000001',
    tenant_id: 'tnt_01JF0000000000000000000001',
    snapshot_id: 'snp_01JF0000000000000000000001',
    source_id: 'src_01JF0000000000000000000001',
    seq: 1,
    anchor: 'id:SQ-1.1',
    lineage_key: 'id:SQ-1.1',
    explicit_clause_id: 'SQ-1.1',
    heading_path: ['Scope'],
    ordinal: 1,
    structure_kind: 'PARAGRAPH',
    block_ids: ['b1', 'b2'],
    spans,
    coordinates: null,
    text,
    text_length: text.length,
    content_hash: HASH,
    loose_hash: HASH,
    operative_hint: 'OPERATIVE',
    predecessor_clause_id: null,
    match_kind: null,
    match_similarity: null,
    text_change: null,
    created_at: new Date(0),
  };
}

const TEXT = 'Wear gloves.\nThen 😀 sign.';
const SPANS = [
  { blockId: 'b1', charStart: 0, charEnd: 12, clauseOffset: 0 },
  { blockId: 'b2', charStart: 0, charEnd: 13, clauseOffset: 13 },
];

describe('resolveSpan (S04-AC-010)', () => {
  it('maps a span across two blocks to block positions', () => {
    expect(blockSpansOf(SPANS, 5, 17)).toEqual([
      { blockId: 'b1', charStart: 5, charEnd: 12, clauseOffset: 5 },
      { blockId: 'b2', charStart: 0, charEnd: 4, clauseOffset: 13 },
    ]);
    const resolved = resolveClauseSpan(clause(TEXT, SPANS), 5, 17);
    expect(resolved).toMatchObject({ text: 'gloves.\nThen', quoteHash: sha256Of('gloves.\nThen') });
  });

  it.each([
    [0, TEXT.length + 1],
    [12, 13],
    [19, 22],
    [18, 19],
  ])('refuses [%i, %i): out of range, only a line break, or inside a surrogate pair', (s, e) => {
    expect(() => resolveClauseSpan(clause(TEXT, SPANS), s, e)).toThrow(/VALIDATION_FAILED/);
  });

  it('accepts a span around a whole emoji', () => {
    expect(resolveClauseSpan(clause(TEXT, SPANS), 18, 20)).toMatchObject({ text: '😀' });
  });
});
