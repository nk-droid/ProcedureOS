import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, Caller, ScriptedSite } from './support/administration-api.js';

/**
 * T03-016: `claimTenantAdministration` over HTTP (S03-DR-028, S03-AC-013 offline). The installer
 * is not identified [VERIFY: SPK-01], so a fresh tenant has template roles and no members; a
 * user Atlassian confirms administers the site or Jira claims `ORG_ADMIN`, once per window. The
 * check runs as the caller through the S15 gateway, so it needs the user token Forge forwards
 * only with `appUserToken`. S03-AC-013 is LIVE: this suite proves the logic against a scripted
 * site; the dev-site run is still owed.
 */
const NOW = '2026-12-11T10:00:00.000Z';
const SITE_ADMIN = '557058:site-admin-0001';
const OTHER_SITE_ADMIN = '557058:site-admin-0002';
const MEMBER = '557058:member-0003';

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
const as = (accountId: string, userToken = true): Caller => ({ site, accountId, userToken });
const claim = (caller: Caller) => api.command(caller, 'claimTenantAdministration', {});

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: NOW });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(() => {
  site = api.site();
  site.accounts.set(SITE_ADMIN, 'Sita Admin');
  site.accounts.set(OTHER_SITE_ADMIN, 'Otto Admin');
  site.accounts.set(MEMBER, 'Mo Member');
  site.admins.add(SITE_ADMIN);
  site.admins.add(OTHER_SITE_ADMIN);
  api.calls.length = 0;
});

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

const orgAdmins = (tenantId: TenantId) =>
  sql<{ id: string; principal_id: string; status: string }>(
    `SELECT m.id, m.principal_id, m.status FROM public.role_members m
       JOIN public.roles r ON r.id = m.role_id
      WHERE m.tenant_id = $1 AND r.key = 'ORG_ADMIN' ORDER BY m.granted_at, m.id`,
    [tenantId],
  );

describe('S03-AC-013 (offline): claiming administration of a tenant without one', () => {
  it('refuses a non-admin, grants a verified site admin once, then refuses the next claim', async () => {
    const refused = await claim(as(MEMBER));
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatchObject({
      code: 'FORBIDDEN',
      messageKey: 'pos.tenant.claimRequiresSiteAdmin',
    });
    const tenantId = await api.tenantOf(site);
    expect(await orgAdmins(tenantId)).toEqual([]);

    const granted = await claim(as(SITE_ADMIN));
    expect(granted.status).toBe(200);
    expect(granted.body).toMatchObject({
      ok: true,
      result: {
        roleMemberId: expect.stringMatching(/^rmb_/) as string,
        policyVersionId: expect.stringMatching(/^apv_/) as string,
      },
    });
    const roleMemberId = String(granted.body.result?.['roleMemberId']);
    expect(await orgAdmins(tenantId)).toEqual([
      { id: roleMemberId, principal_id: SITE_ADMIN, status: 'ACTIVE' },
    ]);
    // Asked as the caller, never as the app (S03-DR-028).
    expect(
      api.calls.filter((c) => c.path === '/rest/api/3/mypermissions').map((c) => c.as),
    ).toEqual(['USER', 'USER']);
    const audits = await sql<{ kind: string; action: string; payload: unknown }>(
      `SELECT kind, action, payload FROM kernel.audit_events
        WHERE tenant_id = $1 AND correlation_id = $2 ORDER BY seq`,
      [tenantId, granted.correlationId],
    );
    expect(audits).toEqual([
      expect.objectContaining({ kind: 'COMMAND', action: 'claimTenantAdministration' }),
      {
        kind: 'ADMIN',
        action: 'tenancy.administration.claimed',
        payload: {
          roleMemberId,
          policyVersionId: granted.body.result?.['policyVersionId'],
          verifiedBy: 'SITE_OR_PRODUCT_ADMIN',
        },
      },
    ]);
    const [pointer] = await sql<{ id: string; n: string }>(
      `SELECT current_policy_version_id AS id, current_policy_version_no::text AS n
         FROM public.tenants WHERE id = $1`,
      [tenantId],
    );
    expect(pointer).toEqual({ id: granted.body.result?.['policyVersionId'], n: '2' });

    // The new administrator administers: roles.manage answers.
    api.expirePolicyCache();
    const roles = await api.query(as(SITE_ADMIN), 'listRoles', {});
    expect(roles.body.ok).toBe(true);

    for (const caller of [as(SITE_ADMIN), as(OTHER_SITE_ADMIN)]) {
      const again = await claim(caller);
      expect(again.status).toBe(412);
      expect(again.body.error).toMatchObject({
        code: 'PRECONDITION_FAILED',
        messageKey: 'pos.tenant.administrationClaimed',
      });
    }
    expect(await orgAdmins(tenantId)).toHaveLength(1);
  });

  it('is SOURCE_UNAVAILABLE without a user token, before any call to Atlassian', async () => {
    const noToken = await claim(as(SITE_ADMIN, false));
    expect(noToken.status).toBe(502);
    expect(noToken.body.error).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      messageKey: 'pos.tenant.adminCheckUnavailable',
    });
    expect(api.calls.some((c) => c.path === '/rest/api/3/mypermissions')).toBe(false);
    expect(await orgAdmins(await api.tenantOf(site))).toEqual([]);
  });

  it('is SOURCE_UNAVAILABLE when Atlassian cannot answer', async () => {
    // The caller is known first, so only the administrator check meets the outage.
    expect((await claim(as(MEMBER))).body.error?.code).toBe('FORBIDDEN');
    site.down = true;
    const down = await claim(as(MEMBER));
    expect(down.body.error).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      messageKey: 'pos.tenant.adminCheckUnavailable',
    });
  });

  it('refuses an account Atlassian does not know', async () => {
    const unknown = await claim(as('557058:nobody-0009'));
    expect(unknown.body.error?.code).toBe('FORBIDDEN');
    expect(api.calls.some((c) => c.path === '/rest/api/3/mypermissions')).toBe(false);
  });
});

