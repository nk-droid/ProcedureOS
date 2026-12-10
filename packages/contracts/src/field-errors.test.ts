import { describe, expect, it } from 'vitest';
import { FIELD_ERROR_CODES, MAX_FIELD_ERRORS, isFieldErrorCode } from './errors.js';
import { fieldErrorMessage } from './messages/en.js';

describe('field error codes', () => {
  it('match S02-DR-014', () => {
    expect(FIELD_ERROR_CODES).toEqual([
      'REQUIRED',
      'INVALID_TYPE',
      'INVALID_FORMAT',
      'TOO_SMALL',
      'TOO_BIG',
      'UNRECOGNIZED_KEY',
      'INVALID_ENUM',
      'COMMAND_MISMATCH',
      'PAYLOAD_TOO_LARGE',
      'PROTOTYPE_POLLUTION',
      'CURSOR_INVALID',
      'CURSOR_EXPIRED',
      'CURSOR_MISMATCH',
      'STALE',
      'UNKNOWN_FLAG',
    ]);
    expect(MAX_FIELD_ERRORS).toBe(50);
  });

  it.each(['REQUIRED', 'CUSTOM:SCOPE_NOT_RESOLVED', 'CUSTOM:X', 'CUSTOM:A1_B2'])(
    'accepts %s',
    (code) => {
      expect(isFieldErrorCode(code)).toBe(true);
    },
  );

  it.each([
    'required',
    'CUSTOM:',
    'CUSTOM:lower',
    'CUSTOM:TRAILING_',
    'CUSTOM:_LEADING',
    'CUSTOM:A__B',
    'OTHER',
  ])('rejects %s', (code) => {
    expect(isFieldErrorCode(code)).toBe(false);
  });

  it('has a default message for every code, and a generic one for CUSTOM codes', () => {
    for (const code of FIELD_ERROR_CODES) expect(fieldErrorMessage(code)).toMatch(/\.$/);
    expect(fieldErrorMessage('CUSTOM:SCOPE_NOT_RESOLVED')).toBe('This value is not valid.');
  });
});
