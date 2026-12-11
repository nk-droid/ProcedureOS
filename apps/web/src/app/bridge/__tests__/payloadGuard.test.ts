import { describe, expect, it } from 'vitest';
import { FORBIDDEN_PAYLOAD_FIELDS, PayloadGuardError, guardPayload } from '../payloadGuard.js';

describe('guardPayload (S17-DR-007)', () => {
  it.each(FORBIDDEN_PAYLOAD_FIELDS)('throws on %s in development and test builds', (field) => {
    expect(() => guardPayload({ name: 'x', [field]: 'v' }, 'throw')).toThrow(PayloadGuardError);
  });

  it('strips identity fields in production without touching the input', () => {
    const input = { tenantId: 'tnt_x', accountId: 'a', cloudId: 'c', name: 'kept' };
    expect(guardPayload(input, 'strip')).toEqual({ name: 'kept' });
    expect(input).toHaveProperty('tenantId');
  });

  it('returns clean payloads unchanged', () => {
    const input = { resources: [], includeTenant: true };
    expect(guardPayload(input, 'throw')).toBe(input);
  });

  it('checks the top level only, as the server does', () => {
    const input = { assignee: { accountId: 'a' } };
    expect(guardPayload(input, 'throw')).toBe(input);
  });

  it('keeps fields the operation schema declares', () => {
    expect(guardPayload({ accountId: 'a' }, 'throw', ['accountId'])).toEqual({ accountId: 'a' });
  });

  it('names every offending field', () => {
    let caught: unknown;
    try {
      guardPayload({ roles: [], permissions: [] }, 'throw');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PayloadGuardError);
    expect((caught as PayloadGuardError).fields).toEqual(['roles', 'permissions']);
  });
});
