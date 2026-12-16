import {
  DEFAULT_ROLE_TEMPLATES,
  PERMISSION_KEYS,
  TENANT_ADMIN_IMPLIES,
  parseDeepLink,
} from '@procedureos/contracts';
import type { PermissionKey, RoleTemplateKey, TenantCapabilityState } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { isMessageId } from '../../i18n/messages.js';
import { NAV_ITEM_KEYS, NAV_MODEL, navKeyForRoute, selectNavItems } from '../navModel.js';
import type { NavContribution, NavItemKey, TenantCapabilities } from '../navModel.js';

/**
 * A capability map as S03 answers `includeTenant` (design §5.7) for a principal holding default
 * templates at tenant scope: `ALLOWED` through a grant without a constraint, `CONDITIONAL` through
 * a constrained grant only (OWNED, PARTICIPATING, ASSIGNED, SELF), `DENIED` without one.
 */
function capsFor(...templates: readonly RoleTemplateKey[]): TenantCapabilities {
  const tenant: Partial<Record<PermissionKey, TenantCapabilityState>> = {};
  for (const key of PERMISSION_KEYS) tenant[key] = 'DENIED';
  for (const template of templates) {
    for (const grant of DEFAULT_ROLE_TEMPLATES[template]) {
      const implied = grant.key === 'tenant.admin' ? TENANT_ADMIN_IMPLIES : [];
      for (const key of [grant.key, ...implied]) {
        const state = key !== grant.key || grant.constraint === 'ANY' ? 'ALLOWED' : 'CONDITIONAL';
        if (tenant[key] !== 'ALLOWED') tenant[key] = state;
      }
    }
  }
  return { tenant };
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
    ['ORG_ADMIN', ['overview', 'library', 'integrations', 'admin']],
    ['INTEGRATION_ADMIN', ['overview', 'library', 'integrations']],
    [
      'PROCEDURE_OWNER',
      ['overview', 'library', 'designer', 'executions', 'tasks', 'deviations', 'evidenceAudit'],
    ],
    ['PROCEDURE_AUTHOR', ['overview', 'library', 'designer']],
    ['PROCEDURE_REVIEWER', ['overview', 'library', 'designer']],
    [
      'PUBLISHER_CONTROL_OWNER',
      [
        'overview',
        'library',
        'designer',
        'executions',
        'tasks',
        'approvals',
        'deviations',
        'evidenceAudit',
      ],
    ],
    [
      'OPERATIONS_MANAGER',
      ['overview', 'library', 'executions', 'tasks', 'deviations', 'evidenceAudit'],
    ],
    // PARTICIPATING and ASSIGNED grants: CONDITIONAL, still offered.
    ['PARTICIPANT', ['overview', 'library', 'executions', 'tasks', 'deviations']],
    [
      'APPROVER',
      ['overview', 'library', 'executions', 'tasks', 'approvals', 'deviations', 'evidenceAudit'],
    ],
    ['AUDITOR', ['overview', 'library', 'executions', 'tasks', 'deviations', 'evidenceAudit']],
    // Process Intelligence (analytics.read) is R2: hidden in this release.
    ['PROCESS_ANALYST', ['overview', 'library', 'executions', 'tasks', 'admin']],
  ])('%s sees %j', (template, expected) => {
    expect(keysOf(capsFor(template))).toEqual(expected);
  });
});

/**
 * The COMPACT_3 personas of the recorded demo (docs/DEMO-FIXTURES.md Part B; platform roles from
 * `pnpm seed procedureos-plan`). Each must reach the screens of its beats from the menu: inside
 * Forge there is no address bar.
 */
