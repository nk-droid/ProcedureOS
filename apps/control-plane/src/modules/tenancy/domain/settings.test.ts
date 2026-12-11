import {
  DEFAULT_PUBLICATION_POLICY,
  TenantSettingsFull,
  TenantSettingsPresentation,
  TenantSettingsUpdatedAuditPayload,
} from '@procedureos/contracts';
import type { TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  SETTING_DATA_CLASSES,
  auditedChanges,
  changedValues,
  fullView,
  presentationView,
  settingsChanges,
} from './settings.js';
import type { TenantSettings } from './settings.js';

const TENANT = 'tnt_01JF3Z8Q4M7N2P5R6S9T0V1W2X' as TenantId;

/** A freshly provisioned development tenant (migration 0005 defaults). */
const DEFAULTS: TenantSettings = {
  orgName: '',
  timezone: 'UTC',
  defaultLanguage: 'en',
  dateFormat: 'ISO_8601',
  timeFormat: 'H24',
  weekStart: 1,
  demoDataEnabled: true,
  demoNamespacesAllowed: [],
  aiAssistanceEnabled: false,
  appContextGrants: [],
  environmentOverrides: {},
  publicationPolicy: DEFAULT_PUBLICATION_POLICY,
  uninstallGraceDays: 30,
  revision: 1,
};

/** S03-AC-007. */
const NORTHSTAR = {
  timezone: 'Asia/Kolkata',
  defaultLanguage: 'en',
  dateFormat: 'DMY',
  orgName: 'Northstar Industrial Systems (synthetic)',
} as const;

describe('settingsChanges', () => {
  it('lists the settings a patch changes, in TENANT_SETTINGS_FIELDS order', () => {
    expect(settingsChanges(DEFAULTS, NORTHSTAR)).toEqual([
      { field: 'orgName', before: '', after: 'Northstar Industrial Systems (synthetic)' },
      { field: 'timezone', before: 'UTC', after: 'Asia/Kolkata' },
      { field: 'dateFormat', before: 'ISO_8601', after: 'DMY' },
    ]);
  });

  it('is empty when the patch repeats the stored values', () => {
    expect(settingsChanges(DEFAULTS, { timezone: 'UTC', weekStart: 1 })).toEqual([]);
  });

  it('turns into the values to write', () => {
    expect(changedValues(settingsChanges(DEFAULTS, { weekStart: 7, timeFormat: 'H24' }))).toEqual({
      weekStart: 7,
    });
  });
});

describe('auditedChanges (S03-DR-015)', () => {
  it('records before and after of every INTERNAL setting, the organization name included', () => {
    expect(Object.values(SETTING_DATA_CLASSES).every((c) => c === 'INTERNAL')).toBe(true);
    const changes = auditedChanges(settingsChanges(DEFAULTS, NORTHSTAR));
    expect(changes).toContainEqual({
      field: 'orgName',
      before: '',
      after: 'Northstar Industrial Systems (synthetic)',
    });
    expect(TenantSettingsUpdatedAuditPayload.safeParse({ revision: 2, changes }).success).toBe(
      true,
    );
  });

  it('names a more sensitive field without its values', () => {
    const changes = settingsChanges(DEFAULTS, { orgName: 'Acme', weekStart: 7 });
    const classes = { ...SETTING_DATA_CLASSES, orgName: 'CONFIDENTIAL' } as const;
    expect(auditedChanges(changes, classes)).toEqual([
      { field: 'orgName' },
      { field: 'weekStart', before: 1, after: 7 },
    ]);
  });
});

describe('settings views (S03-DR-016)', () => {
  it('gives every principal the presentation subset only', () => {
    const view = presentationView(DEFAULTS, 'development', true);
    expect(view).toEqual({
      view: 'PRESENTATION',
      orgName: '',
      timezone: 'UTC',
      defaultLanguage: 'en',
      dateFormat: 'ISO_8601',
      timeFormat: 'H24',
      environment: 'development',
      demoDataEnabled: true,
      administrationClaimable: true,
    });
    expect(TenantSettingsPresentation.safeParse(view).success).toBe(true);
  });

  it('gives managers the full document with the aggregate ID and revision', () => {
    const view = fullView({ ...DEFAULTS, revision: 4 }, TENANT, 'production');
    expect(view).toMatchObject({
      view: 'FULL',
      tenantId: TENANT,
      environment: 'production',
      revision: 4,
      publicationPolicy: DEFAULT_PUBLICATION_POLICY,
    });
    expect(view).not.toHaveProperty('administrationClaimable');
    expect(TenantSettingsFull.safeParse(view).success).toBe(true);
  });
});