describe('T03-016: one claim per window', () => {
  it('grants exactly one of two concurrent claims', async () => {
    // Both pass the unlocked pre-check and wait on Atlassian; the tenant row lock decides.
    site.adminCheckMs = 300;
    const results = await Promise.all([claim(as(SITE_ADMIN)), claim(as(OTHER_SITE_ADMIN))]);
    expect(results.map((r) => r.body.ok).sort()).toEqual([false, true]);
    expect(results.find((r) => !r.body.ok)?.body.error).toMatchObject({
      code: 'PRECONDITION_FAILED',
      messageKey: 'pos.tenant.administrationClaimed',
    });
    const admins = await orgAdmins(await api.tenantOf(site));
    expect(admins).toHaveLength(1);
    const winner = results.find((r) => r.body.ok)?.body.result?.['roleMemberId'];
    expect(admins[0]?.id).toBe(winner);
  });

  it('reopens when every ORG_ADMIN user is inactive, and counts no group', async () => {
    expect((await claim(as(SITE_ADMIN))).body.ok).toBe(true);
    const tenantId = await api.tenantOf(site);
    await sql(
      `UPDATE public.tenant_users SET status = 'INACTIVE' WHERE tenant_id = $1 AND account_id = $2`,
      [tenantId, SITE_ADMIN],
    );
    await sql(
      `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
         granted_by, granted_at)
       SELECT $1, $2, r.id, 'GROUP', 'grp-admins-0001', 'user:557058:site-admin-0001', now()
         FROM public.roles r WHERE r.tenant_id = $2 AND r.key = 'ORG_ADMIN'`,
      [api.ids.next('rmb'), tenantId],
    );
    const reopened = await claim(as(OTHER_SITE_ADMIN));
    expect(reopened.body.ok).toBe(true);
    expect((await orgAdmins(tenantId)).filter((m) => m.status === 'ACTIVE')).toHaveLength(3);
  });

  it('supersedes a lapsed ORG_ADMIN assignment of the claimant', async () => {
    const first = await claim(as(SITE_ADMIN));
    const lapsedId = String(first.body.result?.['roleMemberId']);
    const tenantId = await api.tenantOf(site);
    await sql(
      `UPDATE public.role_members SET valid_from = '2026-01-01T00:00:00Z',
         valid_until = '2026-06-01T00:00:00Z' WHERE id = $1`,
      [lapsedId],
    );
    const again = await claim(as(SITE_ADMIN));
    expect(again.body.ok).toBe(true);
    const [lapsed] = await sql<{ status: string; revocation_reason: string }>(
      'SELECT status, revocation_reason FROM public.role_members WHERE id = $1',
      [lapsedId],
    );
    expect(lapsed).toEqual({
      status: 'REVOKED',
      revocation_reason: 'Superseded by a new assignment of the same role.',
    });
    expect((await orgAdmins(tenantId)).filter((m) => m.status === 'ACTIVE')).toEqual([
      { id: again.body.result?.['roleMemberId'], principal_id: SITE_ADMIN, status: 'ACTIVE' },
    ]);
  });
});
