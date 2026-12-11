import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  AppContextGrant,
  DemoDataOptions,
  EnvironmentOverrides,
  TenantSettingsPatch,
  TenantSettingsView,
  defaultDemoDataEnabled,
  isIanaTimeZone,
  zOrgName,
} from './settings.js';

const paths = (schema: z.ZodType, value: unknown) =>
  (schema.safeParse(value).error?.issues ?? []).map((issue) => issue.path.join('.'));

describe('time zones (S03-DR-013)', () => {
  it.each(['UTC', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'Europe/Berlin'])(
    'accepts %s',
    (zone) => {
      expect(isIanaTimeZone(zone)).toBe(true);
    },
  );

  it.each(['Mars/Base', 'asia/kolkata', '', '+05:30', 'Asia/Kolkata/Extra/Deep', 'UTC '])(
    'rejects %j',
    (zone) => {
      expect(isIanaTimeZone(zone)).toBe(false);
    },
  );
});

describe('TenantSettingsPatch', () => {
  it('accepts the S03-AC-007 settings', () => {
    const patch = {
      timezone: 'Asia/Kolkata',
      defaultLanguage: 'en',
      dateFormat: 'DMY',
      orgName: 'Northstar Industrial Systems (synthetic)',
    };
    expect(TenantSettingsPatch.parse(patch)).toEqual(patch);
  });

  it('reports an unknown zone at timezone', () => {
    expect(paths(TenantSettingsPatch, { timezone: 'Mars/Base' })).toEqual(['timezone']);
  });

  it('rejects an empty patch, unknown fields and unsupported values', () => {
    expect(TenantSettingsPatch.safeParse({}).success).toBe(false);
    expect(paths(TenantSettingsPatch, { environment: 'production' })).toEqual(['']);
    expect(paths(TenantSettingsPatch, { defaultLanguage: 'de' })).toEqual(['defaultLanguage']);
    expect(paths(TenantSettingsPatch, { timeFormat: 'H25' })).toEqual(['timeFormat']);
    expect(paths(TenantSettingsPatch, { weekStart: 8 })).toEqual(['weekStart']);
  });

  it('trims organization names and bounds them to 1–120 safe characters', () => {
    expect(zOrgName.parse('  Northstar  ')).toBe('Northstar');
    expect(zOrgName.safeParse('   ').success).toBe(false);
    expect(zOrgName.safeParse('x'.repeat(121)).success).toBe(false);
    expect(zOrgName.safeParse('x'.repeat(120)).success).toBe(true);
    expect(zOrgName.safeParse('North\u0007star').success).toBe(false);
  });
});

describe('EnvironmentOverrides (S03-DR-018)', () => {
  it('accepts the whitelisted keys only', () => {
    const overrides = { jiraIssueCreationEnabled: false, bannerText: 'Staging: synthetic data' };
    expect(EnvironmentOverrides.parse(overrides)).toEqual(overrides);
    expect(EnvironmentOverrides.safeParse({ webhooksEnabled: true }).success).toBe(false);
    expect(EnvironmentOverrides.safeParse({ bannerText: 'x'.repeat(141) }).success).toBe(false);
  });
});

describe('DemoDataOptions (S03-DR-019)', () => {
  it('takes up to ten unique demo namespaces', () => {
    expect(
      DemoDataOptions.safeParse({ enabled: true, namespacesAllowed: ['demo:northstar'] }),
    ).toMatchObject({ success: true });
    const tooMany = Array.from({ length: 11 }, (_, i) => `demo:n${String(i)}`);
    expect(DemoDataOptions.safeParse({ enabled: true, namespacesAllowed: tooMany }).success).toBe(
      false,
    );
    for (const name of ['northstar', 'demo:', 'demo:North', `demo:${'a'.repeat(41)}`]) {
      expect(DemoDataOptions.safeParse({ enabled: true, namespacesAllowed: [name] }).success).toBe(
        false,
      );
    }
    const twice = { enabled: true, namespacesAllowed: ['demo:a', 'demo:a'] };
    expect(DemoDataOptions.safeParse(twice).success).toBe(false);
  });

  it('defaults to on outside production', () => {
    expect(defaultDemoDataEnabled('development')).toBe(true);
    expect(defaultDemoDataEnabled('staging')).toBe(true);
    expect(defaultDemoDataEnabled('production')).toBe(false);
  });
});

