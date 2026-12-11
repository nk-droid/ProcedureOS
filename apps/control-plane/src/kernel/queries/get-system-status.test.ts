import { SystemStatus } from '@procedureos/contracts';
import type { TrustedContext } from '@procedureos/contracts';
import { CursorCodec, QueryBus, QueryRegistry, Secret, StageRejection } from '@procedureos/kernel';
import type { OptionalTenantContext } from '@procedureos/kernel';
import { FakeAuthorizationService, FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { NO_FLAGS_YET } from '../../composition/ports.js';
import { getSystemStatusQuery } from './get-system-status.js';

const clock = new FixedClock('2026-12-11T09:30:00.000Z');
const INFO = { version: '2026.12.1', buildSha: 'f'.repeat(40), environment: 'staging' } as const;
const definition = getSystemStatusQuery(INFO);
const authz = new FakeAuthorizationService();
const noDatabase = () => Promise.reject(new Error('getSystemStatus must not touch the database'));

const bus = new QueryBus({
  registry: new QueryRegistry().registerKernel(definition).seal(),
  db: { withReadTx: noDatabase, withTenantTx: noDatabase },
  flags: NO_FLAGS_YET,
  authz,
  cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(5) }]), clock),
  audit: { append: noDatabase },
  clock,
});

const status = async (ctx: TrustedContext | OptionalTenantContext) =>
  (
    await bus.execute({
      routeName: 'getSystemStatus',
      body: { query: 'getSystemStatus', schemaVersion: '1', params: {} },
      ctx,
    })
  ).result;

describe('getSystemStatus', () => {
  it('is a tenant-optional, AUTHENTICATED_ONLY GET without flag, resource or audit', () => {
    expect(definition).toMatchObject({
      kind: 'GET',
      tenantBinding: 'OPTIONAL',
      permission: { authorization: 'AUTHENTICATED_ONLY' },
      allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP'],
      auditRead: false,
      flag: undefined,
    });
    expect('resource' in definition).toBe(false);
  });

  it('reports build, environment, caller and server time for a bound installation', async () => {
    const result = await status(trustedContext());
    expect(result).toEqual({
      service: 'procedureos-control-plane',
      version: '2026.12.1',
      buildSha: 'f'.repeat(40),
      environment: 'staging',
      invocation: {
        verified: true,
        surface: 'UI_GLOBAL_PAGE',
        principalType: 'USER',
        installationBound: true,
      },
      serverTime: '2026-12-11T09:30:00.000Z',
    });
    expect(SystemStatus.safeParse(result).success).toBe(true);
    expect(authz.calls).toEqual([]);
  });

  it('answers an unbound installation with no tenant data', async () => {
    const result = await status({
      ...trustedContext({ principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' } }),
      tenantId: null,
    });
    expect(result).toMatchObject({
      invocation: { principalType: 'APP', installationBound: false },
    });
    expect(JSON.stringify(result)).not.toContain('tnt_');
  });

  it('refuses a system job principal at S5', async () => {
    const error: unknown = await status(
      trustedContext({ principal: { type: 'SYSTEM_JOB', jobKey: 'ops.sweep' } }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StageRejection);
    expect(error).toMatchObject({ stage: 'S5', code: 'FORBIDDEN' });
  });
});
