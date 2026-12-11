import { describe, expect, it } from 'vitest';
import { GetSystemStatusRequest, SystemStatus } from './system.js';

const status = {
  service: 'procedureos-control-plane',
  version: '0.0.0-dev',
  buildSha: '0'.repeat(40),
  environment: 'development',
  invocation: {
    verified: true,
    surface: 'UI_GLOBAL_PAGE',
    principalType: 'USER',
    installationBound: false,
  },
  serverTime: '2026-12-11T09:30:00.000Z',
};

describe('GetSystemStatusRequest', () => {
  it('takes empty params only', () => {
    const request = { query: 'getSystemStatus', schemaVersion: '1', params: {} };
    expect(GetSystemStatusRequest.safeParse(request).success).toBe(true);
    const extra = { ...request, params: { verbose: true } };
    expect(GetSystemStatusRequest.safeParse(extra).success).toBe(false);
  });
});

describe('SystemStatus', () => {
  it('accepts the IF-02 payload, including an unmapped surface', () => {
    expect(SystemStatus.parse(status)).toEqual(status);
    const unknown = { ...status, invocation: { ...status.invocation, surface: 'UNKNOWN' } };
    expect(SystemStatus.safeParse(unknown).success).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an extra field', { tenantId: 'tnt_01JF0000000000000000000000' }],
    ['a short build SHA', { buildSha: 'abc1234' }],
    ['an unknown environment', { environment: 'qa' }],
    ['a local time', { serverTime: '2026-12-11T09:30:00+01:00' }],
    ['an unverified invocation', { invocation: { ...status.invocation, verified: false } }],
  ])('rejects %s', (_name, override) => {
    expect(SystemStatus.safeParse({ ...status, ...override }).success).toBe(false);
  });
});