describe('AppContextGrant (S03-DR-021)', () => {
  const grant = {
    grantId: '01JF3Z8Q4M7N2P5R6S9T0V1W2X',
    operationClass: 'JIRA_ISSUE_CREATE_LINK',
    scope: { kind: 'JIRA_PROJECT_ISSUE_TYPE', projectId: '10001', issueTypeId: '10004' },
    approvedBy: '557058:f58131cb-b67d-43c7-b30d-6b58d40bd077',
    approvedAt: '2026-12-11T09:30:00.000Z',
  };

  it('accepts both scope kinds', () => {
    expect(AppContextGrant.safeParse(grant).success).toBe(true);
    const register = {
      ...grant,
      operationClass: 'CONTEXT_REFRESH_BACKGROUND',
      scope: { kind: 'CONTEXT_REGISTER', registerKey: 'quality.ncr' },
    };
    expect(AppContextGrant.safeParse(register).success).toBe(true);
  });

  it('rejects classes that need no grant and malformed scopes', () => {
    expect(paths(AppContextGrant, { ...grant, operationClass: 'IMPORT_SOURCE' })).toEqual([
      'operationClass',
    ]);
    const badProject = { ...grant, scope: { ...grant.scope, projectId: 'PROJ' } };
    expect(paths(AppContextGrant, badProject)).toEqual(['scope.projectId']);
    const mixed = { ...grant, scope: { ...grant.scope, registerKey: 'quality.ncr' } };
    expect(AppContextGrant.safeParse(mixed).success).toBe(false);
  });
});

describe('TenantSettingsView (S03-DR-016)', () => {
  const presentation = {
    view: 'PRESENTATION',
    orgName: '',
    timezone: 'UTC',
    defaultLanguage: 'en',
    dateFormat: 'ISO_8601',
    timeFormat: 'H24',
    environment: 'development',
    demoDataEnabled: true,
  };

  it('keeps administrative fields out of the presentation subset', () => {
    expect(TenantSettingsView.safeParse(presentation).success).toBe(true);
    const leaked = { ...presentation, environmentOverrides: {} };
    expect(TenantSettingsView.safeParse(leaked).success).toBe(false);
  });

  it('accepts the full document', () => {
    const full = {
      ...presentation,
      view: 'FULL',
      weekStart: 1,
      aiAssistanceEnabled: false,
      demoNamespacesAllowed: [],
      appContextGrants: [],
      environmentOverrides: {},
      publicationPolicy: { requireIndependentReview: true, minIndependentApprovals: 1 },
      uninstallGraceDays: 30,
      revision: 1,
    };
    expect(TenantSettingsView.safeParse(full).success).toBe(true);
    expect(TenantSettingsView.safeParse({ ...full, uninstallGraceDays: 6 }).success).toBe(false);
    // The aggregate ID `updateTenantSettings` names in `expected`.
    const tenantId = 'tnt_01JF3Z8Q4M7N2P5R6S9T0V1W2X';
    expect(TenantSettingsView.safeParse({ ...full, tenantId }).success).toBe(true);
    expect(
      TenantSettingsView.safeParse({ ...full, tenantId: 'ins_01JF3Z8Q4M7N2P5R6S9T0V1W2X' }).success,
    ).toBe(false);
  });

  it('carries whether administration can be claimed, in either view', () => {
    const claimable = { ...presentation, administrationClaimable: true };
    expect(TenantSettingsView.safeParse(claimable).success).toBe(true);
    expect(
      TenantSettingsView.safeParse({ ...claimable, administrationClaimable: 'yes' }).success,
    ).toBe(false);
    // The subset never carries the aggregate ID: only managers update settings.
    const withId = { ...presentation, tenantId: 'tnt_01JF3Z8Q4M7N2P5R6S9T0V1W2X' };
    expect(TenantSettingsView.safeParse(withId).success).toBe(false);
  });
});
