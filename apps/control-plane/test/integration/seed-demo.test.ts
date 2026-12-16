import type { TenantId } from '@procedureos/contracts';
import { SystemClock, UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SubjectResolution } from '../../src/modules/context/index.js';
import { createSeedInvoker } from '../../src/scripts/seed-demo.js';
import { loadSeedTool } from '../../src/scripts/seed-tool.js';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, Caller } from './support/administration-api.js';

/**
 * The demo seed runner (T19-029): the real seed plan through the real command pipeline against a
 * migrated database, as each persona, with no HTTP and no Atlassian call. Run once to build the
 * demo data, a second time to prove it is a no-op.
 */
const ADMIN = '557058:admin-0001';
const U1 = '557058:persona-u1';
const U2 = '557058:persona-u2';
const U3 = '557058:persona-u3';

let tdb: TestDatabase;
let api: AdministrationApi;
let tenantId: TenantId;

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: '2026-12-16T10:00:00.000Z' });
  const site = api.site();
  for (const [id, name] of [
    [ADMIN, 'Ada Admin'],
    [U1, 'Persona One'],
    [U2, 'Persona Two'],
    [U3, 'Persona Three'],
  ] as const) {
    site.accounts.set(id, name);
  }
  site.admins.add(ADMIN);
  const admin: Caller = { site, accountId: ADMIN, userToken: true };
  const claimed = await api.command(admin, 'claimTenantAdministration', {});
  if (!claimed.body.ok) throw new Error(JSON.stringify(claimed.body));
  tenantId = await api.tenantOf(site);
  // Each persona has opened the app once, so the tenant's directory knows the account.
  for (const accountId of [U1, U2, U3]) {
    await api.query({ site, accountId, userToken: true }, 'getMyCapabilities', { resources: [] });
  }
  api.expirePolicyCache();
}, 120_000);
afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

async function seed() {
  const plan = await loadSeedTool();
  const built = plan.buildPlan(plan.files, {
    profile: 'COMPACT_3',
    accounts: { admin: ADMIN, U1, U2, U3 },
  });
  expect(built.unbound).toEqual([]);
  const invoker = await createSeedInvoker(
    { db: tdb.db, clock: new SystemClock(), ids: new UlidGenerator() },
    tenantId,
  );
  return { built, results: await plan.runPlan(built, invoker) };
}

describe('seed:demo runner', () => {
  it('runs the whole plan through the command pipeline as each persona', async () => {
    const { built, results } = await seed();
    expect(results.filter((r) => r.status !== 'DONE')).toEqual([]);
    expect(results).toHaveLength(built.steps.length);

    const roles = await sql<{ role_key: string; account: string }>(
      `SELECT r.key AS role_key, m.principal_id AS account
         FROM public.role_members m JOIN public.roles r ON r.id = m.role_id
        WHERE m.tenant_id = $1 AND m.principal_id = ANY($2) ORDER BY 1, 2`,
      [tenantId, [U1, U2, U3]],
    );
    // Execution roles: the requester performs and submits; the reviewers and the control owner
    // approve. The requester holds no APPROVER grant (self-approval stays refused at decision time).
    // The quality reviewer also holds a read-only AUDITOR grant so the UI can read the run it approves.
    expect(roles.map((r) => `${r.role_key}:${r.account}`)).toEqual([
      `APPROVER:${U2}`,
      `APPROVER:${U3}`,
      `AUDITOR:${U2}`,
      `PARTICIPANT:${U1}`,
      `PROCEDURE_AUTHOR:${U1}`,
      `PROCEDURE_OWNER:${U1}`,
      `PROCEDURE_REVIEWER:${U2}`,
      `PUBLISHER_CONTROL_OWNER:${U3}`,
    ]);
    const mappings = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM public.role_mappings WHERE tenant_id = $1',
      [tenantId],
    );
    expect(Number(mappings[0]?.n)).toBe(5);
  });

  it('leaves "Acme Site A" reviewed by someone other than its proposer, and resolving', async () => {
    const [row] = await sql<{ proposed_by: string; reviewed_by: string; status: string }>(
      `SELECT proposed_by, reviewed_by, status FROM public.subject_mappings
        WHERE tenant_id = $1 AND status = 'ACTIVE'`,
      [tenantId],
    );
    expect(row).toEqual({ proposed_by: `user:${U1}`, reviewed_by: `user:${U3}`, status: 'ACTIVE' });
    const resolved = await tdb.db.withReadTx(trustedContext({ tenantId }), (tx) =>
      new SubjectResolution().resolveSubject(tx, tenantId, {
        canonicalKind: 'SUPPLIER_SITE',
        externalSystem: 'JIRA',
        externalRefType: 'JIRA_FIELD_VALUE',
        externalFieldKey: 'supplierDisplayText',
        externalValue: 'Acme Site A',
        at: new Date().toISOString() as never,
      }),
    );
    expect(resolved).toMatchObject({ state: 'RESOLVED', canonicalIds: ['SUP-ACME-SITE-01'] });
  });

  it('is a no-op the second time', async () => {
    const before = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM public.subject_mappings WHERE tenant_id = $1',
      [tenantId],
    );
    const { results } = await seed();
    expect(results.filter((r) => r.status !== 'DONE')).toEqual([]);
    const after = await sql<{ n: string }>(
      'SELECT count(*)::text AS n FROM public.subject_mappings WHERE tenant_id = $1',
      [tenantId],
    );
    expect(after).toEqual(before);
  });

  it('reports a rejected step with its code and stops', async () => {
    const plan = await loadSeedTool();
    const invoker = await createSeedInvoker(
      { db: tdb.db, clock: new SystemClock(), ids: new UlidGenerator() },
      tenantId,
    );
    const outcome = await invoker.invoke({
      id: 'x',
      command: 'createRoleMapping',
      actor: U1,
      payload: { key: 'nope', name: 'Nope', purpose: 'TASK' },
      idempotencyKey: 'seed:test:denied-1',
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.detail).toMatch(/FORBIDDEN|NOT_FOUND/);
    expect(plan.SEED_COMMANDS).toContain('assignRole');
  });
});
