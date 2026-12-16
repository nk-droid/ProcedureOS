import { WORK_EVENTS } from '@procedureos/contracts/work';
import { CommandRegistry } from '@procedureos/kernel';
import { FixedClock } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { registerWorkCommands, WorkHumanTaskGateway } from '../modules/work/index.js';
import type { ApprovalRuntime } from '../modules/work/index.js';
import { COMMAND_EVENTS } from './commands.js';
import { composeWork } from './work.js';

const base = {
  environment: 'development' as const,
  clock: new FixedClock('2026-12-16T09:00:00.000Z'),
  ids: { next: () => 'x', nextAt: () => 'x' } as never,
  authz: { authorize: () => Promise.reject(new Error('unused')) },
  roleMappings: { resolveRoleMapping: () => Promise.reject(new Error('unused')) },
};
const runtime = {} as ApprovalRuntime;
const versions = { getArtifact: () => Promise.reject(new Error('unused')) };

describe('composeWork (T11-012)', () => {
  it('binds nothing until the owners deliver their ports, and says so', () => {
    const work = composeWork(base);
    expect(work.gateway).toBeUndefined();
    expect(work.commands).toBeUndefined();
    expect(work.ports).toEqual({ bound: [], missing: ['versions', 'runtime', 'evidence'] });
  });

  it('builds the gateway over the IR source and the command ports over the runtime', () => {
    const work = composeWork({ ...base, versions, runtime });
    expect(work.gateway).toBeInstanceOf(WorkHumanTaskGateway);
    expect(work.commands).toMatchObject({ runtime, iam: base.authz, evidence: undefined });
    expect(work.commands?.ir).toBeDefined();
    expect(work.ports).toEqual({ bound: ['versions', 'runtime'], missing: ['evidence'] });
  });

  it('registers decideApproval and lets the outbox write the work events', () => {
    const work = composeWork({ ...base, runtime });
    const registry = registerWorkCommands(new CommandRegistry(), work.commands!).seal();
    expect(registry.names()).toEqual(['decideApproval']);
    for (const event of WORK_EVENTS) expect(COMMAND_EVENTS.get(event.key)).toBe(event);
  });
});
