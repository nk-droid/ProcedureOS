import type { CapabilityMap, Instant, ResourceRef, Tx } from '@procedureos/contracts';
import { CursorCodec, QueryBus, QueryRegistry, Secret, StageRejection } from '@procedureos/kernel';
import {
  FakeAuthorizationService,
  FakeFlagReader,
  FixedClock,
  trustedContext,
} from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import type { CapabilitiesRequest } from './capabilities.js';
import { getMyCapabilitiesQuery } from './get-my-capabilities.js';

const TX = Object.freeze({}) as Tx;
const clock = new FixedClock('2026-12-11T10:00:00.000Z');
const noDatabase = () =>
  Promise.reject(new Error('getMyCapabilities reads in the bus transaction'));

const MAP: CapabilityMap = {
  policyVersionId: 'apv_0007',
  evaluatedAt: '2026-12-11T10:00:00.000Z' as Instant,
  principal: 'user:account-0001',
  tenant: { 'analytics.read': 'ALLOWED' },
  resources: [
    {
      ref: { kind: 'APPROVAL', id: 'apr_1' },
      actions: {
        'execution.read': { state: 'ALLOWED' },
        'approval.decide': {
          state: 'DENIED',
          reasonKey: 'pos.authz.noGrant',
          remediationRoleKey: 'finance-approvers',
        },
      },
    },
  ],
  omittedCount: 1,
};

function setup() {
  const calls: { resources: readonly ResourceRef[]; request: CapabilitiesRequest | undefined }[] =
    [];
  const definition = getMyCapabilitiesQuery({
    getMyCapabilities: (_ctx, resources, request) => {
      calls.push({ resources, request });
      return Promise.resolve(MAP);
    },
  });
  const authz = new FakeAuthorizationService();
  const bus = new QueryBus({
    registry: new QueryRegistry().registerKernel(definition).seal(),
    db: { withReadTx: (_ctx, fn) => fn(TX), withTenantTx: noDatabase },
    flags: new FakeFlagReader(),
    authz,
    cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(5) }]), clock),
    audit: { append: noDatabase },
    clock,
  });
  const execute = async (params: unknown) =>
    (
      await bus.execute({
        routeName: 'getMyCapabilities',
        body: { query: 'getMyCapabilities', schemaVersion: '1', params },
        ctx: trustedContext(),
      })
    ).result;
  return { definition, calls, authz, execute };
}

describe('getMyCapabilities query', () => {
  it('is a tenant-bound, AUTHENTICATED_ONLY GET for users and their agents, without audit', () => {
    const { definition } = setup();
    expect(definition).toMatchObject({
      kind: 'GET',
      tenantBinding: 'REQUIRED',
      permission: { authorization: 'AUTHENTICATED_ONLY' },
      allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
      auditRead: false,
      flag: undefined,
    });
    expect('resource' in definition).toBe(false);
    expect(() => new QueryRegistry().register(definition)).toThrow(/reserved for kernel/);
  });

  it('answers in the bus transaction without asking authorize', async () => {
    const { calls, authz, execute } = setup();
    const refs = [{ kind: 'APPROVAL', id: 'apr_1' }];
    expect(await execute({ resources: refs, includeTenant: true })).toEqual(MAP);
    expect(calls).toEqual([{ resources: refs, request: { includeTenant: true, tx: TX } }]);
    expect(authz.calls).toEqual([]);
  });

  it('refuses more than 100 resources at S4', async () => {
    const { calls, execute } = setup();
    const refs = Array.from({ length: 101 }, (_, i) => ({
      kind: 'APPROVAL',
      id: `apr_${String(i)}`,
    }));
    const error: unknown = await execute({ resources: refs }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StageRejection);
    expect(error).toMatchObject({ stage: 'S4', code: 'VALIDATION_FAILED' });
    expect(calls).toEqual([]);
  });
});
