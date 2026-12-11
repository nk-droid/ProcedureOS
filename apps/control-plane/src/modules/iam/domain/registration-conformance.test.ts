import { describe, expect, it } from 'vitest';
import { describeViolation, registrationViolations } from './registration-conformance.js';
import type { Registration } from './registration-conformance.js';

const command = (overrides: Partial<Registration>): Registration => ({
  kind: 'COMMAND',
  name: 'doThing',
  permission: 'procedure.author',
  controlled: false,
  allowedPrincipals: ['USER'],
  resolvesResource: true,
  ...overrides,
});
const query = (overrides: Partial<Registration>): Registration =>
  command({ kind: 'QUERY', allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'], ...overrides });

describe('registrationViolations (S03-DR-051)', () => {
  it('accepts registrations the policy allows', () => {
    expect(
      registrationViolations([
        command({ name: 'decideApproval', permission: 'approval.decide' }),
        command({
          name: 'refreshSource',
          permission: 'source.refresh',
          allowedPrincipals: ['APP'],
        }),
        command({ name: 'importSource', permission: 'source.import' }),
        command({
          name: 'updateSettings',
          permission: 'tenant.settings.manage',
          resolvesResource: false,
        }),
        query({ name: 'getProcedure', permission: 'procedure.read' }),
        // Kernel diagnostics name no permission; the kernel keeps them from modules.
        query({
          name: 'getSystemStatus',
          permission: null,
          allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB'],
          resolvesResource: false,
        }),
      ]),
    ).toEqual([]);
  });

  it('refuses controlled registrations for agents and apps (S03-AC-029)', () => {
    expect(
      registrationViolations([
        command({
          name: 'publishVersion',
          permission: 'procedure.publish',
          allowedPrincipals: ['USER', 'APP', 'AGENT_ON_BEHALF_OF_USER'],
        }),
        // Controlled by declaration, not by permission (S03-DR-034).
        command({ name: 'suspendVersion', controlled: true, allowedPrincipals: ['APP'] }),
      ]),
    ).toEqual([
      {
        kind: 'COMMAND',
        name: 'publishVersion',
        problem: 'PRINCIPAL_DENIED',
        principalType: 'APP',
        operationClass: 'CONTROLLED_COMMAND',
        rule: 'DENIED',
      },
      {
        kind: 'COMMAND',
        name: 'publishVersion',
        problem: 'PRINCIPAL_DENIED',
        principalType: 'AGENT_ON_BEHALF_OF_USER',
        operationClass: 'CONTROLLED_COMMAND',
        rule: 'DENIED',
      },
      {
        kind: 'COMMAND',
        name: 'suspendVersion',
        problem: 'PRINCIPAL_DENIED',
        principalType: 'APP',
        operationClass: 'CONTROLLED_COMMAND',
        rule: 'DENIED',
      },
    ]);
  });

  it('refuses queries on a controlled permission for agents, which the kernel does not check', () => {
    expect(
      registrationViolations([query({ name: 'previewApproval', permission: 'approval.decide' })]),
    ).toEqual([
      {
        kind: 'QUERY',
        name: 'previewApproval',
        problem: 'PRINCIPAL_DENIED',
        principalType: 'AGENT_ON_BEHALF_OF_USER',
        operationClass: 'CONTROLLED_COMMAND',
        rule: 'DENIED',
      },
    ]);
  });

  it('keeps imports to users (IMPORT_SOURCE)', () => {
    const violations = registrationViolations([
      command({
        name: 'importSource',
        permission: 'source.import',
        allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP'],
      }),
    ]);
    expect(
      violations.map((v) => (v.problem === 'PRINCIPAL_DENIED' ? v.principalType : '')),
    ).toEqual(['AGENT_ON_BEHALF_OF_USER', 'APP']);
  });

  it('admits jobs only to the declared continuation command of its permission', () => {
    const job = { allowedPrincipals: ['SYSTEM_JOB'] } as const;
    expect(
      registrationViolations([
        command({ name: 'applyMigration', permission: 'migration.approve', ...job }),
        command({ name: 'applyChangeDisposition', permission: 'change.dispose', ...job }),
      ]),
    ).toEqual([]);
    expect(
      registrationViolations([
        command({ name: 'approveMigration', permission: 'migration.approve', ...job }),
        command({ name: 'applyMigration', permission: 'migration.plan', ...job }),
        query({ name: 'applyMigration', permission: 'migration.approve', ...job }),
        command({ name: 'reindex', permission: 'procedure.author', ...job }),
      ]).map((v) => [v.kind, v.name, v.problem]),
    ).toEqual([
      ['COMMAND', 'approveMigration', 'UNDECLARED_CONTINUATION'],
      ['COMMAND', 'applyMigration', 'UNDECLARED_CONTINUATION'],
      ['QUERY', 'applyMigration', 'UNDECLARED_CONTINUATION'],
      ['COMMAND', 'reindex', 'UNDECLARED_CONTINUATION'],
    ]);
  });

  it('needs a resource resolver when the permission never applies to the tenant', () => {
    expect(
      registrationViolations([
        command({ name: 'decideApproval', permission: 'approval.decide', resolvesResource: false }),
        command({ name: 'importSource', permission: 'source.import', resolvesResource: false }),
      ]),
    ).toEqual([
      {
        kind: 'COMMAND',
        name: 'decideApproval',
        problem: 'RESOURCE_RESOLVER_MISSING',
        permission: 'approval.decide',
      },
    ]);
  });

  it('describes each violation by name and code', () => {
    const lines = registrationViolations([
      command({
        name: 'publishVersion',
        permission: 'procedure.publish',
        allowedPrincipals: ['APP'],
      }),
      command({ name: 'reindex', allowedPrincipals: ['SYSTEM_JOB'] }),
      command({ name: 'decideApproval', permission: 'approval.decide', resolvesResource: false }),
    ]).map(describeViolation);
    expect(lines).toEqual([
      'command publishVersion allows APP, which CONTROLLED_COMMAND makes DENIED',
      'command reindex allows SYSTEM_JOB but is not a declared continuation',
      'command decideApproval needs a resource resolver: approval.decide never applies to the tenant',
    ]);
  });
});
