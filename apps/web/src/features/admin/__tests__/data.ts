import { TENANT_ADMIN_IMPLIES } from '@procedureos/contracts';
import type { TenantSettingsFull, TenantSettingsPresentation } from '@procedureos/contracts';
import { okResponse } from '../../../test/transport.js';

/** Data fixtures for the admin tests; free of UI imports so node-environment tests can use them. */

export const TENANT_ID: `tnt_${string}` = `tnt_${'01JTENANT'.padEnd(26, '0')}`;

export function capabilities(tenant: Readonly<Record<string, string>>) {
  return okResponse({
    policyVersionId: 'pv1',
    evaluatedAt: '2026-12-11T12:00:00.000Z',
    principal: 'USER:test',
    tenant,
    resources: [],
    omittedCount: 0,
  });
}

/** What `getMyCapabilities` reports for an ORG_ADMIN holder (tenant.admin and what it implies). */
export const ORG_ADMIN_CAPS = capabilities(
  Object.fromEntries(['tenant.admin', ...TENANT_ADMIN_IMPLIES].map((key) => [key, 'ALLOWED'])),
);

/** A participant: nothing administrative. */
export const PARTICIPANT_CAPS = capabilities({ 'tenant.admin': 'DENIED' });

export function fullSettings(overrides: Partial<TenantSettingsFull> = {}): TenantSettingsFull {
  return {
    view: 'FULL',
    tenantId: TENANT_ID,
    orgName: 'Acme Labs',
    timezone: 'UTC',
    defaultLanguage: 'en',
    dateFormat: 'ISO_8601',
    timeFormat: 'H24',
    environment: 'development',
    demoDataEnabled: true,
    administrationClaimable: false,
    weekStart: 1,
    aiAssistanceEnabled: false,
    demoNamespacesAllowed: [],
    appContextGrants: [],
    environmentOverrides: {},
    publicationPolicy: { requireIndependentReview: true, minIndependentApprovals: 1 },
    uninstallGraceDays: 30,
    revision: 3,
    ...overrides,
  };
}

export const PRESENTATION_SETTINGS: TenantSettingsPresentation = {
  view: 'PRESENTATION',
  orgName: 'Acme Labs',
  timezone: 'UTC',
  defaultLanguage: 'en',
  dateFormat: 'ISO_8601',
  timeFormat: 'H24',
  environment: 'development',
  demoDataEnabled: true,
  administrationClaimable: false,
};
