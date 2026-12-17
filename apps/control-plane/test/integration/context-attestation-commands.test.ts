import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QUALITY_BINDINGS } from '../../src/composition/context.js';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';

/**
 * T05-016 (thin): `recordIssueSecurityAttestation` and `listIssueSecurityAttestations` over HTTP,
 * as `main-api.ts` composes them, against a scripted Jira that lists issue-security schemes to
 * administrators only (architecture R-03; SPK-03 Q04).
 */
const NOW = '2026-12-18T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const MEMBER = '557058:member-0002';
const INSTANT = /^2026-12-18T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REGISTERS = ['correctiveActionRegister', 'qualityFindingRegister'];

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;
const admin = (): Caller => ({ site, accountId: ADMIN, userToken: true });

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: NOW });
}, 120_000);
afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(async () => {
  site = api.site();
  site.accounts.set(ADMIN, 'Ada Admin');
  site.accounts.set(MEMBER, 'Max Member');
  site.admins.add(ADMIN);
  const claimed = await api.command(admin(), 'claimTenantAdministration', {});
  if (!claimed.body.ok) throw new Error(JSON.stringify(claimed.body));
  tenantId = await api.tenantOf(site);
  api.expirePolicyCache();
});

const attest = (caller: Caller = admin()) =>
  api.command(caller, 'recordIssueSecurityAttestation', {});
const list = (caller: Caller = admin()) => api.query(caller, 'listIssueSecurityAttestations', {});
const rows = () =>
  tdb.postgres.sql<{ register_key: string; revision: number }>(
    'SELECT register_key, revision FROM public.context_register_attestations WHERE tenant_id = $1 ORDER BY register_key',
    [tenantId],
  );
const refusal = (body: ApiResponse['body']) => [
  body.error?.code,
  body.error?.fieldErrors?.map((f) => f.code),
];

describe('recordIssueSecurityAttestation', () => {
  it('attests every quality register once a Jira administrator confirms no scheme', async () => {
    const before = await list();
    expect(before.body.result).toEqual({
      registers: REGISTERS.map((registerKey) => ({ registerKey, status: 'NOT_VERIFIED' })),
    });

    const res = await attest();
    expect(res.body.error).toBeUndefined();
    const expected = REGISTERS.map((registerKey) => ({
      registerKey,
      status: 'ATTESTED',
      projectIds: ['10234'],
      attestedBy: ADMIN,
      attestedAt: expect.stringMatching(INSTANT) as unknown,
      verifiedViaApi: true,
    }));
    expect(res.body.result).toEqual({ registers: expected });
    expect((await list()).body.result).toEqual({ registers: expected });
    expect(await rows()).toEqual(REGISTERS.map((register_key) => ({ register_key, revision: 1 })));
  });

  it('replaces the attestation on a later check', async () => {
    expect((await attest()).body.error).toBeUndefined();
    expect((await attest()).body.error).toBeUndefined();
    expect((await rows()).map((r) => r.revision)).toEqual([2, 2]);
  });

  it('hands the attestation to every viewer through the register binding', async () => {
    expect((await attest()).body.error).toBeUndefined();
    const binding = await tdb.db.withReadTx(trustedContext({ tenantId }), (tx) =>
      QUALITY_BINDINGS.bindingFor(tx, tenantId, 'qualityFindingRegister'),
    );
    expect(binding?.issueSecurityAttestation).toEqual({
      attested: true,
      attestedBy: ADMIN,
      attestedAt: expect.stringMatching(INSTANT) as unknown,
      verifiedViaApi: true,
    });
  });

  it('attests nothing when a scheme applies to the register project', async () => {
    site.issueSecuritySchemes = 1;
    const res = await attest();
    expect(refusal(res.body)).toEqual(['PRECONDITION_FAILED', ['CUSTOM:ISSUE_SECURITY_PRESENT']]);
    expect(await rows()).toEqual([]);
  });

  it('attests nothing when Jira refuses the scheme read to a non-administrator', async () => {
    site.admins.delete(ADMIN);
    const res = await attest();
    expect(refusal(res.body)).toEqual(['SOURCE_ACCESS_DENIED', ['CUSTOM:JIRA_ADMIN_REQUIRED']]);
    expect(await rows()).toEqual([]);
  });

  it('attests nothing when Jira is down', async () => {
    site.down = true;
    const res = await attest();
    expect(refusal(res.body)).toEqual(['SOURCE_UNAVAILABLE', ['CUSTOM:ISSUE_SECURITY_UNREADABLE']]);
    site.down = false;
    expect(await rows()).toEqual([]);
  });

  it('requires integrations.manage', async () => {
    const member: Caller = { site, accountId: MEMBER, userToken: true };
    expect((await attest(member)).body.error?.code).toBe('FORBIDDEN');
    expect((await list(member)).body.error?.code).toBe('FORBIDDEN');
    expect(await rows()).toEqual([]);
  });
});
