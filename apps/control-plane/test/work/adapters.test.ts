import type { Instant, ResolvedPrincipals, TrustedContext, Tx } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { FixedClock } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import {
  procedureIrContextSource,
  workSystemContexts,
} from '../../src/modules/work/adapters/ir-context-source.js';
import { resolverRoleMappingLookup } from '../../src/modules/work/adapters/role-mapping-lookup.js';
import {
  adaptApprovalPolicy,
  approvalConfigOf,
} from '../../src/modules/work/domain/approval-policy.js';
import { controlledApprovalCheckpoint } from '../../src/modules/work/domain/decision-rules.js';
import { QUALITY_REVIEW_CONFIG, approvalStep } from './approval-fixtures.js';

const NOW = '2026-12-16T09:00:00.000Z' as Instant;
const tx = { tag: 'tx' } as unknown as Tx;
const ids = { next: (prefix: string) => `${prefix}_01JF0000000000000000000009` } as never;
const contexts = workSystemContexts({
  environment: 'development',
  ids,
  clock: new FixedClock(NOW),
});
const label = (key: string) => ({ key, default: key });

/** The reference package's IR around `qualityReview`, as the compiler emits it (extra fields kept). */
function compiledIr(): Record<string, unknown> {
  const node = (id: string, extra: Record<string, unknown>) => ({
    id,
    name: label(`nodes.${id}.name`),
    controlled: false,
    outcomes: [],
    assignment: null,
    config: {},
    inputs: {},
    set: {},
    evidence: [],
    satisfies: [],
    checkpoint: null,
    retry: null,
    timeout: null,
    onFailure: null,
    due: null,
    replaces: [],
    features: [],
    ...extra,
  });
  return {
    schemaVersion: '1.1',
    roles: [
      {
        key: 'qualityReviewer',
        mappingKey: 'supplier-quality',
        minMembers: 1,
        allowGroups: true,
        label: label('roles.qualityReviewer.label'),
      },
    ],
    policies: {
      requesterSelfApproval: 'FORBIDDEN',
      evidencePerformerSoleApproval: 'FORBIDDEN',
      authorPublisherSeparation: 'REQUIRED',
      separationOfDuties: [],
    },
    obligations: [
      { id: 'independentQuality', satisfiedBy: { node: 'qualityReview', evidenceContract: null } },
      { id: 'containment', satisfiedBy: { node: 'collectContainment', evidenceContract: null } },
    ],
    forms: [],
    nodes: [
      node('qualityReview', {
        type: 'approval',
        controlled: true,
        config: QUALITY_REVIEW_CONFIG,
        satisfies: ['independentQuality'],
        checkpoint: 'CONTROLLED_APPROVAL',
        due: 'P2D',
      }),
      node('collectContainment', {
        type: 'task',
        assignment: { role: 'qualityReviewer', strategy: 'ROLE_QUEUE', fromInput: null },
      }),
    ],
    edges: [],
    checkpoints: [{ kind: 'CONTROLLED_APPROVAL', nodes: ['qualityReview'] }],
  };
}

function versionsServing(ir: unknown, integrityStatus = 'VERIFIED') {
  const calls: { ctx: TrustedContext; id: string }[] = [];
  return {
    calls,
    reader: {
      getArtifact: (_tx: Tx, ctx: TrustedContext, id: string) => {
        calls.push({ ctx, id });
        return Promise.resolve({
          manifest: {} as never,
          ir,
          artifactHash: `sha256:${'b'.repeat(64)}`,
          signatureStatus: 'UNSIGNED_NO_KEY',
          integrityStatus,
        });
      },
    },
  };
}

const reasonOf = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DomainRejection);
  const rejection = error as DomainRejection;
  return `${rejection.code}:${String(rejection.reason)}`;
};

describe('procedureIrContextSource (T11-012)', () => {
  it('reads the step’s pinned version as the work system job of its tenant', async () => {
    const step = approvalStep();
    const { calls, reader } = versionsServing(compiledIr());
    const ctx = await procedureIrContextSource({ versions: reader, contexts }).load(tx, step);

    expect(calls).toEqual([
      {
        id: step.procedure.versionId,
        ctx: expect.objectContaining({
          tenantId: step.tenantId,
          principal: { type: 'SYSTEM_JOB', jobKey: 'work.gateway' },
          surface: 'WORKER',
        }) as unknown,
      },
    ]);
    expect(ctx.node).toMatchObject({ id: 'qualityReview', type: 'approval', due: 'P2D' });
    expect(ctx.roles).toEqual([{ key: 'qualityReviewer', mappingKey: 'supplier-quality' }]);
    expect(ctx.policies).toEqual({
      requesterSelfApproval: 'FORBIDDEN',
      evidencePerformerSoleApproval: 'FORBIDDEN',
    });
    expect(controlledApprovalCheckpoint(ctx, 'qualityReview')).toBe(true);

    const policy = adaptApprovalPolicy('qualityReview', approvalConfigOf(undefined, ctx.node), ctx);
    expect(policy).toMatchObject({
      mode: 'SINGLE',
      slots: [{ slotKey: 'main', roleKey: 'qualityReviewer', mappingKey: 'supplier-quality' }],
      coversObligationKeys: ['independentQuality'],
      forbidPerformersOf: ['collectContainment'],
    });
  });

  it('fails closed on a failed integrity check, an unknown shape or a missing node', async () => {
    const load = (ir: unknown, integrity?: string) =>
      procedureIrContextSource({ versions: versionsServing(ir, integrity).reader, contexts }).load(
        tx,
        approvalStep(),
      );
    expect(await reasonOf(load(compiledIr(), 'INTEGRITY_FAILED'))).toBe(
      'DEPENDENCY_UNAVAILABLE:IR_INTEGRITY_FAILED',
    );
    const noRoles = { ...compiledIr(), roles: undefined };
    expect(await reasonOf(load(noRoles))).toBe('DEPENDENCY_UNAVAILABLE:HUMAN_POLICY_IR_SHAPE');
    expect(await reasonOf(load(null))).toBe('DEPENDENCY_UNAVAILABLE:HUMAN_POLICY_IR_SHAPE');
    expect(await reasonOf(load({ ...compiledIr(), nodes: [] }))).toBe(
      'DEPENDENCY_UNAVAILABLE:HUMAN_POLICY_IR_NODE_MISSING',
    );
  });
});

describe('resolverRoleMappingLookup (T11-012)', () => {
  it('resolves in the caller’s transaction without expanding groups', async () => {
    const calls: unknown[][] = [];
    const resolved = { status: 'RESOLVED' } as unknown as ResolvedPrincipals;
    const lookup = resolverRoleMappingLookup({
      resolver: {
        resolveRoleMapping: (...args: unknown[]) => {
          calls.push(args);
          return Promise.resolve(resolved);
        },
      },
      contexts,
    });
    const tenantId = approvalStep().tenantId;

    expect(await lookup.resolve(tx, tenantId, 'role-mapping:supplier-quality', NOW)).toBe(resolved);
    expect(await lookup.resolve(tx, tenantId, 'supplier-quality', NOW)).toBe(resolved);
    expect(
      calls.map(([ctx, key, at, request]) => [(ctx as TrustedContext).tenantId, key, at, request]),
    ).toEqual([
      [tenantId, 'supplier-quality', NOW, { tx, expandGroups: false }],
      [tenantId, 'supplier-quality', NOW, { tx, expandGroups: false }],
    ]);
  });
});
