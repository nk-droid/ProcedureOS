import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';
import {
  draftRow,
  insert as insertInto,
  migrationsThrough,
  publishSql,
  approveSql,
  versionRow,
} from './support/procedure-db.js';

/**
 * T09-006: the procedure catalog over HTTP, as `main-api.ts` composes it (S09-AC-001; S09-DR-001,
 * 003, 004, 005, 006; E-29). The first administrator comes from the bootstrap claim (T03-016);
 * roles come from the default templates.
 */
const NOW = '2026-12-16T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const OWNER = '557058:owner-0002';
const AUTHOR = '557058:author-0003';
const READER = '557058:reader-0004';
const STRANGER = '557058:stranger-0009';

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;
let admin: Caller;
const user = (accountId: string): Caller => ({ site, accountId });
const owner = () => user(OWNER);

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  api = await startAdministrationApi(tdb, { now: NOW });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(async () => {
  site = api.site();
  for (const [accountId, name] of [
    [ADMIN, 'Ada Admin'],
    [OWNER, 'Olu Owner'],
    [AUTHOR, 'Ana Author'],
    [READER, 'Rae Reader'],
  ] as const) {
    site.accounts.set(accountId, name);
  }
  site.admins.add(ADMIN);
  admin = { site, accountId: ADMIN, userToken: true };
  const claimed = await api.command(admin, 'claimTenantAdministration', {});
  if (!claimed.body.ok)
    throw new Error(`the bootstrap claim failed: ${JSON.stringify(claimed.body)}`);
  tenantId = await api.tenantOf(site);
  for (const [roleKey, id] of [
    ['PROCEDURE_OWNER', OWNER],
    ['PROCEDURE_AUTHOR', AUTHOR],
    ['PARTICIPANT', READER],
  ] as const) {
    ok(await api.command(admin, 'assignRole', { roleKey, principal: { type: 'USER', id } }));
  }
  api.expirePolicyCache();
});

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};

const create = (payload: Record<string, unknown>, caller: Caller = owner()) =>
  api.command(caller, 'createProcedure', payload);

const createOk = async (key: string, extra: Record<string, unknown> = {}, caller = owner()) =>
  ok(await create({ key, name: `Procedure ${key}`, ...extra }, caller));

const expectedOf = (id: unknown, revision: number) => ({
  expected: [{ aggregate: 'procedure', id, revision }],
});

const update = (
  id: unknown,
  revision: number,
  payload: Record<string, unknown>,
  caller = owner(),
) =>
  api.command(
    caller,
    'updateProcedureMetadata',
    { procedureId: id, ...payload },
    expectedOf(id, revision),
  );

const archive = (id: unknown, revision: number, caller = owner()) =>
  api.command(caller, 'archiveProcedure', { procedureId: id }, expectedOf(id, revision));

const items = (response: ApiResponse) => (ok(response)['items'] ?? []) as Record<string, unknown>[];

const codeOf = (response: ApiResponse) => response.body.error?.code;

