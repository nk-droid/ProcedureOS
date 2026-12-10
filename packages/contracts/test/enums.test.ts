import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CANONICAL_ENUMS, ExecutionState, FactState, NodeType } from '../src/enums.js';
import * as contracts from '../src/index.js';

const FIXTURE = new URL('./fixtures/s00-section-9-enums.txt', import.meta.url);

/** Parses the vendored S00 §9 table: enum name → backticked values, in order. */
function parseS00Table(markdown: string): Record<string, string[]> {
  const enums: Record<string, string[]> = {};
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('| `')) continue;
    const [nameCell = '', valuesCell = ''] = line.slice(1).split('|');
    const name = /`(\w+)`/.exec(nameCell)?.[1];
    if (name === undefined) continue;
    const ticks = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    if (name === 'FindingDomainState') {
      for (const part of valuesCell.split(';')) {
        const [field = '', values = ''] = part.split(':');
        const key = field.trim();
        enums[`Finding${key[0]!.toUpperCase()}${key.slice(1)}`] = ticks(values);
      }
      continue;
    }
    enums[name] = ticks(valuesCell);
  }
  return enums;
}

describe('canonical enums', () => {
  it('match the S00 §9 table exactly, in order', () => {
    const expected = parseS00Table(readFileSync(FIXTURE, 'utf8'));
    expect(Object.keys(expected)).toHaveLength(53);
    expect(CANONICAL_ENUMS).toEqual(expected);
  });

  it('export a zod enum per entry that accepts exactly its values', () => {
    const exported = contracts as unknown as Record<string, { options?: readonly string[] }>;
    for (const [name, values] of Object.entries(CANONICAL_ENUMS)) {
      expect({ name, options: exported[name]?.options }).toEqual({ name, options: values });
    }
    expect(ExecutionState.safeParse('RUNNING').success).toBe(true);
    expect(ExecutionState.safeParse('running').success).toBe(false);
  });

  it('keep PDL-visible enums lowercase', () => {
    expect(FactState.options).toEqual(['known', 'unknown', 'stale', 'conflict']);
    expect(NodeType.options[0]).toBe('start');
    expect(NodeType.safeParse('human_task').success).toBe(true);
    expect(NodeType.safeParse('HUMAN_TASK').success).toBe(false);
  });
});
