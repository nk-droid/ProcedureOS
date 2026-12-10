import { describe, expect, it } from 'vitest';
import { AppPrincipalReason } from './principal-policy.js';

describe('AppPrincipalReason', () => {
  it('matches the S00 §19.3 ratified list', () => {
    expect(AppPrincipalReason.options).toEqual([
      'LIFECYCLE',
      'PRODUCT_TRIGGER',
      'SCHEDULED_RECONCILIATION',
      'BACKGROUND_CONTEXT_REFRESH',
      'CONFIGURED_AUTOMATION',
      'SOURCE_CHANGE_PROCESSING',
    ]);
  });

  it('rejects the retired SCHEDULED_TRIGGER spelling', () => {
    expect(AppPrincipalReason.safeParse('SCHEDULED_TRIGGER').success).toBe(false);
  });
});