describe('createProcedure (S09-AC-001)', () => {
  it('creates a procedure at revision 1, owned by the caller, with its event and audit', async () => {
    const response = await create({
      key: 'supplier.qualification',
      name: 'Supplier qualification',
      description: 'Qualify a supplier before first receipt.',
      domain: 'manufacturing',
      criticality: 'HIGH',
    });
    const result = ok(response);
    expect(result).toMatchObject({
      procedureId: expect.stringMatching(/^prc_/) as string,
      key: 'supplier.qualification',
      revision: 1,
    });
    expect(response.body.revisions).toEqual({ [`procedure:${String(result['procedureId'])}`]: 1 });

    const [row] = await sql(`SELECT * FROM public.procedures WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      result['procedureId'],
    ]);
    expect(row).toMatchObject({
      key: 'supplier.qualification',
      owner_account_id: OWNER,
      status: 'ACTIVE',
      criticality: 'HIGH',
      domain: 'manufacturing',
      created_by: `user:${OWNER}`,
      revision: '1',
      data_origin: 'LIVE',
    });
    const events = await sql(
      `SELECT envelope->'data' AS data FROM kernel.outbox_events
        WHERE tenant_id = $1 AND event_type = 'ProcedureCreated'`,
      [tenantId],
    );
    expect(events).toEqual([
      { data: { procedureId: result['procedureId'], key: 'supplier.qualification' } },
    ]);
    const audits = await sql(
      `SELECT kind, payload FROM kernel.audit_events
        WHERE tenant_id = $1 AND payload->>'key' = 'supplier.qualification'
          AND kind IN ('COMMAND') ORDER BY seq`,
      [tenantId],
    );
    expect(audits).toHaveLength(1);
    // Titles and descriptions stay out of the audit payload.
    expect(audits[0]?.['payload']).not.toHaveProperty('name');
    expect(audits[0]?.['payload']).not.toHaveProperty('description');
  });

  it('refuses a malformed key and a key the tenant has', async () => {
    for (const key of ['Supplier.Qual', '1abc', 'a..b', 'a_b']) {
      const response = await create({ key, name: 'N' });
      expect(codeOf(response)).toBe('VALIDATION_FAILED');
      expect(response.body.error?.fieldErrors?.[0]?.path).toBe('payload.key');
    }
    await createOk('qms.one');
    const again = await create({ key: 'qms.one', name: 'Another' });
    expect(codeOf(again)).toBe('VALIDATION_FAILED');
    expect(again.body.error?.fieldErrors).toEqual([
      expect.objectContaining({ path: 'payload.key', code: 'CUSTOM:KEY_TAKEN' }),
    ]);
    // Another tenant may use the same key.
    const other = api.site();
    other.accounts.set(ADMIN, 'Ada');
    other.admins.add(ADMIN);
    const otherAdmin = { site: other, accountId: ADMIN, userToken: true };
    ok(await api.command(otherAdmin, 'claimTenantAdministration', {}));
    ok(
      await api.command(otherAdmin, 'assignRole', {
        roleKey: 'PROCEDURE_OWNER',
        principal: { type: 'USER', id: ADMIN },
      }),
    );
    api.expirePolicyCache();
    ok(await create({ key: 'qms.one', name: 'Same key, other tenant' }, otherAdmin));
  });

  it('needs procedure.create, and never accepts identity fields', async () => {
    expect((await create({ key: 'qms.two', name: 'N' }, user(READER))).body.ok).toBe(false);
    expect((await create({ key: 'qms.two', name: 'N' }, user(STRANGER))).body.ok).toBe(false);
    const sneaky = await create({
      key: 'qms.two',
      name: 'N',
      tenantId: 'tnt_x',
      ownerAccountId: AUTHOR,
    });
    // `tenantId` is dropped at the boundary; the named owner is a real payload field.
    expect(sneaky.body.ok).toBe(true);
    const [row] = await sql(
      `SELECT owner_account_id, tenant_id FROM public.procedures WHERE key = 'qms.two'`,
    );
    expect(row).toEqual({ owner_account_id: AUTHOR, tenant_id: tenantId });
  });

  it('accepts overrides that strengthen the defaults and refuses ones that weaken them', async () => {
    const stronger = await createOk('qms.strong', {
      policyOverrides: {
        review: { minApprovals: 2, requiredReviewerRoleKeys: ['quality-lead'] },
        gates: { sourceDrift: 'BLOCK', tests: { minimumTests: 3, minNodeCoverage: 0.8 } },
      },
    });
    const [stored] = await sql(`SELECT policy_overrides FROM public.procedures WHERE id = $1`, [
      stronger['procedureId'],
    ]);
    expect(stored?.['policy_overrides']).toMatchObject({ review: { minApprovals: 2 } });

    const weaker = await create({
      key: 'qms.weak',
      name: 'N',
      policyOverrides: {
        review: {
          minApprovals: 1,
          requireIndependentReviewer: false,
          publisherMayBeContributor: true,
        },
      },
    });
    expect(codeOf(weaker)).toBe('VALIDATION_FAILED');
    expect(weaker.body.error?.fieldErrors).toEqual([
      expect.objectContaining({
        path: 'payload.policyOverrides.review.publisherMayBeContributor',
        code: 'CUSTOM:POLICY_WEAKENED',
      }),
      expect.objectContaining({
        path: 'payload.policyOverrides.review.requireIndependentReviewer',
        code: 'CUSTOM:POLICY_WEAKENED',
      }),
    ]);
    const none = await sql(`SELECT 1 FROM public.procedures WHERE key = 'qms.weak'`);
    expect(none).toEqual([]);
  });
});

describe('updateProcedureMetadata', () => {
  it('lets the owner change metadata and transfer ownership, bumping the revision', async () => {
    const created = await createOk('qms.update');
    const id = created['procedureId'];
    const first = await update(id, 1, {
      name: 'Renamed',
      description: 'Now described',
      criticality: 'CRITICAL',
    });
    expect(ok(first)).toEqual({ procedureId: id, revision: 2 });
    expect(first.body.revisions).toEqual({ [`procedure:${String(id)}`]: 2 });

    const second = await update(id, 2, { description: null, ownerAccountId: AUTHOR });
    expect(ok(second)).toMatchObject({ revision: 3 });
    const [row] = await sql(`SELECT * FROM public.procedures WHERE id = $1`, [id]);
    expect(row).toMatchObject({
      key: 'qms.update',
      name: 'Renamed',
      description: null,
      criticality: 'CRITICAL',
      owner_account_id: AUTHOR,
      revision: '3',
    });
    // Ownership moved: the previous owner may no longer change it.
    api.expirePolicyCache();
    expect(codeOf(await update(id, 3, { name: 'Mine still?' }))).not.toBeUndefined();
  });

  it('refuses a stale revision, a missing expected and the key', async () => {
    const id = (await createOk('qms.stale'))['procedureId'];
    expect(codeOf(await update(id, 7, { name: 'X' }))).toBe('CONFLICT_STALE_REVISION');
    const missing = await api.command(owner(), 'updateProcedureMetadata', {
      procedureId: id,
      name: 'X',
    });
    // The pipeline refuses a command that does not name the procedure in `expected`.
    expect(codeOf(missing)).toBe('VALIDATION_FAILED');
    const keyChange = await update(id, 1, { key: 'qms.other' });
    expect(codeOf(keyChange)).toBe('VALIDATION_FAILED');
    expect(keyChange.body.error?.fieldErrors?.[0]).toMatchObject({ code: 'UNRECOGNIZED_KEY' });
    const [row] = await sql(`SELECT key, revision FROM public.procedures WHERE id = $1`, [id]);
    expect(row).toEqual({ key: 'qms.stale', revision: '1' });
  });

  it('is for the owner: a reader learns nothing, an author is refused', async () => {
    const id = (await createOk('qms.owned'))['procedureId'];
    expect(codeOf(await update(id, 1, { name: 'X' }, user(STRANGER)))).toBe('NOT_FOUND');
    expect((await update(id, 1, { name: 'X' }, user(AUTHOR))).body.ok).toBe(false);
    expect(codeOf(await update(id, 1, { name: 'X' }, user(READER)))).toBe('FORBIDDEN');
  });

  it('refuses no change, weakening overrides, and an archived procedure', async () => {
    const id = (await createOk('qms.rules'))['procedureId'];
    const none = await update(id, 1, {});
    expect(codeOf(none)).toBe('VALIDATION_FAILED');
    expect(none.body.error?.fieldErrors).toEqual([
      expect.objectContaining({ code: 'CUSTOM:NO_CHANGES' }),
    ]);
    const weak = await update(id, 1, { policyOverrides: { review: { minApprovals: 0 } } });
    expect(codeOf(weak)).toBe('VALIDATION_FAILED');
    const strong = await update(id, 1, { policyOverrides: { review: { minApprovals: 3 } } });
    expect(ok(strong)).toMatchObject({ revision: 2 });

    ok(await archive(id, 2));
    const afterArchive = await update(id, 3, { name: 'Late' });
    expect(codeOf(afterArchive)).toBe('PRECONDITION_FAILED');
    expect(afterArchive.body.error?.fieldErrors?.[0]).toMatchObject({
      code: 'CUSTOM:PROCEDURE_ARCHIVED',
    });
  });
});

describe('archiveProcedure (S09-DR-005, E-29)', () => {
  const seedDrafts = async (procedureId: unknown, statuses: string[]) => {
    const drafts = statuses.map((status) => draftRow(tenantId, String(procedureId), { status }));
    for (const draft of drafts) await insertInto(tdb.postgres, 'procedure_drafts', draft);
    return drafts;
  };

  it('abandons open drafts in the same transaction and keeps the rest', async () => {
    const id = (await createOk('qms.archive'))['procedureId'];
    await seedDrafts(id, ['OPEN', 'OPEN', 'CLOSED_PUBLISHED']);
    const response = await archive(id, 1);
    expect(ok(response)).toEqual({ procedureId: id, revision: 2, abandonedDraftCount: 2 });
    const drafts = await sql(
      `SELECT status, revision FROM public.procedure_drafts WHERE procedure_id = $1 ORDER BY status`,
      [id],
    );
    expect(drafts).toEqual([
      { status: 'ABANDONED', revision: '2' },
      { status: 'ABANDONED', revision: '2' },
      { status: 'CLOSED_PUBLISHED', revision: '1' },
    ]);
    const [row] = await sql(`SELECT status, revision FROM public.procedures WHERE id = $1`, [id]);
    expect(row).toEqual({ status: 'ARCHIVED', revision: '2' });
  });

  it.each(['IN_REVIEW', 'APPROVED', 'PUBLISHED'])(
    'refuses while a version is %s, leaving everything as it was',
    async (state) => {
      const id = String(
        (await createOk(`qms.hold-${state.toLowerCase().replace('_', '-')}`))['procedureId'],
      );
      const [draft] = await seedDrafts(id, ['OPEN']);
      const version = versionRow(tenantId, id, String(draft?.id));
      await insertInto(tdb.postgres, 'procedure_versions', version);
      if (state !== 'IN_REVIEW') await sql(approveSql(version.id));
      if (state === 'PUBLISHED') await sql(publishSql(version.id));
      const response = await archive(id, 1);
      expect(codeOf(response)).toBe('PRECONDITION_FAILED');
      expect(response.body.error?.fieldErrors?.[0]).toMatchObject({
        code: 'CUSTOM:ACTIVE_VERSIONS',
      });
      const [row] = await sql(
        `SELECT p.status, (SELECT status FROM public.procedure_drafts WHERE procedure_id = p.id) AS draft
           FROM public.procedures p WHERE p.id = $1`,
        [id],
      );
      expect(row).toEqual({ status: 'ACTIVE', draft: 'OPEN' });
    },
  );

  it('archives a procedure whose versions are retired or returned, and only once', async () => {
    const id = String((await createOk('qms.retired'))['procedureId']);
    const [draft] = await seedDrafts(id, ['OPEN']);
    const version = versionRow(tenantId, id, String(draft?.id));
    await insertInto(tdb.postgres, 'procedure_versions', version);
    await sql(
      `UPDATE public.procedure_versions SET state = 'DRAFT', returned_reason = 'REJECTED' WHERE id = $1`,
      [version.id],
    );
    expect(ok(await archive(id, 1))).toMatchObject({ revision: 2, abandonedDraftCount: 1 });
    const again = await archive(id, 2);
    expect(codeOf(again)).toBe('PRECONDITION_FAILED');
    expect(again.body.error?.fieldErrors?.[0]).toMatchObject({ code: 'CUSTOM:PROCEDURE_ARCHIVED' });
  });

  it('needs the owner and the expected revision', async () => {
    const id = (await createOk('qms.guard'))['procedureId'];
    expect((await archive(id, 1, user(AUTHOR))).body.ok).toBe(false);
    expect(codeOf(await archive(id, 5))).toBe('CONFLICT_STALE_REVISION');
  });
});

describe('getProcedure and listProcedures', () => {
  it('gets a procedure by id or by key, and says NOT_FOUND otherwise', async () => {
    const created = await createOk('qms.get', { domain: 'manufacturing' });
    const byId = ok(
      await api.query(user(READER), 'getProcedure', { procedureId: created['procedureId'] }),
    );
    expect(byId).toMatchObject({
      id: created['procedureId'],
      key: 'qms.get',
      name: 'Procedure qms.get',
      status: 'ACTIVE',
      ownerAccountId: OWNER,
      criticality: 'STANDARD',
      latestPublishedVersionId: null,
      revision: 1,
      policyOverrides: {},
    });
    expect(ok(await api.query(user(READER), 'getProcedure', { key: 'qms.get' }))).toEqual(byId);
    expect(codeOf(await api.query(user(READER), 'getProcedure', { key: 'qms.missing' }))).toBe(
      'NOT_FOUND',
    );
    expect(codeOf(await api.query(user(STRANGER), 'getProcedure', { key: 'qms.get' }))).toBe(
      'NOT_FOUND',
    );
    expect(codeOf(await api.query(user(READER), 'getProcedure', {}))).toBe('VALIDATION_FAILED');
    expect(
      codeOf(
        await api.query(user(READER), 'getProcedure', {
          key: 'qms.get',
          procedureId: created['procedureId'],
        }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('lists by name, filters, and pages', async () => {
    await createOk('qms.alpha', { name: 'Supplier qualification', domain: 'manufacturing' });
    await createOk('qms.beta', { name: 'Incoming inspection', domain: 'manufacturing' });
    await createOk('hr.gamma', { name: 'Onboarding', domain: 'people' }, user(AUTHOR));
    const archived = (await createOk('qms.delta', { name: 'Zeta retired' }))['procedureId'];
    ok(await archive(archived, 1));

    const all = items(await api.query(user(READER), 'listProcedures', {}));
    expect(all.map((p) => p['key'])).toEqual(['qms.beta', 'hr.gamma', 'qms.alpha', 'qms.delta']);

    const list = async (params: Record<string, unknown>) =>
      items(await api.query(user(READER), 'listProcedures', params)).map((p) => p['key']);
    expect(await list({ status: 'ARCHIVED' })).toEqual(['qms.delta']);
    expect(await list({ status: 'ACTIVE', domain: 'manufacturing' })).toEqual([
      'qms.beta',
      'qms.alpha',
    ]);
    expect(await list({ ownerAccountId: AUTHOR })).toEqual(['hr.gamma']);
    expect(await list({ text: 'qualif' })).toEqual(['qms.alpha']);
    expect(await list({ text: 'SUPPLIER' })).toEqual(['qms.alpha']);
    expect(await list({ text: '%%' })).toEqual([]);
    expect(await list({ text: 'nothing like it' })).toEqual([]);

    const firstPage = ok(await api.query(user(READER), 'listProcedures', {}, { limit: 2 }));
    expect((firstPage['items'] as { key: string }[]).map((p) => p.key)).toEqual([
      'qms.beta',
      'hr.gamma',
    ]);
    expect(firstPage['nextCursor']).toEqual(expect.any(String));
    const secondPage = ok(
      await api.query(
        user(READER),
        'listProcedures',
        {},
        { limit: 2, cursor: String(firstPage['nextCursor']) },
      ),
    );
    expect((secondPage['items'] as { key: string }[]).map((p) => p.key)).toEqual([
      'qms.alpha',
      'qms.delta',
    ]);
    expect(secondPage['nextCursor']).toBeUndefined();
  });

  it('shows another tenant nothing, and an unprivileged caller is refused', async () => {
    await createOk('qms.private');
    const other = api.site();
    other.accounts.set(ADMIN, 'Ada');
    other.admins.add(ADMIN);
    const otherAdmin = { site: other, accountId: ADMIN, userToken: true };
    ok(await api.command(otherAdmin, 'claimTenantAdministration', {}));
    ok(
      await api.command(otherAdmin, 'assignRole', {
        roleKey: 'PARTICIPANT',
        principal: { type: 'USER', id: ADMIN },
      }),
    );
    api.expirePolicyCache();
    expect(items(await api.query(otherAdmin, 'listProcedures', {}))).toEqual([]);
    expect(codeOf(await api.query(otherAdmin, 'getProcedure', { key: 'qms.private' }))).toBe(
      'NOT_FOUND',
    );
    expect((await api.query(user(STRANGER), 'listProcedures', {})).body.ok).toBe(false);
  });
});

describe('listProcedureTemplates', () => {
  it('answers an empty list while no template registry is composed', async () => {
    expect(items(await api.query(user(READER), 'listProcedureTemplates', {}))).toEqual([]);
    expect(
      items(await api.query(user(READER), 'listProcedureTemplates', { domain: 'manufacturing' })),
    ).toEqual([]);
  });
});
