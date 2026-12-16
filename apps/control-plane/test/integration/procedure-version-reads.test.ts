import { pathToFileURL } from 'node:url';
import { compile } from '@procedureos/compiler';
import type { CompilerOptions, ResolutionEnvironment } from '@procedureos/compiler';
import { repoRoot } from '@procedureos/kernel/testing';
import type { ProcedureVersionReader, TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { diffStoredIRs } from '../../src/modules/compiler/services/diff-service.js';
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

/**
 * The S19 reference procedure, v1.0.0 and v1.1.0, compiled as publication compiles them. The
 * package's own test support builds the compile environment; it sits outside this package's
 * source root, so it is loaded at run time.
 */
type S19Support = {
  readonly PUBLICATION_OPTIONS: CompilerOptions;
  readonly procedureText: () => string;
  readonly procedureTextV11: () => string;
  readonly referenceEnvironment: (version: '1.0.0' | '1.1.0') => ResolutionEnvironment;
};
async function compileS19() {
  const support = (await import(
    pathToFileURL(
      `${repoRoot()}/packages/industry-manufacturing/test/package/support/compile-env.ts`,
    ).href
  )) as S19Support;
  const one = (text: string, version: '1.0.0' | '1.1.0') => {
    const output = compile(
      { text },
      support.referenceEnvironment(version),
      support.PUBLICATION_OPTIONS,
    );
    if (output.ir === null) throw new Error(`S19 ${version} does not compile`);
    return { irHash: output.ir.hashes.irHash, ir: structuredClone(output.ir) as unknown };
  };
  return {
    '1.0.0': one(support.procedureText(), '1.0.0'),
    '1.1.0': one(support.procedureTextV11(), '1.1.0'),
  };
}
let S19: Awaited<ReturnType<typeof compileS19>>;
const storedIr = new Map<string, unknown>();
// `getArtifact` is S09's (the binding work); this answers from the compiled fixtures meanwhile.
const versions: Pick<ProcedureVersionReader, 'getArtifact'> = {
  getArtifact: (_tx, _ctx, id) =>
    Promise.resolve({
      manifest: {} as never,
      ir: storedIr.get(id),
      artifactHash: HASH,
      signatureStatus: 'UNSIGNED_NO_KEY',
      integrityStatus: 'VERIFIED',
    }),
};

beforeAll(async () => {
  S19 = await compileS19();
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  api = await startAdministrationApi(tdb, {
    now: NOW,
    procedure: {
      versions,
      diff: { diff: (_ctx, left, right) => Promise.resolve(diffStoredIRs(left, right)) },
    },
  });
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

async function seedVersion(
  procedureId: string,
  semver: string,
  publish: boolean,
  extra: Record<string, unknown> = {},
) {
  const draft = draftRow(tenantId, procedureId, { status: 'CLOSED_PUBLISHED' });
  await insertInto(tdb.postgres, 'procedure_drafts', draft);
  const version = versionRow(tenantId, procedureId, draft.id, {
    semver,
    review_policy: JSON.stringify({ minApprovals: 2 }),
    ...extra,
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
      compilationId: second.version.compilation_id,
      irHash: HASH,
      candidateHash: HASH,
      authorAccountId: '557058:author-0001',
      releaseNotes: 'First release',
      approvals: { counted: 0, required: 2 },
    });
    expect(items[0]).not.toHaveProperty('publishedAt');
    // Only a version returned to DRAFT offers its draft again.
    expect(items[0]).not.toHaveProperty('draftId');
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

describe('getProcedureVersionDiff', () => {
  async function seedS19(key: string) {
    const id = await createProcedure(key);
    const v10 = await seedVersion(id, '1.0.0', true, { ir_hash: S19['1.0.0'].irHash });
    const v11 = await seedVersion(id, '1.1.0', true, { ir_hash: S19['1.1.0'].irHash });
    storedIr.set(v10.version.id, S19['1.0.0'].ir);
    storedIr.set(v11.version.id, S19['1.1.0'].ir);
    return { id, from: v10.version.id, to: v11.version.id };
  }
  const diff = (caller: Caller, params: Record<string, unknown>) =>
    api.query(caller, 'getProcedureVersionDiff', params);

  it('diffs v1.0.0 to v1.1.0 of the reference procedure: material changes with provenance', async () => {
    const { id, from, to } = await seedS19('qms.diff');
    const result = ok(
      await diff(user(READER), { procedureId: id, fromVersionId: from, toVersionId: to }),
    );
    expect(result).toMatchObject({
      identical: false,
      material: true,
      from: { releaseVersion: '1.0.0', irHash: S19['1.0.0'].irHash },
      to: { releaseVersion: '1.1.0', irHash: S19['1.1.0'].irHash },
    });
    const changes = result['changes'] as {
      class: string;
      material: boolean;
      subject: { id: string };
    }[];
    expect(
      changes.some((c) => c.class === 'NODE_ADDED' && c.subject.id === 'inspectFirstArticle'),
    ).toBe(true);
    expect(changes.every((c) => typeof c.material === 'boolean')).toBe(true);
    // Same versions the other way round is the same call with the sides swapped.
    const same = ok(
      await diff(user(READER), { procedureId: id, fromVersionId: from, toVersionId: from }),
    );
    expect(same).toMatchObject({ identical: true, changes: [] });
  });

  it("refuses a version that is not published or not the procedure's", async () => {
    const { id, from } = await seedS19('qms.diff-refuse');
    const candidate = await seedVersion(id, '1.2.0', false, { ir_hash: S19['1.1.0'].irHash });
    const unpublished = await diff(user(READER), {
      procedureId: id,
      fromVersionId: from,
      toVersionId: candidate.version.id,
    });
    expect(codeOf(unpublished)).toBe('VALIDATION_FAILED');
    const otherId = await createProcedure('qms.diff-other');
    const foreign = await seedVersion(otherId, '1.0.0', true, { ir_hash: S19['1.0.0'].irHash });
    expect(
      codeOf(
        await diff(user(READER), {
          procedureId: id,
          fromVersionId: from,
          toVersionId: foreign.version.id,
        }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('says NOT_FOUND to a stranger and across tenants', async () => {
    const { id, from, to } = await seedS19('qms.diff-hidden');
    const params = { procedureId: id, fromVersionId: from, toVersionId: to };
    expect(codeOf(await diff(user(STRANGER), params))).toBe('NOT_FOUND');
    const other = api.site();
    other.accounts.set(ADMIN, 'Ada');
    other.admins.add(ADMIN);
    const otherAdmin = { site: other, accountId: ADMIN, userToken: true };
    ok(await api.command(otherAdmin, 'claimTenantAdministration', {}));
    expect(codeOf(await diff(otherAdmin, params))).toBe('NOT_FOUND');
  });
});
