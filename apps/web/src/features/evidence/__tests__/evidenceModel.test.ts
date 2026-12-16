import { describe, expect, it } from 'vitest';
import { parseFieldValue, structuredFields } from '../evidenceModel.js';

describe('evidence field values (beat 6 sample evidence)', () => {
  it('sends whole numbers and booleans as such and other text as text', () => {
    expect(parseFieldValue(' 4 ')).toBe(4);
    expect(parseFieldValue('true')).toBe(true);
    expect(parseFieldValue('2.5')).toBe('2.5');
    expect(parseFieldValue('J. Rivera')).toBe('J. Rivera');
  });

  it('reads a value that starts with [, { or " as JSON: lists, objects and quoted text', () => {
    expect(parseFieldValue('["jira:issue:10204"]')).toEqual(['jira:issue:10204']);
    expect(parseFieldValue('"240"')).toBe('240');
    expect(parseFieldValue('[{"documentType":"TAX_CERTIFICATE"}]')).toEqual([
      { documentType: 'TAX_CERTIFICATE' },
    ]);
  });

  it('keeps invalid JSON as the text the user typed', () => {
    expect(parseFieldValue('[not json')).toBe('[not json');
    expect(parseFieldValue('"open quote')).toBe('"open quote');
  });

  it('builds the containment sample: lists as lists, the decimal as text', () => {
    const fields = structuredFields([
      { id: 0, key: 'findingRefs', value: '["jira:issue:10204"]' },
      { id: 1, key: 'suspectBatchIds', value: '["LOT-2026-1201"]' },
      { id: 2, key: 'quarantinedQuantity', value: '"240"' },
      { id: 3, key: 'containmentStatus', value: 'CONTAINED' },
    ]);
    expect(fields).toEqual({
      findingRefs: ['jira:issue:10204'],
      suspectBatchIds: ['LOT-2026-1201'],
      quarantinedQuantity: '240',
      containmentStatus: 'CONTAINED',
    });
  });
});
