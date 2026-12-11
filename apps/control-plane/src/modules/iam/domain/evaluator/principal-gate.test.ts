import { CONTROLLED_PERMISSIONS, PERMISSION_KEYS, PRINCIPAL_POLICY } from '@procedureos/contracts';
import type { PermissionKey, Principal } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { operationClassOf, permissionRule, principalGate } from './principal-gate.js';

const U = 'acc-u';
const user: Principal = { type: 'USER', accountId: U };
const agent: Principal = {
  type: 'AGENT_ON_BEHALF_OF_USER',
  accountId: U,
  agent: 'MCP',
  toolKey: 't',
};
const app: Principal = { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' };
const job: Principal = { type: 'SYSTEM_JOB', jobKey: 'applyMigration', onBehalfOf: U };

const gate = (principal: Principal, permission: PermissionKey, controlled = false) =>
  principalGate({ principal, permission, controlled });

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
});
