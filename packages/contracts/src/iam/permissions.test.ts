import { describe, expect, it } from 'vitest';
import {
  CONTROLLED_PERMISSIONS,
  DELEGABLE_PERMISSIONS,
  PERMISSION_CATALOG,
  PERMISSION_KEYS,
  READ_PERMISSION_BY_RESOURCE_KIND,
  ROLE_TEMPLATE_KEYS,
  TENANT_ADMIN_IMPLIES,
  isPermissionKey,
  permissionMeta,
} from './permissions.js';
import type { PermissionMeta, RoleTemplateKey } from './permissions.js';
import { RESOURCE_KINDS } from './resource.js';
import { DEFAULT_ROLE_TEMPLATES, ROLE_TEMPLATE_VERSION } from './templates.js';

/** S00 §13, verbatim. A drift here must be an explicit catalog decision (PRG-CC). */
const S00_PERMISSION_KEYS = [
  'tenant.admin',
  'tenant.settings.manage',
  'roles.manage',
  'integrations.manage',
  'retention.manage',
  'demo.manage',
  'procedure.read',
  'procedure.create',
  'procedure.author',
  'procedure.review',
  'procedure.publish',
  'procedure.own',
  'source.import',
  'source.refresh',
  'source.clause.review',
  'test.run',
  'sandbox.compare',
  'decision.replay',
  'execution.start',
  'execution.read',
  'execution.manage',
  'execution.terminate',
  'approval.decide',
  'evidence.submit',
  'evidence.assess',
  'evidence.replace',
  'evidence.delete',
  'deviation.raise',
  'deviation.classify',
  'waiver.request',
  'waiver.decide',
  'qualification.read',
  'qualification.decide',
  'qualification.apply',
  'qualification.reconcile',
  'scope.resolve.override',
  'change.classify',
  'change.assess',
  'change.dispose',
  'hold.place',
  'hold.release',
  'migration.plan',
  'migration.approve',
  'audit.read',
  'dossier.export',
  'analytics.read',
  'analytics.propose',
  'validation.manage',
  'claims.publish',
  'agent.use',
];

const grants = (template: RoleTemplateKey) =>
  DEFAULT_ROLE_TEMPLATES[template].map((g) =>
    g.constraint === 'ANY' ? g.key : `${g.key}:${g.constraint}`,
  );

describe('permission catalog (S03-DR-030–035)', () => {
  it('contains exactly the 50 S00 keys, once each', () => {
    expect(PERMISSION_KEYS).toHaveLength(50);
    expect(new Set(PERMISSION_KEYS).size).toBe(50);
    expect([...PERMISSION_KEYS].sort()).toEqual([...S00_PERMISSION_KEYS].sort());
    expect(isPermissionKey('procedure.publish')).toBe(true);
    expect(isPermissionKey('procedure.delete')).toBe(false);
  });

  it('marks exactly the S03-DR-034 permissions as controlled', () => {
    expect([...CONTROLLED_PERMISSIONS].sort()).toEqual(
      [
        'procedure.review',
        'procedure.publish',
        'approval.decide',
        'evidence.assess',
        'deviation.classify',
        'waiver.decide',
        'qualification.decide',
        'qualification.apply',
        'scope.resolve.override',
        'change.classify',
        'change.dispose',
        'hold.place',
        'hold.release',
        'migration.approve',
        'execution.terminate',
      ].sort(),
    );
  });

  it('declares resource kinds and distinct constraints for every key', () => {
    const catalog: readonly PermissionMeta[] = PERMISSION_CATALOG;
    const problems = catalog.flatMap((p) => [
      ...(p.resourceKinds.length === 0 ? [`${p.key}: no resource kinds`] : []),
      ...p.resourceKinds
        .filter((k) => !(RESOURCE_KINDS as readonly string[]).includes(k))
        .map((k) => `${p.key}: unknown kind ${k}`),
      ...(new Set(p.constraints).size === p.constraints.length ? [] : [`${p.key}: duplicates`]),
      ...(p.meaning === '' ? [`${p.key}: no meaning`] : []),
    ]);
    expect(problems).toEqual([]);
    expect(permissionMeta('approval.decide').sodRules).toContain('REQUESTER_SELF_APPROVAL');
  });

  it('keeps tenant.admin administrative: implied keys and grants carry nothing controlled', () => {
    expect(TENANT_ADMIN_IMPLIES.filter((k) => CONTROLLED_PERMISSIONS.includes(k))).toEqual([]);
    const controlledWithAdmin = ROLE_TEMPLATE_KEYS.filter((template) =>
      DEFAULT_ROLE_TEMPLATES[template].some((g) => g.key === 'tenant.admin'),
    ).flatMap((template) =>
      DEFAULT_ROLE_TEMPLATES[template]
        .filter((g) => CONTROLLED_PERMISSIONS.includes(g.key))
        .map((g) => `${template} ${g.key}`),
    );
    expect(controlledWithAdmin).toEqual([]);
  });

  it('excludes administrative keys, claims.publish and agent.use from delegation', () => {
    expect(DELEGABLE_PERMISSIONS).toHaveLength(42);
    for (const key of [
      'tenant.admin',
      'tenant.settings.manage',
      'roles.manage',
      'integrations.manage',
      'retention.manage',
      'demo.manage',
      'claims.publish',
      'agent.use',
    ] as const) {
      expect(DELEGABLE_PERMISSIONS).not.toContain(key);
    }
  });

  it('maps every resource kind to its read permission', () => {
    expect(Object.keys(READ_PERMISSION_BY_RESOURCE_KIND).sort()).toEqual(
      [...RESOURCE_KINDS].sort(),
    );
    expect(READ_PERMISSION_BY_RESOURCE_KIND.TENANT).toBeNull();
    expect(READ_PERMISSION_BY_RESOURCE_KIND.APPROVAL).toBe('execution.read');
  });
});

