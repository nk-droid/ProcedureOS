import { describe, expect, it } from 'vitest';
import type { ExternalApplicationStatus } from '@procedureos/contracts';
import { EXTERNAL_ACKNOWLEDGED } from '../stories/fixtures.js';
import type { ExternalApplicationView } from '../views/qualification.js';
import { selectAuthorityVariant } from './authorityVariant.js';

const external = (status: string): ExternalApplicationView => ({
  ...EXTERNAL_ACKNOWLEDGED,
  status: status as ExternalApplicationStatus,
});

describe('selectAuthorityVariant (S17-DR-045)', () => {
  it('is internal only for INTERNAL_RECORD, whatever the external view says', () => {
    expect(selectAuthorityVariant('INTERNAL_RECORD', undefined)).toBe('INTERNAL_ONLY');
    expect(selectAuthorityVariant('INTERNAL_RECORD', external('ACKNOWLEDGED'))).toBe(
      'INTERNAL_ONLY',
    );
  });

  it.each([
    ['NOT_APPLICABLE', 'NOT_APPLICABLE'],
    ['PENDING', 'EXTERNAL_PENDING'],
    ['ACKNOWLEDGED', 'EXTERNAL_CONFIRMED'],
    ['FAILED', 'EXTERNAL_FAILED'],
    ['UNKNOWN', 'EXTERNAL_UNKNOWN'],
  ] as const)('maps external status %s to %s', (status, variant) => {
    expect(selectAuthorityVariant('EXTERNAL_SYSTEM', external(status))).toBe(variant);
  });

  it('is unknown, never confirmed, without a loaded or recognized external status', () => {
    expect(selectAuthorityVariant('EXTERNAL_SYSTEM', undefined)).toBe('EXTERNAL_UNKNOWN');
    expect(selectAuthorityVariant('EXTERNAL_SYSTEM', external('RETRYING'))).toBe(
      'EXTERNAL_UNKNOWN',
    );
  });
});
