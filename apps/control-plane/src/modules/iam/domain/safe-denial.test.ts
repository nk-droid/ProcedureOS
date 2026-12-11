import { ERROR_CATALOG, MESSAGES_EN, SOD_RULE_KEYS } from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  AuthzReason,
  ExecutionFacts,
  Instant,
  ResourceKind,
} from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  explainDenial,
  readCheckOf,
  shapeDenial,
  templateGranting,
  visibilityOf,
} from './safe-denial.js';

const NOW = '2026-12-11T10:00:00.000Z' as Instant;

const denial = (
  reasons: readonly AuthzReason[],
  code: NonNullable<AuthzDecision['code']> = 'FORBIDDEN',
): AuthzDecision => ({
  allowed: false,
  code,
  policyVersionId: 'apv_01JF0000000000000000000009',
  evaluatedPrincipal: 'user:acc-jane-requester',
  reasons,
});

/** Resource content a denial must never echo (S03-AC-023, S03-DR-050). */
const TOKENS = ['Acme', 'Steel', 'Jane', 'Bob', 'Weld', 'run-acme', 'acc-'];

const execution: ExecutionFacts = {
  runId: 'run-acme-steel-0001',
  procedureId: 'prc-weld-inspection',
  versionId: 'pv-weld-inspection-3',
  requesterAccountId: 'acc-jane-requester',
  initiatorAccountId: 'acc-jane-requester',
  ownerAccountIds: ['acc-bob-owner'],
  participantAccountIds: ['acc-bob-assignee'],
  procedureOwnerAccountIds: ['acc-bob-owner'],
  policies: { requesterSelfApproval: 'forbidden' },
};

/** Approval facts carrying titles and names as a careless loader might. */
const approval = {
  kind: 'APPROVAL',
  stepId: 'stp-acme-steel-weld',
  nodeId: 'acmeSteelWeldApproval',
  approvalRoleBinding: 'role-mapping:finance-approvers',
  requiredApprovals: 1,
  existingApprovals: [{ accountId: 'acc-bob-assignee', outcome: 'APPROVE' }],
  coveredPerformerAccountIds: ['acc-bob-assignee'],
  approversOfRelatedNodes: { acmeSteelWeldApproval: ['acc-jane-requester'] },
  execution,
  loadedAt: NOW,
  loadedBy: 'execution',
  title: 'Acme Steel weld inspection',
  supplierName: 'Acme Steel Works',
  assigneeDisplayName: 'Bob Assignee',
} as AuthzFacts;

const FORBIDDEN_REASONS: readonly AuthzReason[] = [
  'NO_GRANT',
  'CONSTRAINT_NOT_MET',
  'NOT_IN_ROLE_MAPPING',
  'ROLE_MAPPING_UNMAPPED',
  'PRINCIPAL_TYPE_NOT_PERMITTED',
  'AGENT_CONTROLLED_ACTION',
  'PRINCIPAL_INACTIVE',
  'TENANT_NOT_ACTIVE',
  'CONTINUATION_INVALID',
];
const DELEGATION_REASONS: readonly AuthzReason[] = [
  'DELEGATION_EXPIRED',
  'DELEGATION_REVOKED',
  'DELEGATION_OUT_OF_SCOPE',
  'DELEGATOR_LACKS_PERMISSION',
];

const EVERY_DENIAL: readonly AuthzDecision[] = [
  ...FORBIDDEN_REASONS.map((reason) => denial([reason])),
  ...DELEGATION_REASONS.map((reason) => denial([reason], 'DELEGATION_INVALID')),
  ...SOD_RULE_KEYS.map((rule) => denial([`SOD_${rule}`], 'SOD_VIOLATION')),
  denial([]),
];

describe('visibility (S03 design §6.3)', () => {
  it('reads the read-permission map', () => {
    expect(visibilityOf('APPROVAL')).toEqual({ kind: 'PERMISSION', permission: 'execution.read' });
    expect(visibilityOf('PROCEDURE_VERSION')).toEqual({
      kind: 'PERMISSION',
      permission: 'procedure.read',
    });
    expect(visibilityOf('TENANT')).toEqual({ kind: 'TENANT_MEMBER' });
  });

  it('treats a kind without a read mapping as invisible', () => {
    expect(visibilityOf('LEGACY_THING' as ResourceKind)).toEqual({ kind: 'NEVER' });
    expect(visibilityOf('toString' as ResourceKind)).toEqual({ kind: 'NEVER' });
  });

  it('decides the read check per resource', () => {
    const tenant = 'tnt_01JF0000000000000000000001';
    expect(readCheckOf({ kind: 'APPROVAL', id: 'apr_1' }, tenant)).toEqual({
      kind: 'CHECK',
      permission: 'execution.read',
    });
    expect(readCheckOf({ kind: 'TENANT', id: tenant }, tenant)).toEqual({ kind: 'VISIBLE' });
    expect(readCheckOf({ kind: 'TENANT', id: 'tnt_01JF0000000000000000000002' }, tenant)).toEqual({
      kind: 'HIDDEN',
    });
    expect(readCheckOf({ kind: 'LEGACY_THING' as ResourceKind, id: 'x' }, tenant)).toEqual({
      kind: 'HIDDEN',
    });
  });
});

