import { describe, expect, it } from 'vitest';
import { parseBody } from '../domain/body.js';

describe('parseBody', () => {
  it('reads the flat shape: inputs beside a context', () => {
    expect(
      parseBody({ issueKey: 'QR-101', context: { jira: { issueKey: 'QR-1' }, cloudId: 'x' } }),
    ).toMatchObject({
      issueKey: 'QR-101',
      keys: ['issueKey', 'context', 'context.jira', 'context.cloudId', 'context.jira.issueKey'],
    });
  });

  it('reads the wrapped shape {payload: {...inputs, context}}', () => {
    const parsed = parseBody({
      payload: { clause: 'SQ-3.3', context: { confluence: { contentId: '163842' } } },
      extra: 1,
    });
    expect(parsed).toMatchObject({ clause: 'SQ-3.3', pageId: '163842' });
    expect(parsed.keys).toEqual(expect.arrayContaining(['payload', 'clause', 'extra']));
  });

  it('uses the context only where the input is absent', () => {
    const context = { jira: { issueKey: 'ctx-1', issueId: 10101 }, confluence: { resourceId: 77 } };
    const other = parseBody({ issueKey: 'QR-101', context });
    expect(other).toMatchObject({ issueKey: 'QR-101', pageIssueKey: 'ctx-1', pageId: '77' });
    // The ID belongs to the issue on screen, not to the one asked about.
    expect(other).not.toHaveProperty('issueId');
    expect(parseBody({ run: 'QR-101', context })).not.toHaveProperty('issueId');
    expect(parseBody({ issueKey: 'CTX-1', context })).toMatchObject({ issueId: '10101' });
    expect(parseBody({ context })).toMatchObject({ issueKey: 'ctx-1', issueId: '10101' });
    expect(parseBody({ source: '  ', context: { confluence: { contentId: '5' } } })).toEqual({
      keys: ['source', 'context', 'context.confluence', 'context.confluence.contentId'],
      pageId: '5',
    });
  });

  it('treats numbers and strings alike, empty strings as absent, and ignores the unknown', () => {
    const parsed = parseBody({
      run: 42,
      source: '',
      clause: '   ',
      withoutAi: 'true',
      surprise: {},
    });
    expect(parsed.run).toBe('42');
    expect(parsed).not.toHaveProperty('source');
    expect(parsed).not.toHaveProperty('clause');
    expect(parsed.withoutAi).toBe(true);
    expect(parsed).not.toHaveProperty('surprise');
    expect(parseBody({ withoutAi: 'no' }).withoutAi).toBe(false);
    expect(parseBody({ withoutAi: {} })).not.toHaveProperty('withoutAi');
  });

  it('caps lengths and survives a body that is not an object', () => {
    expect(parseBody({ source: 'x'.repeat(5_000) }).source).toHaveLength(200);
    for (const body of [null, undefined, 'text', 7, [1, 2]]) {
      expect(parseBody(body)).toEqual({ keys: [] });
    }
  });

  it('reports key names only, bounded', () => {
    const body = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [`k${String(i)}`.padEnd(80, 'x'), 'value']),
    );
    const { keys } = parseBody(body);
    expect(keys.length).toBeLessThanOrEqual(40);
    expect(keys.every((key) => key.length <= 40)).toBe(true);
    expect(JSON.stringify(keys)).not.toContain('value');
  });
});
