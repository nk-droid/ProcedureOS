import {
  DEFAULT_ROLE_TEMPLATES,
  PERMISSION_CATALOG,
  PERMISSION_KEYS,
  TENANT_ADMIN_IMPLIES,
  parseDeepLink,
} from '@procedureos/contracts';
import type { CapabilityState, PermissionKey, RoleTemplateKey } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { isMessageId } from '../../i18n/messages.js';
import { NAV_ITEM_KEYS, NAV_MODEL, navKeyForRoute, selectNavItems } from '../navModel.js';
import type { NavContribution, NavItemKey, TenantCapabilities } from '../navModel.js';

/** The permissions S03 evaluates for `includeTenant` today: TENANT resource kind only. */
const TENANT_LEVEL = new Set<PermissionKey>(
  PERMISSION_CATALOG.filter((p) => (p.resourceKinds as readonly string[]).includes('TENANT')).map(
    (p) => p.key,
  ),
);

function grantedKeys(template: RoleTemplateKey): Set<PermissionKey> {
  const keys = new Set(DEFAULT_ROLE_TEMPLATES[template].map((grant) => grant.key));
  if (keys.has('tenant.admin')) for (const key of TENANT_ADMIN_IMPLIES) keys.add(key);
  return keys;
}

/** A capability map as S03 returns it for a principal holding one default template. */
function capsFor(template: RoleTemplateKey, evaluated: ReadonlySet<PermissionKey>) {
  const granted = grantedKeys(template);
  const tenant: Partial<Record<PermissionKey, CapabilityState>> = {};
  for (const key of evaluated) tenant[key] = granted.has(key) ? 'ALLOWED' : 'DENIED';
  return { tenant } satisfies TenantCapabilities;
}

const keysOf = (caps: TenantCapabilities | undefined, contributions?: NavContribution[]) =>
  selectNavItems(caps, contributions).items.map((item) => item.key);

describe('NAV_MODEL (S17-DR-018)', () => {
  it('has the 11 SRS §14.1 items in order, each with catalog labels and valid routes', () => {
    expect(NAV_MODEL.map((item) => item.key)).toEqual([...NAV_ITEM_KEYS]);
    expect(NAV_MODEL).toHaveLength(11);
    for (const item of NAV_MODEL) {
      expect(isMessageId(item.labelId)).toBe(true);
      expect(parseDeepLink(item.to)?.route).toBe(item.route);
      for (const sub of item.sub) {
        expect(isMessageId(sub.labelId)).toBe(true);
        expect(parseDeepLink(sub.to)).not.toBeNull();
      }
    }
  });

  it('maps every area route to its item', () => {
    for (const item of NAV_MODEL) {
      const link = parseDeepLink(item.to);
      expect(link === null ? undefined : navKeyForRoute(link)).toBe(item.key);
    }
  });
});

describe('selectNavItems with S03 tenant-level capabilities (role-template fixtures)', () => {
  it.each<[RoleTemplateKey, NavItemKey[]]>([
    ['ORG_ADMIN', ['overview', 'integrations', 'admin']],
    ['INTEGRATION_ADMIN', ['overview', 'integrations']],
    ['PROCEDURE_OWNER', ['overview', 'designer', 'deviations', 'evidenceAudit']],
    ['PROCEDURE_AUTHOR', ['overview', 'designer']],
    ['PROCEDURE_REVIEWER', ['overview']],
    ['PUBLISHER_CONTROL_OWNER', ['overview', 'deviations', 'evidenceAudit']],
    ['OPERATIONS_MANAGER', ['overview']],
    ['PARTICIPANT', ['overview']],
    ['APPROVER', ['overview']],
    ['AUDITOR', ['overview', 'deviations', 'evidenceAudit']],
    ['PROCESS_ANALYST', ['overview', 'admin']],
  ])('%s sees %j', (template, expected) => {
    expect(keysOf(capsFor(template, TENANT_LEVEL))).toEqual(expected);
  });
});

