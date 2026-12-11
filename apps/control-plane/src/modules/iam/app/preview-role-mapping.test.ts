import type { Instant, RoleMappingPreview, TrustedContext, Tx } from '@procedureos/contracts';
import { CursorCodec, QueryBus, QueryRegistry, Secret, StageRejection } from '@procedureos/kernel';
import {
  FakeAuthorizationService,
  FakeFlagReader,
  FixedClock,
  trustedContext,
} from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { previewRoleMappingQuery } from './preview-role-mapping.js';
import type { RoleMappingRequest } from './role-mapping-resolver.js';

const TX = Object.freeze({}) as Tx;
const NOW = '2026-12-11T10:00:00.000Z';
const clock = new FixedClock(NOW);
const noDatabase = () =>
  Promise.reject(new Error('previewRoleMapping reads in the bus transaction'));

const PREVIEW: RoleMappingPreview = {
  mappingKey: 'finance-approvers',
  mappingId: 'rmp_01JF0000000000000000000001',
  status: 'RESOLVED',
  policyVersionId: 'apv_01JF0000000000000000000007',
  resolvedAt: NOW as Instant,
  requiredPermissions: ['approval.decide'],
  users: [
    {
      accountId: '557058:f',
      via: 'DIRECT',
      memberDecisionGrant: false,
      active: true,
      displayName: 'Fiona',
    },
  ],
  groups: [
    { groupId: 'grp-finance', memberDecisionGrant: true, expanded: false, truncated: false },
  ],
};

function setup() {
  const calls: { key: string; at: Instant; request: RoleMappingRequest | undefined }[] = [];
  const definition = previewRoleMappingQuery({
    previewRoleMapping: (_ctx, key, at, request) => {
      calls.push({ key, at, request });
      return Promise.resolve(PREVIEW);
    },
  });
  const authz = new FakeAuthorizationService().allow('roles.manage');
  const bus = new QueryBus({
    registry: new QueryRegistry().register(definition).seal(),
    db: { withReadTx: (_ctx, fn) => fn(TX), withTenantTx: noDatabase },
    flags: new FakeFlagReader(),
    authz,
    cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(5) }]), clock),
    audit: { append: noDatabase },
    clock,
  });
  const execute = async (params: unknown, ctx: TrustedContext = trustedContext()) =>
    (
      await bus.execute({
        routeName: 'previewRoleMapping',
        body: { query: 'previewRoleMapping', schemaVersion: '1', params },
        ctx,
      })
    ).result;
  return { definition, calls, authz, execute };
}

describe('previewRoleMapping query (S03 design §4.6)', () => {
  it('is a module GET behind roles.manage, for users only', () => {
    const { definition } = setup();
    expect(definition).toMatchObject({
      kind: 'GET',
      tenantBinding: 'REQUIRED',
      permission: 'roles.manage',
      allowedPrincipals: ['USER'],
    });
  });

  it('authorizes roles.manage on the tenant and resolves at the bus clock', async () => {
    const { calls, authz, execute } = setup();
    expect(await execute({ mappingKey: 'finance-approvers', expandGroups: true })).toEqual(PREVIEW);
    expect(calls).toEqual([
      { key: 'finance-approvers', at: NOW, request: { expandGroups: true, tx: TX } },
    ]);
    expect(authz.calls.map((c) => [c.action, c.resource.kind])).toEqual([
      ['roles.manage', 'TENANT'],
    ]);
  });

  it('refuses a key case variant at S4 (S03-DR-037)', async () => {
    const { calls, authz, execute } = setup();
    const error: unknown = await execute({ mappingKey: 'Finance-Approvers' }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StageRejection);
    expect(error).toMatchObject({ stage: 'S4', code: 'VALIDATION_FAILED' });
    expect(calls).toEqual([]);
    expect(authz.calls).toEqual([]);
  });

  it('refuses an agent acting for a user', async () => {
    const { calls, execute } = setup();
    const agent = trustedContext({
      principal: {
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId: '557058:f',
        agent: 'ROVO',
        toolKey: 'preview-role-mapping',
      },
    });
    await expect(execute({ mappingKey: 'finance-approvers' }, agent)).rejects.toBeInstanceOf(
      StageRejection,
    );
    expect(calls).toEqual([]);
  });
});
