import { CONTROLLED_PERMISSIONS, PERMISSION_KEYS, PRINCIPAL_POLICY } from '@procedureos/contracts';
import type {
  CorrelationId,
  Instant,
  PermissionKey,
  Principal,
  PrefixedId,
  TenantId,
} from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  CONTINUATION_MAX_AGE_MS,
  checkContinuation,
  operationClassOf,
  permissionRule,
  principalGate,
} from './principal-gate.js';
import type { ContinuationEvidence, ContinuationOrigin } from './principal-gate.js';

const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const U = 'acc-u';
const user: Principal = { type: 'USER', accountId: U };
const agent: Principal = {
  type: 'AGENT_ON_BEHALF_OF_USER',
  accountId: U,
  agent: 'MCP',
  toolKey: 't',
};
const app: Principal = { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' };
const job = { type: 'SYSTEM_JOB', jobKey: 'applyMigration', onBehalfOf: U } as const;

const gate = (
  principal: Principal,
  permission: PermissionKey,
  controlled = false,
  continuation?: ContinuationEvidence,
) => principalGate({ tenantId: TENANT, principal, permission, controlled, continuation, now: NOW });

const AUDIT_ID = 'aud_01JF0000000000000000000003' as PrefixedId<'aud'>;
const CORRELATION = 'cor_01JF0000000000000000000004' as CorrelationId;
const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString() as Instant;

const origin = (overrides: Partial<ContinuationOrigin> = {}): ContinuationOrigin => ({
  id: AUDIT_ID,
  tenantId: TENANT,
  kind: 'COMMAND',
  result: 'SUCCEEDED',
  controlled: true,
  principal: { type: 'USER', ref: U, onBehalfOf: null, agent: null, toolKey: null },
  evaluatedPrincipal: `user:${U}`,
  command: 'approveMigration',
  occurredAt: ago(60_000),
  ...overrides,
});

const evidence = (
  overrides: Partial<ContinuationEvidence> = {},
  command = 'applyMigration',
): ContinuationEvidence => ({
  ref: { command, auditEventId: AUDIT_ID, correlationId: CORRELATION },
  origin: origin(),
  originPermission: 'migration.approve',
  ...overrides,
});

const problemOf = (
  continuation: ContinuationEvidence | undefined,
  permission: PermissionKey = 'migration.approve',
  principal: Extract<Principal, { type: 'SYSTEM_JOB' }> = job,
) => {
  const check = checkContinuation({
    tenantId: TENANT,
    principal,
    permission,
    continuation,
    now: NOW,
  });
  return check.valid ? null : check.problem;
};

describe('operationClassOf', () => {
  it('classes controlled work as CONTROLLED_COMMAND and imports as IMPORT_SOURCE', () => {
    expect(operationClassOf('procedure.read', true)).toBe('CONTROLLED_COMMAND');
    expect(operationClassOf('source.import', false)).toBe('IMPORT_SOURCE');
    expect(operationClassOf('procedure.read', false)).toBeNull();
  });

  it('reads the CONTROLLED_COMMAND row for every controlled permission', () => {
    for (const permission of CONTROLLED_PERMISSIONS) {
      for (const type of ['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB'] as const) {
        expect(permissionRule(type, permission, true)).toBe(
          PRINCIPAL_POLICY.CONTROLLED_COMMAND[type],
        );
      }
    }
  });
});

describe('principalGate (S03-DR-043/044)', () => {
  it('evaluates users through their grants, controlled or not', () => {
    for (const permission of PERMISSION_KEYS) {
      expect(gate(user, permission)).toEqual({ kind: 'GRANTS', accountId: U, agentUse: false });
      expect(gate(user, permission, true)).toEqual({
        kind: 'GRANTS',
        accountId: U,
        agentUse: false,
      });
    }
  });

  it('denies agents controlled work and otherwise needs agent.use (S03-AC-020)', () => {
    expect(gate(agent, 'approval.decide', true)).toEqual({
      kind: 'DENY',
      reason: 'AGENT_CONTROLLED_ACTION',
    });
    expect(gate(agent, 'procedure.read')).toEqual({ kind: 'GRANTS', accountId: U, agentUse: true });
  });

  it('allows apps uncontrolled work only (S03-AC-021)', () => {
    expect(gate(app, 'source.refresh')).toEqual({ kind: 'ALLOW' });
    expect(gate(app, 'procedure.publish', true)).toEqual({
      kind: 'DENY',
      reason: 'PRINCIPAL_TYPE_NOT_PERMITTED',
    });
  });

  it('keeps imports in user context (S00 §7.4)', () => {
    expect(gate(user, 'source.import')).toEqual({ kind: 'GRANTS', accountId: U, agentUse: false });
    for (const principal of [agent, app, job]) {
      expect(gate(principal, 'source.import')).toEqual({
        kind: 'DENY',
        reason: 'PRINCIPAL_TYPE_NOT_PERMITTED',
      });
    }
  });

  it('denies a job without a continuation', () => {
    expect(gate(job, 'migration.approve', true)).toEqual({
      kind: 'DENY',
      reason: 'CONTINUATION_INVALID',
    });
    expect(gate(job, 'procedure.read')).toEqual({ kind: 'DENY', reason: 'CONTINUATION_INVALID' });
  });

  it('allows a job continuing an authorized decision, for the user who made it', () => {
    expect(gate(job, 'migration.approve', true, evidence())).toEqual({
      kind: 'ALLOW',
      onBehalfOfAccountId: U,
    });
    expect(gate(job, 'migration.approve', true, evidence({ origin: null }))).toEqual({
      kind: 'DENY',
      reason: 'CONTINUATION_INVALID',
    });
  });

  it('never lets a continuation stand in for another principal type', () => {
    for (const principal of [user, agent, app]) {
      expect(gate(principal, 'migration.approve', true, evidence()).kind).not.toBe('ALLOW');
    }
  });
});

describe('checkContinuation (S03-DR-044, P-15)', () => {
  it('accepts a registered continuation of a recent authorized user command', () => {
    expect(problemOf(evidence())).toBeNull();
    for (const [permission, command] of [
      ['qualification.decide', 'applyQualificationDecision'],
      ['change.dispose', 'applyChangeDisposition'],
      ['procedure.publish', 'materializePublishedVersion'],
    ] as const) {
      expect(problemOf(evidence({ originPermission: permission }, command), permission)).toBeNull();
    }
  });

  it('needs a continuation naming a CONTINUATIONS entry for the permission asked', () => {
    expect(problemOf(undefined)).toBe('NO_CONTINUATION');
    expect(problemOf(evidence({}, 'applyEverything'))).toBe('UNKNOWN_CONTINUATION');
    expect(problemOf(evidence(), 'roles.manage')).toBe('PERMISSION_MISMATCH');
  });

  it('needs the originating command in this tenant', () => {
    expect(problemOf(evidence({ origin: null }))).toBe('ORIGIN_NOT_FOUND');
    const foreign = origin({ tenantId: 'tnt_01JF0000000000000000000099' });
    expect(problemOf(evidence({ origin: foreign }))).toBe('ORIGIN_NOT_FOUND');
  });

  it('needs a successful, authorized controlled command by a user', () => {
    const notAuthorized = [
      origin({ kind: 'REJECTION' }),
      origin({ result: 'REJECTED' }),
      origin({ controlled: false }),
      origin({ evaluatedPrincipal: null }),
      origin({
        principal: {
          type: 'SYSTEM_JOB',
          ref: 'SYSTEM_JOB:x',
          onBehalfOf: U,
          agent: null,
          toolKey: null,
        },
      }),
    ];
    for (const event of notAuthorized) {
      expect(problemOf(evidence({ origin: event }))).toBe('ORIGIN_NOT_AUTHORIZED');
    }
  });

  it('needs the originating command to declare the continued permission', () => {
    expect(problemOf(evidence({ originPermission: null }))).toBe('ORIGIN_PERMISSION_MISMATCH');
    expect(problemOf(evidence({ originPermission: 'migration.plan' }))).toBe(
      'ORIGIN_PERMISSION_MISMATCH',
    );
  });

  it('needs the job to act for the user who decided', () => {
    const anonymous = { type: 'SYSTEM_JOB', jobKey: 'applyMigration' } as const;
    expect(problemOf(evidence(), 'migration.approve', anonymous)).toBe('ON_BEHALF_OF_MISMATCH');
    expect(problemOf(evidence(), 'migration.approve', { ...job, onBehalfOf: 'acc-other' })).toBe(
      'ON_BEHALF_OF_MISMATCH',
    );
  });

  it('expires 24 h after the decision', () => {
    const at = (ms: number) => evidence({ origin: origin({ occurredAt: ago(ms) }) });
    expect(problemOf(at(CONTINUATION_MAX_AGE_MS))).toBeNull();
    expect(problemOf(at(CONTINUATION_MAX_AGE_MS + 1))).toBe('EXPIRED');
    expect(problemOf(evidence({ origin: origin({ occurredAt: 'never' as Instant }) }))).toBe(
      'EXPIRED',
    );
  });
});