describe('selectNavItems once every key is evaluated tenant-wide (design intent)', () => {
  const ALL = new Set(PERMISSION_KEYS);
  it.each<[RoleTemplateKey, NavItemKey[]]>([
    ['ORG_ADMIN', ['overview', 'library', 'integrations', 'admin']],
    ['PARTICIPANT', ['overview', 'library', 'executions', 'tasks', 'deviations']],
    [
      'APPROVER',
      ['overview', 'library', 'executions', 'tasks', 'approvals', 'deviations', 'evidenceAudit'],
    ],
    ['PROCEDURE_REVIEWER', ['overview', 'library', 'designer']],
    // Process Intelligence (analytics.read) is R2: hidden in this release.
    ['PROCESS_ANALYST', ['overview', 'library', 'executions', 'tasks', 'admin']],
  ])('%s sees %j', (template, expected) => {
    expect(keysOf(capsFor(template, ALL))).toEqual(expected);
  });

  it('filters sub-navigation by its own rule', () => {
    const library = selectNavItems(capsFor('PARTICIPANT', ALL)).items.find(
      (item) => item.key === 'library',
    );
    expect(library?.sub.map((sub) => sub.key)).toEqual(['procedures']);
    const owner = selectNavItems(capsFor('PROCEDURE_OWNER', ALL)).items.find(
      (item) => item.key === 'library',
    );
    expect(owner?.sub.map((sub) => sub.key)).toEqual(['procedures', 'sources', 'changes']);
  });

  it('filters the admin side navigation per section (T17-018)', () => {
    const adminSub = (template: RoleTemplateKey) =>
      selectNavItems(capsFor(template, ALL))
        .items.find((item) => item.key === 'admin')
        ?.sub.map((sub) => sub.key);
    expect(adminSub('ORG_ADMIN')).toEqual([
      'installation',
      'scopes',
      'products',
      'graph',
      'agents',
      'sources',
      'jobs',
      'health',
      'retention',
      'audit',
      'settings',
      'roles',
      'sample-data',
    ]);
    // An analyst reaches the console through validation only.
    expect(adminSub('PROCESS_ANALYST')).toEqual(['validation']);
    expect(keysOf({ tenant: { 'roles.manage': 'ALLOWED' } })).toContain('admin');
    expect(
      selectNavItems({ tenant: { 'roles.manage': 'ALLOWED' } })
        .items.find((item) => item.key === 'admin')
        ?.sub.map((sub) => sub.key),
    ).toEqual(['roles']);
    // Jobs reads S02 job health and dead letters, which need tenant.admin itself.
    const integrationsSub = selectNavItems({
      tenant: { 'roles.manage': 'ALLOWED', 'integrations.manage': 'ALLOWED' },
    })
      .items.find((item) => item.key === 'admin')
      ?.sub.map((sub) => sub.key);
    expect(integrationsSub).toContain('health');
    expect(integrationsSub).not.toContain('jobs');
  });
});

describe('selectNavItems edge cases', () => {
  it('falls back to Overview and My Tasks with a banner when capabilities fail (E-02)', () => {
    expect(selectNavItems(undefined)).toMatchObject({ limited: true });
    expect(keysOf(undefined)).toEqual(['overview', 'tasks']);
  });

  it('treats DENIED, SOD_BLOCKED, REQUIRES_DELEGATION and INDETERMINATE as not allowed', () => {
    for (const state of [
      'DENIED',
      'SOD_BLOCKED',
      'REQUIRES_DELEGATION',
      'INDETERMINATE',
    ] as const) {
      expect(keysOf({ tenant: { 'tenant.admin': state, 'integrations.manage': state } })).toEqual([
        'overview',
      ]);
    }
  });

  it('adds an industry sub-item only under a visible parent and with its permission', () => {
    const qualifications: NavContribution = {
      parent: 'executions',
      item: {
        key: 'qualifications',
        labelId: 'pos.route.qualifications.title',
        to: '/qualifications',
        anyOf: ['qualification.read'],
      },
    };
    const withRead = selectNavItems(
      {
        tenant: { 'execution.read': 'ALLOWED', 'qualification.read': 'ALLOWED' },
      },
      [qualifications],
    );
    expect(
      withRead.items.find((item) => item.key === 'executions')?.sub.map((sub) => sub.key),
    ).toEqual(['executions', 'qualifications']);
    const without = selectNavItems({ tenant: { 'execution.read': 'ALLOWED' } }, [qualifications]);
    expect(
      without.items.find((item) => item.key === 'executions')?.sub.map((sub) => sub.key),
    ).toEqual(['executions']);
  });
});