describe('shapeDenial (S03-DR-050)', () => {
  it('answers an invisible resource exactly as a missing one', () => {
    const shaped = shapeDenial({
      decision: denial(['NO_GRANT']),
      permission: 'approval.decide',
      facts: approval,
      visible: false,
    });
    expect(shaped).toEqual({
      code: 'NOT_FOUND',
      messageKey: ERROR_CATALOG.NOT_FOUND.messageKey,
      message: MESSAGES_EN[ERROR_CATALOG.NOT_FOUND.messageKey],
      reason: 'CONCEALED',
    });
    expect('remediation' in shaped).toBe(false);
  });

  it.each([
    ...FORBIDDEN_REASONS.map((reason) => [reason, 'FORBIDDEN'] as const),
    ...DELEGATION_REASONS.map((reason) => [reason, 'DELEGATION_INVALID'] as const),
    ...SOD_RULE_KEYS.map((rule) => [`SOD_${rule}`, 'SOD_VIOLATION'] as const),
  ])('gives %s its own static text and remediation', (reason, code) => {
    const shaped = shapeDenial({
      decision: denial([reason], code),
      permission: 'approval.decide',
      facts: approval,
      visible: true,
    });
    if (shaped.code === 'NOT_FOUND') throw new Error('expected a visible denial');
    expect(shaped.code).toBe(code);
    expect(shaped.messageKey).toMatch(/^pos\.authz\.[a-z][a-zA-Z]+$/);
    expect(shaped.messageKey).not.toBe('pos.authz.denied');
    expect(shaped.message).toBe(MESSAGES_EN[shaped.messageKey]);
    expect(shaped.remediation.kind).toBe('CONTACT_ROLE');
    expect(shaped.remediation.messageKey).toBe(`${shaped.messageKey}Remediation`);
  });

  it('falls back to a generic text for unrecognized reasons', () => {
    const shaped = explainDenial({ decision: denial([]), permission: 'procedure.read' });
    expect([shaped.code, shaped.messageKey, shaped.remediation.messageKey]).toEqual([
      'FORBIDDEN',
      'pos.authz.denied',
      'pos.authz.deniedRemediation',
    ]);
  });

  it('refuses to shape an allowance', () => {
    const allowed: AuthzDecision = { ...denial(['GRANT_VIA_ROLE']), allowed: true };
    expect(() =>
      shapeDenial({ decision: allowed, permission: 'procedure.read', visible: true }),
    ).toThrow(RangeError);
  });
});

describe('remediation role key', () => {
  const roleKey = (reason: AuthzReason, permission: 'approval.decide' | 'execution.manage') =>
    explainDenial({ decision: denial([reason]), permission, facts: approval }).remediation.roleKey;

  it('names the role mapping the resource binds the permission to', () => {
    expect(roleKey('NOT_IN_ROLE_MAPPING', 'approval.decide')).toBe('finance-approvers');
    expect(roleKey('SOD_REQUESTER_SELF_APPROVAL', 'approval.decide')).toBe('finance-approvers');
  });

  it('otherwise names the least-privileged template granting the permission', () => {
    expect(roleKey('NO_GRANT', 'execution.manage')).toBe('OPERATIONS_MANAGER');
    expect(templateGranting('approval.decide')).toBe('APPROVER');
    expect(templateGranting('tenant.settings.manage')).toBe('ORG_ADMIN');
    // Granted unconstrained by several templates and OWNED by PROCEDURE_OWNER.
    expect(templateGranting('execution.read')).not.toBe('PROCEDURE_OWNER');
  });

  it('names an administrator for denials only an administrator can resolve', () => {
    for (const reason of ['ROLE_MAPPING_UNMAPPED', 'PRINCIPAL_INACTIVE', 'TENANT_NOT_ACTIVE']) {
      expect(roleKey(reason as AuthzReason, 'approval.decide')).toBe('ORG_ADMIN');
    }
  });
});

describe('no resource content in denials (S03-AC-023, INV-11)', () => {
  it.each(EVERY_DENIAL.map((decision) => [decision.reasons[0] ?? 'none', decision] as const))(
    '%s leaks no title, supplier or assignee',
    (_reason, decision) => {
      for (const visible of [true, false]) {
        const shaped = JSON.stringify(
          shapeDenial({ decision, permission: 'approval.decide', facts: approval, visible }),
        );
        for (const token of TOKENS) expect(shaped).not.toContain(token);
      }
    },
  );

  it('uses only catalog texts', () => {
    const texts = new Set<string>(Object.values(MESSAGES_EN));
    for (const decision of EVERY_DENIAL) {
      const shaped = explainDenial({ decision, permission: 'approval.decide', facts: approval });
      expect(texts.has(shaped.message)).toBe(true);
      expect(texts.has(MESSAGES_EN[shaped.remediation.messageKey])).toBe(true);
    }
  });
});
