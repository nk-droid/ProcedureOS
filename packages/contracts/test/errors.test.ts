import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ERROR_CATALOG, ERROR_CODES, isErrorCode } from '../src/errors.js';

const FIXTURE = new URL('./fixtures/s00-section-10-errors.txt', import.meta.url);

type S00Row = { code: string; httpStatus: number; retryable: string };

/** Parses the vendored S00 §10 table: `| \`CODE\` | 409 | yes (after refresh) | … |`. */
function parseS00Table(markdown: string): S00Row[] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .map((line) => {
      const [code = '', http = '', retryable = ''] = line
        .slice(1)
        .split('|')
        .map((cell) => cell.trim());
      return { code: code.replaceAll('`', ''), httpStatus: Number(http), retryable };
    });
}

const S00 = parseS00Table(readFileSync(FIXTURE, 'utf8'));

describe('error catalog', () => {
  it('lists exactly the S00 §10 codes, in order', () => {
    expect(S00).toHaveLength(44);
    expect(ERROR_CODES).toEqual(S00.map((row) => row.code));
  });

  it.each(S00)('$code has HTTP $httpStatus and retryable "$retryable"', (row) => {
    expect(isErrorCode(row.code)).toBe(true);
    const entry = ERROR_CATALOG[row.code as keyof typeof ERROR_CATALOG];
    expect(entry.httpStatus).toBe(row.httpStatus);
    expect(entry.retryable).toBe(row.retryable.startsWith('yes'));
  });

  it('defaults "yes (after refresh)" codes to a REFRESH remediation', () => {
    const afterRefresh = S00.filter((row) => row.retryable === 'yes (after refresh)');
    expect(afterRefresh.map((row) => row.code)).toEqual([
      'CONFLICT_STALE_REVISION',
      'CONTEXT_STALE',
    ]);
    for (const { code } of afterRefresh) {
      expect(ERROR_CATALOG[code as keyof typeof ERROR_CATALOG]).toHaveProperty(
        'remediation',
        'REFRESH',
      );
    }
  });

  it('gives every code a unique pos.error message key', () => {
    const keys = ERROR_CODES.map((code) => ERROR_CATALOG[code].messageKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^pos\.error\.[a-z][a-zA-Z]*$/);
  });

  it('keeps EXTERNAL_RESULT_UNKNOWN as HTTP 202 while still an error', () => {
    expect(ERROR_CATALOG.EXTERNAL_RESULT_UNKNOWN).toMatchObject({
      httpStatus: 202,
      retryable: true,
    });
  });

  it('has no 413 code (oversized bodies are VALIDATION_FAILED/PAYLOAD_TOO_LARGE)', () => {
    expect(ERROR_CODES.map((code) => ERROR_CATALOG[code].httpStatus)).not.toContain(413);
    expect(isErrorCode('PAYLOAD_TOO_LARGE')).toBe(false);
  });
});
