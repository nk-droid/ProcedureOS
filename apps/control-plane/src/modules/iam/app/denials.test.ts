import type { AuthzDecision, ResourceKind, ResourceRef, Tx } from '@procedureos/contracts';
import { StageRejection } from '@procedureos/kernel';
import {
  FakeAuthorizationService,
  TEST_TENANT_ID,
  trustedContext,
} from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { denialRejection, isVisible, shapeDenialFor } from './denials.js';

const ctx = trustedContext();
const RUN: ResourceRef = { kind: 'EXECUTION', id: 'run_01JF0000000000000000000005' };
const denied: AuthzDecision = {
  allowed: false,
  code: 'FORBIDDEN',
  policyVersionId: 'apv_test_1',
  evaluatedPrincipal: 'user:account-0001',
  reasons: ['NO_GRANT'],
};

describe('isVisible', () => {
  it('checks the kind’s read permission as a non-controlled check in the caller’s tx', async () => {
    const authz = new FakeAuthorizationService().allow('execution.read', RUN);
    const tx = {} as Tx;
    expect(await isVisible(authz, ctx, RUN, undefined, { tx, controlled: true })).toBe(true);
    expect(authz.calls.map((c) => [c.action, c.inTx, c.controlled])).toEqual([
      ['execution.read', true, false],
    ]);
    expect(await isVisible(new FakeAuthorizationService(), ctx, RUN, undefined)).toBe(false);
  });

  it('shows only the caller’s own tenant and never a kind without a read mapping', async () => {
    const authz = new FakeAuthorizationService();
    expect(await isVisible(authz, ctx, { kind: 'TENANT', id: TEST_TENANT_ID }, undefined)).toBe(
      true,
    );
    const foreign = { kind: 'TENANT', id: 'tnt_01JF0000000000000000000099' } as const;
    expect(await isVisible(authz, ctx, foreign, undefined)).toBe(false);
    const unmapped = { kind: 'LEGACY' as ResourceKind, id: 'x' };
    expect(await isVisible(authz, ctx, unmapped, undefined)).toBe(false);
    expect(authz.calls).toEqual([]);
  });
});

describe('shapeDenialFor (S03-AC-023)', () => {
  it('conceals a resource the caller cannot read', async () => {
    const shaped = await shapeDenialFor(new FakeAuthorizationService(), ctx, {
      decision: denied,
      permission: 'execution.manage',
      resource: RUN,
    });
    expect([shaped.code, shaped.messageKey]).toEqual(['NOT_FOUND', 'pos.error.notFound']);
  });

  it('explains a denial on a resource the caller can read', async () => {
    const authz = new FakeAuthorizationService().allow('execution.read');
    const shaped = await shapeDenialFor(authz, ctx, {
      decision: denied,
      permission: 'execution.manage',
      resource: RUN,
    });
    expect(shaped).toMatchObject({
      code: 'FORBIDDEN',
      messageKey: 'pos.authz.noGrant',
      remediation: {
        kind: 'CONTACT_ROLE',
        messageKey: 'pos.authz.noGrantRemediation',
        roleKey: 'OPERATIONS_MANAGER',
      },
    });
  });
});

describe('denialRejection', () => {
  it('carries the text and remediation to the client and the reasons to the audit', async () => {
    const authz = new FakeAuthorizationService().allow('execution.read');
    const check = { decision: denied, permission: 'execution.manage', resource: RUN } as const;
    const rejection = denialRejection(await shapeDenialFor(authz, ctx, check), denied);
    expect(rejection).toBeInstanceOf(StageRejection);
    expect(rejection).toMatchObject({
      stage: 'S9',
      code: 'FORBIDDEN',
      messageKey: 'pos.authz.noGrant',
      remediation: { roleKey: 'OPERATIONS_MANAGER' },
      reason: 'DENIED',
      authz: { policyVersionId: 'apv_test_1', reasons: ['NO_GRANT'] },
    });

    const concealed = denialRejection(
      await shapeDenialFor(new FakeAuthorizationService(), ctx, check),
      denied,
    );
    expect([concealed.code, concealed.remediation, concealed.reason]).toEqual([
      'NOT_FOUND',
      undefined,
      'CONCEALED',
    ]);
  });
});
