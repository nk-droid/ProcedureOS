import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { StoredRoleMapping } from '../infra/role-mapping-repository.js';
import { mappingFacts, normalizedPermissions, requiredPermissionsFor } from './role-mappings.js';

const NOW = '2026-12-11T09:00:00.000Z' as Instant;

const mapping = (overrides: Partial<StoredRoleMapping> = {}): StoredRoleMapping => ({
  id: 'rmp_01JF3Z8Q4M7N2P5R6S9T0V1W2X',
  key: 'finance-approvers',
  name: 'Finance approvers',
  description: '',
  purpose: 'APPROVAL',
  requiredPermissions: ['approval.decide'],
  status: 'ACTIVE',
  createdBy: 'user:557058:admin',
  createdAt: new Date(NOW),
  updatedAt: new Date(NOW),
  revision: 1,
  ...overrides,
});

describe('required permissions (S03-DR-037)', () => {
  it('default per purpose when none are given', () => {
    expect(requiredPermissionsFor('APPROVAL')).toEqual(['approval.decide']);
    expect(requiredPermissionsFor('TASK')).toEqual([]);
    expect(requiredPermissionsFor('BOTH')).toEqual(['approval.decide']);
  });

  it('take the given keys as they are stored: deduplicated, in code-unit order', () => {
    expect(requiredPermissionsFor('TASK', [])).toEqual([]);
    expect(
      normalizedPermissions(['execution.read', 'approval.decide', 'execution.read', 'audit.read']),
    ).toEqual(['approval.decide', 'audit.read', 'execution.read']);
  });
});

describe('mappingFacts', () => {
  it('describe the mapping and whether membership can qualify for a controlled decision', () => {
    expect(mappingFacts(mapping(), NOW)).toEqual({
      kind: 'ROLE_MAPPING',
      mappingId: 'rmp_01JF3Z8Q4M7N2P5R6S9T0V1W2X',
      mappingKey: 'finance-approvers',
      grantsControlled: true,
      loadedAt: NOW,
      loadedBy: 'iam',
    });
    const task = mapping({ purpose: 'TASK', requiredPermissions: [] });
    const grantee = { type: 'GROUP' as const, id: 'grp-finance', memberAccountIds: ['557058:a'] };
    expect(mappingFacts(task, NOW, grantee)).toMatchObject({ grantsControlled: false, grantee });
  });
});
