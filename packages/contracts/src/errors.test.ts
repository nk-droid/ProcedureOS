import { describe, expect, it } from 'vitest';
import { ERROR_CATALOG, ERROR_CODES, isErrorCode } from './errors.js';

describe('error catalog', () => {
  it('maps every code to a valid HTTP status', () => {
    for (const code of ERROR_CODES) {
      const { http } = ERROR_CATALOG[code];
      expect(http).toBeGreaterThanOrEqual(200);
      expect(http).toBeLessThan(600);
    }
  });

  it('contains the ratified §19.2 additions', () => {
    for (const code of [
      'EXECUTION_NOT_ACTIONABLE',
      'HOLD_RELEASE_CONDITIONS_UNMET',
      'CHANGE_DISPOSITION_NOT_PERMITTED',
      'MIGRATION_DECISIONS_UNRESOLVED',
      'LEGAL_HOLD_ACTIVE',
      'INTEGRATION_NOT_CONFIGURED',
      'SOURCE_RESPONSE_TOO_LARGE',
    ]) {
      expect(isErrorCode(code)).toBe(true);
    }
  });

  it('has no 413 code (oversized bodies are VALIDATION_FAILED/PAYLOAD_TOO_LARGE)', () => {
    const statuses: number[] = ERROR_CODES.map((c) => ERROR_CATALOG[c].http);
    expect(statuses).not.toContain(413);
    expect(isErrorCode('PAYLOAD_TOO_LARGE')).toBe(false);
  });
});