describe('default role templates (S03-DR-032, design §4.4)', () => {
  it('grants only constraints the permission allows', () => {
    expect(ROLE_TEMPLATE_VERSION).toBe(1);
    const problems = ROLE_TEMPLATE_KEYS.flatMap((template) => [
      ...(DEFAULT_ROLE_TEMPLATES[template].length === 0 ? [`${template}: empty`] : []),
      ...DEFAULT_ROLE_TEMPLATES[template]
        .filter((g) => !permissionMeta(g.key).constraints.includes(g.constraint))
        .map((g) => `${template} ${g.key}:${g.constraint}`),
    ]);
    expect(problems).toEqual([]);
  });

  it('gives every template procedure.read', () => {
    expect(ROLE_TEMPLATE_KEYS.filter((t) => !grants(t).includes('procedure.read'))).toEqual([]);
  });

  it.each([
    [
      'ORG_ADMIN',
      [
        'tenant.admin',
        'tenant.settings.manage',
        'roles.manage',
        'integrations.manage',
        'retention.manage',
        'demo.manage',
        'procedure.read',
      ],
    ],
    [
      'INTEGRATION_ADMIN',
      ['integrations.manage', 'procedure.read', 'source.refresh', 'qualification.reconcile'],
    ],
    [
      'PARTICIPANT',
      [
        'procedure.read',
        'execution.start',
        'execution.read:PARTICIPATING',
        'evidence.submit:ASSIGNED',
        'evidence.replace:SELF',
        'evidence.delete:SELF',
        'deviation.raise:PARTICIPATING',
        'waiver.request:PARTICIPATING',
        'qualification.read:PARTICIPATING',
        'agent.use',
      ],
    ],
    [
      'APPROVER',
      [
        'procedure.read',
        'execution.read:PARTICIPATING',
        'approval.decide',
        'evidence.submit:ASSIGNED',
        'evidence.assess',
        'deviation.raise:PARTICIPATING',
        'qualification.read:PARTICIPATING',
        'qualification.decide',
        'agent.use',
      ],
    ],
    [
      'AUDITOR',
      [
        'procedure.read',
        'decision.replay',
        'execution.read',
        'qualification.read',
        'audit.read',
        'dossier.export',
        'analytics.read',
        'agent.use',
      ],
    ],
  ] as const)('%s matches the design table', (template, expected) => {
    expect(grants(template)).toEqual(expected);
  });
});