describe('selectNavItems for the COMPACT_3 demo personas', () => {
  const PERSONAS = {
    // Requester and author: imports the SOP, drafts the procedure, starts and works the run.
    U1: capsFor('PROCEDURE_AUTHOR', 'PROCEDURE_OWNER', 'PARTICIPANT'),
    // Procedure reviewer, quality reviewer and finance approver: only the runs it takes part in.
    U2: capsFor('PROCEDURE_REVIEWER', 'APPROVER'),
    // Publisher and control owner: publishes, approves, records the qualification decision.
    U3: capsFor('PUBLISHER_CONTROL_OWNER', 'APPROVER'),
    // The tenant administrator who claimed administration and assigns the roles.
    admin: capsFor('ORG_ADMIN'),
  } satisfies Record<string, TenantCapabilities>;

  const subOf = (caps: TenantCapabilities, key: NavItemKey) =>
    selectNavItems(caps)
      .items.find((item) => item.key === key)
      ?.sub.map((sub) => sub.key);

  it.each<[keyof typeof PERSONAS, NavItemKey[]]>([
    [
      'U1',
      ['overview', 'library', 'designer', 'executions', 'tasks', 'deviations', 'evidenceAudit'],
    ],
    [
      'U2',
      [
        'overview',
        'library',
        'designer',
        'executions',
        'tasks',
        'approvals',
        'deviations',
        'evidenceAudit',
      ],
    ],
    [
      'U3',
      [
        'overview',
        'library',
        'designer',
        'executions',
        'tasks',
        'approvals',
        'deviations',
        'evidenceAudit',
      ],
    ],
    ['admin', ['overview', 'library', 'integrations', 'admin']],
  ])('%s sees %j', (persona, expected) => {
    expect(keysOf(PERSONAS[persona])).toEqual(expected);
  });

  it('gives U1 Sources and Procedures (beats 2, 3, 7) and the run list (beats 4, 6)', () => {
    expect(PERSONAS.U1.tenant['execution.read']).toBe('CONDITIONAL');
    expect(subOf(PERSONAS.U1, 'library')).toEqual(['procedures', 'sources', 'changes']);
    expect(subOf(PERSONAS.U1, 'executions')).toEqual(['executions']);
    expect(keysOf(PERSONAS.U1)).not.toContain('approvals');
  });

  it('gives U2 Procedures for the review (beat 3) and its runs and approvals (beat 6)', () => {
    expect(PERSONAS.U2.tenant['execution.read']).toBe('CONDITIONAL');
    expect(subOf(PERSONAS.U2, 'library')).toEqual(['procedures']);
    expect(subOf(PERSONAS.U2, 'executions')).toEqual(['executions']);
    expect(keysOf(PERSONAS.U2)).toContain('approvals');
  });

  it('gives U3 Procedures to publish (beats 3, 7) and every run (beats 5, 6)', () => {
    expect(PERSONAS.U3.tenant['execution.read']).toBe('ALLOWED');
    expect(subOf(PERSONAS.U3, 'library')).toEqual(['procedures', 'sources', 'changes']);
    expect(subOf(PERSONAS.U3, 'executions')).toEqual(['executions']);
  });

  it('gives the administrator Roles and Sample data, and no run work', () => {
    expect(subOf(PERSONAS.admin, 'admin')).toEqual(
      expect.arrayContaining(['roles', 'settings', 'sample-data']),
    );
    expect(keysOf(PERSONAS.admin)).not.toContain('executions');
  });
});

describe('selectNavItems sub-navigation', () => {
  it('filters sub-navigation by its own rule', () => {
    const library = selectNavItems(capsFor('PARTICIPANT')).items.find(
      (item) => item.key === 'library',
    );
    expect(library?.sub.map((sub) => sub.key)).toEqual(['procedures']);
    const owner = selectNavItems(capsFor('PROCEDURE_OWNER')).items.find(
      (item) => item.key === 'library',
    );
    expect(owner?.sub.map((sub) => sub.key)).toEqual(['procedures', 'sources', 'changes']);
  });

  it('filters the admin side navigation per section (T17-018)', () => {
    const adminSub = (template: RoleTemplateKey) =>
      selectNavItems(capsFor(template))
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

  it('offers an area to a CONDITIONAL grant, which admits only some of its resources', () => {
    expect(keysOf({ tenant: { 'approval.decide': 'CONDITIONAL' } })).toEqual([
      'overview',
      'approvals',
    ]);
    expect(
      selectNavItems({ tenant: { 'procedure.read': 'ALLOWED', 'procedure.own': 'CONDITIONAL' } })
        .items.find((item) => item.key === 'library')
        ?.sub.map((sub) => sub.key),
    ).toEqual(['procedures', 'sources']);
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
