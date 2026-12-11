import { describe, expect, it } from 'vitest';
import {
  AddAppContextGrantPayload,
  InstallationDetails,
  RevokeAppContextGrantPayload,
  SetTenantStatusPayload,
  TenantSettingsUpdatedAuditPayload,
  UpdateTenantSettingsPayload,
} from './commands.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';

describe('tenancy command payloads', () => {
  it('wraps the settings patch', () => {
    expect(UpdateTenantSettingsPayload.safeParse({ patch: { timeFormat: 'H12' } }).success).toBe(
      true,
    );
    expect(UpdateTenantSettingsPayload.safeParse({ timeFormat: 'H12' }).success).toBe(false);
  });

  it('takes an app-context grant without approver or ID, which the server assigns', () => {
    const payload = {
      operationClass: 'CONTEXT_REFRESH_BACKGROUND',
      scope: { kind: 'CONTEXT_REGISTER', registerKey: 'quality.ncr' },
    };
    expect(AddAppContextGrantPayload.safeParse(payload).success).toBe(true);
    expect(
      AddAppContextGrantPayload.safeParse({ ...payload, approvedBy: '557058:abc' }).success,
    ).toBe(false);
    expect(RevokeAppContextGrantPayload.safeParse({ grantId: ULID, reason: '' }).success).toBe(
      false,
    );
  });

  it('lets operators suspend or reactivate only', () => {
    const payload = { status: 'SUSPENDED', reason: 'Abuse report', ticketRef: 'OPS-1234' };
    expect(SetTenantStatusPayload.safeParse(payload).success).toBe(true);
    expect(SetTenantStatusPayload.safeParse({ ...payload, status: 'DELETED' }).success).toBe(false);
    expect(SetTenantStatusPayload.safeParse({ ...payload, ticketRef: 'a b' }).success).toBe(false);
  });
});

describe('TenantSettingsUpdatedAuditPayload (S03-DR-015)', () => {
  it('records a field-level diff, with values only where the field allows them', () => {
    const payload = {
      revision: 2,
      changes: [
        { field: 'orgName', before: '', after: 'Northstar Industrial Systems (synthetic)' },
        { field: 'weekStart', before: 1, after: 7 },
        { field: 'environmentOverrides' },
      ],
    };
    expect(TenantSettingsUpdatedAuditPayload.parse(payload)).toEqual(payload);
  });

  it('needs at least one known field and a revision after the first', () => {
    const change = { field: 'timezone', before: 'UTC', after: 'Asia/Kolkata' };
    expect(TenantSettingsUpdatedAuditPayload.safeParse({ revision: 2, changes: [] }).success).toBe(
      false,
    );
    expect(
      TenantSettingsUpdatedAuditPayload.safeParse({ revision: 1, changes: [change] }).success,
    ).toBe(false);
    expect(
      TenantSettingsUpdatedAuditPayload.safeParse({
        revision: 2,
        changes: [{ ...change, field: 'environment' }],
      }).success,
    ).toBe(false);
  });
});

describe('InstallationDetails', () => {
  const details = {
    tenantId: `tnt_${ULID}`,
    environment: 'development',
    cloudId: 'a436116f-02ce-4520-8fbb-7301462a1674',
    siteUrl: 'https://northstar.atlassian.net',
    installations: [
      {
        installationId: `ins_${ULID}`,
        product: 'JIRA',
        appVersion: '2.1.0',
        status: 'ACTIVE',
        installedAt: '2026-12-11T09:30:00.000Z',
      },
    ],
    dataRegion: 'aws:us-west-2',
    policyVersionNo: 1,
  };

  it('accepts an installation summary', () => {
    expect(InstallationDetails.safeParse(details).success).toBe(true);
  });

  it('accepts Atlassian site URLs only', () => {
    expect(
      InstallationDetails.safeParse({ ...details, siteUrl: 'https://evil.example.com' }).success,
    ).toBe(false);
  });
});
