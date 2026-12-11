import { describe, expect, it } from 'vitest';
import { KernelError } from '../errors/kernel-error.js';
import { fieldError } from './field-errors.js';
import { StageRejection, validationFailed } from './rejection.js';

describe('StageRejection', () => {
  it('is a KernelError carrying stage, field errors, remediation and reason', () => {
    const remediation = {
      kind: 'CONTACT_ROLE',
      messageKey: 'pos.remediation.contactRole',
      roleKey: 'tenant.admin',
    } as const;
    const rejection = new StageRejection('S6', 'PRECONDITION_FAILED', {
      messageKey: 'pos.error.featureDisabled',
      remediation,
      reason: 'FLAG_OFF',
    });
    expect(rejection).toBeInstanceOf(KernelError);
    expect(rejection.stage).toBe('S6');
    expect(rejection.code).toBe('PRECONDITION_FAILED');
    expect(rejection.messageKey).toBe('pos.error.featureDisabled');
    expect(rejection.remediation).toEqual(remediation);
    expect(rejection.reason).toBe('FLAG_OFF');
    expect(rejection.fieldErrors).toEqual([]);
    expect(rejection.retryable).toBe(false);
  });

  it('builds VALIDATION_FAILED with field errors', () => {
    const errors = [fieldError(['payload', 'name'], 'REQUIRED')];
    const rejection = validationFailed('S4', errors);
    expect(rejection.code).toBe('VALIDATION_FAILED');
    expect(rejection.messageKey).toBe('pos.error.validationFailed');
    expect(rejection.fieldErrors).toEqual(errors);
  });
});
