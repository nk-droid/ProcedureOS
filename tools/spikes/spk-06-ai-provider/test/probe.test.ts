import { describe, expect, it } from 'vitest';
import { classify } from '../src/classify.js';
import { CORPUS_REFS, renderCorpus, SYSTEM_PROMPT } from '../src/corpus.js';
import {
  approvalError,
  FULL_PLAN,
  percentile,
  plannedRequests,
  totalPlanned,
} from '../src/plan.js';
import { ALL_SCHEMAS, OutlineOutput, schemaStats, wireSchema } from '../src/schemas.js';
import type { SchemaKey } from '../src/schemas.js';

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  inference_geo: null,
  iterations: null,
};
const msg = (stop: string, text: string) =>
  ({
    model: 'claude-opus-5-5',
    stop_reason: stop,
    stop_details: null,
    usage,
    content: [{ type: 'text', text }],
  }) as unknown as Parameters<typeof classify>[0];

describe('SPK-06 wire schemas (Q01 inputs)', () => {
  it('every object in every schema forbids additional properties', () => {
    for (const key of Object.keys(ALL_SCHEMAS) as SchemaKey[]) {
      const offenders: string[] = [];
      const walk = (node: unknown, path: string): void => {
        if (node === null || typeof node !== 'object') return;
        const rec = node as Record<string, unknown>;
        if (rec['type'] === 'object' && rec['additionalProperties'] !== false) offenders.push(path);
        for (const [k, v] of Object.entries(rec)) walk(v, `${path}/${k}`);
      };
      walk(wireSchema(key), key);
      expect(offenders).toEqual([]);
    }
  });
  it('reports sizes for the record', () => {
    expect(schemaStats(wireSchema('COMBINED')).bytes).toBeGreaterThan(
      schemaStats(wireSchema('OUTLINE')).bytes,
    );
  });
  it('validates a minimal OUTLINE answer', () => {
    expect(OutlineOutput.safeParse({ sections: [], steps: [], issues: [] }).success).toBe(true);
  });
});

describe('SPK-06 plan and approval guard', () => {
  it('counts requests per mode', () => {
    expect(plannedRequests({ mode: 'schemas', runs: 1 })).toBe(7);
    expect(plannedRequests({ mode: 'runs', runs: 10 })).toBe(60);
    expect(totalPlanned(FULL_PLAN)).toBe(7 + 60 + 18 + 18 + 1);
  });
  it('refuses live calls without an exactly matching approval', () => {
    expect(approvalError(60, undefined)).toMatch(/approved-requests 60/);
    expect(approvalError(60, 59)).toMatch(/does not match/);
    expect(approvalError(60, 60)).toBeNull();
  });
  it('computes nearest-rank percentiles', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 100], 95)).toBe(100);
    expect(percentile([], 50)).toBeNull();
  });
});

describe('SPK-06 result classification (S07 §5.6)', () => {
  const valid = (v: unknown): boolean => OutlineOutput.safeParse(v).success;
  it('parses only end_turn output', () => {
    expect(classify(msg('end_turn', '{"sections":[],"steps":[],"issues":[]}'), valid).kind).toBe(
      'OK',
    );
    expect(classify(msg('max_tokens', '{"sections":['), valid).kind).toBe('TRUNCATED');
    expect(classify(msg('end_turn', '{"x":1}'), valid)).toMatchObject({
      kind: 'INVALID_OUTPUT',
      parseError: 'SCHEMA',
    });
    expect(classify(msg('end_turn', 'not json'), valid)).toMatchObject({
      kind: 'INVALID_OUTPUT',
      parseError: 'JSON',
    });
  });
  it('surfaces refusals with their category', () => {
    const refused = {
      ...msg('refusal', ''),
      stop_details: { category: 'cyber', explanation: null },
    } as unknown as Parameters<typeof classify>[0];
    expect(classify(refused, valid)).toMatchObject({
      kind: 'REFUSAL',
      meta: { refusalCategory: 'cyber' },
    });
  });
});

describe('SPK-06 corpus', () => {
  it('is cacheable and carries stable citation refs', () => {
    expect(SYSTEM_PROMPT.length).toBeGreaterThan(2_000);
    expect(CORPUS_REFS[0]).toBe('c001');
    expect(renderCorpus()).toContain('[c009]');
    expect(renderCorpus()).toBe(renderCorpus());
  });
});
