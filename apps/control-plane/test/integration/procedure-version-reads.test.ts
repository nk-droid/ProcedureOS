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
  HASH,
  approvalRow,
  approveSql,
  draftRow,
  insert as insertInto,
  migrationsThrough,
  publishSql,
  reviewRow,
  versionRow,
} from './support/procedure-db.js';

/**
 * `listProcedureVersions` over HTTP, as `main-api.ts` composes it (S09 design §4.3): versions
 * newest first with approvals and publication, `procedure.read` on the procedure, and `NOT_FOUND`
 * for a stranger or another tenant's procedure.
 */
const NOW = '2026-12-16T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const OWNER = '557058:owner-0002';
const READER = '557058:reader-0004';
const STRANGER = '557058:stranger-0009';

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;
let admin: Caller;
const user = (accountId: string): Caller => ({ site, accountId });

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
    [READER, 'Rae Reader'],
  ] as const) {
    site.accounts.set(accountId, name);
  }
  site.admins.add(ADMIN);
  admin = { site, accountId: ADMIN, userToken: true };
  ok(await api.command(admin, 'claimTenantAdministration', {}));
  tenantId = await api.tenantOf(site);
  for (const [roleKey, id] of [
    ['PROCEDURE_OWNER', OWNER],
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
const codeOf = (response: ApiResponse) => response.body.error?.code;

async function createProcedure(key: string): Promise<string> {
  const created = ok(
    await api.command({ site, accountId: OWNER }, 'createProcedure', {
      key,
      name: `Procedure ${key}`,
    }),
  );
  return String(created['procedureId']);
}

async function seedVersion(procedureId: string, semver: string, publish: boolean) {
  const draft = draftRow(tenantId, procedureId, { status: 'CLOSED_PUBLISHED' });
  await insertInto(tdb.postgres, 'procedure_drafts', draft);
  const version = versionRow(tenantId, procedureId, draft.id, {
    semver,
    review_policy: JSON.stringify({ minApprovals: 2 }),
  });
  await insertInto(tdb.postgres, 'procedure_versions', version);
  if (publish) {
    const review = reviewRow(tenantId, version.id);
    await insertInto(tdb.postgres, 'procedure_reviews', review);
    await insertInto(
      tdb.postgres,
      'procedure_approvals',
      approvalRow(tenantId, version.id, review.id),
    );
    await sql(approveSql(version.id));
    await sql(publishSql(version.id));
  }
  return { version, draft };
}

describe('listProcedureVersions', () => {
  it('lists the versions newest first with state, hashes, draft, compilation and approvals', async () => {
    const id = await createProcedure('qms.versions');
    const first = await seedVersion(id, '1.0.0', true);
    const second = await seedVersion(id, '1.1.0', false);
    const result = ok(await api.query(user(READER), 'listProcedureVersions', { procedureId: id }));
    const items = result['items'] as Record<string, unknown>[];
    expect(items.map((i) => i['semver'])).toEqual(['1.1.0', '1.0.0']);
    expect(items[0]).toMatchObject({
      versionId: second.version.id,
      state: 'IN_REVIEW',
      draftId: second.draft.id,
      draftRevision: 3,
      compilationId: second.version.compilation_id,
      irHash: HASH,
      candidateHash: HASH,
      authorAccountId: '557058:author-0001',
      releaseNotes: 'First release',
      approvals: { counted: 0, required: 2 },
    });
    expect(items[0]).not.toHaveProperty('publishedAt');
    expect(items[1]).toMatchObject({
      versionId: first.version.id,
      state: 'PUBLISHED',
      artifactHash: HASH,
      publishedBy: '557058:author-0001',
      approvals: { counted: 1, required: 2 },
    });
    expect(items[1]?.['publishedAt']).toEqual(expect.any(String));
  });

  it('answers an empty list for a procedure without versions', async () => {
    const id = await createProcedure('qms.empty');
    expect(ok(await api.query(user(READER), 'listProcedureVersions', { procedureId: id }))).toEqual(
      { items: [] },
    );
  });

  it('says NOT_FOUND to a stranger, to an unknown id and across tenants', async () => {
    const id = await createProcedure('qms.hidden');
    expect(
      codeOf(await api.query(user(STRANGER), 'listProcedureVersions', { procedureId: id })),
    ).toBe('NOT_FOUND');
    expect(
      codeOf(
        await api.query(user(READER), 'listProcedureVersions', {
          procedureId: 'prc_01HZZZZZZZZZZZZZZZZZZZZZZZ',
        }),
      ),
    ).toBe('NOT_FOUND');
    const other = api.site();
    other.accounts.set(ADMIN, 'Ada');
    other.admins.add(ADMIN);
    const otherAdmin = { site: other, accountId: ADMIN, userToken: true };
    ok(await api.command(otherAdmin, 'claimTenantAdministration', {}));
    expect(codeOf(await api.query(otherAdmin, 'listProcedureVersions', { procedureId: id }))).toBe(
      'NOT_FOUND',
    );
  });
});
