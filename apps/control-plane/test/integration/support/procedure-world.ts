import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import type {
  AuthorizationPort,
  CompileResult,
  CompilerPort,
  CoverageLedgerQuery,
  ProcedureModuleDeps,
} from '../../../src/modules/procedure/index.js';
import { startAdministrationApi } from './administration-api.js';
import type { AdministrationApi, ApiResponse, Caller, ScriptedSite } from './administration-api.js';
import { migrationsThrough } from './procedure-db.js';

/**
 * A tenant with a procedure owner, an author, two reviewers and a publisher, behind the HTTP
 * harness, with a fake compiler (S06 delivers the real one). Shared by the S09 command suites.
 */
export const NOW = '2026-12-16T10:00:00.000Z';
export const ADMIN = '557058:admin-0001';
export const OWNER = '557058:owner-0002';
export const AUTHOR = '557058:author-0003';
export const REVIEWER = '557058:reviewer-0004';
export const REVIEWER2 = '557058:reviewer-0005';
export const PUBLISHER = '557058:publisher-0006';
export const STRANGER = '557058:stranger-0009';

export type FakeCompiler = CompilerPort & {
  readonly compiled: { document: unknown; target: string }[];
  /** Diagnostics errors the next compile reports. */
  errorCount: number;
  /** The IR schema version the compiler emits. */
  irSchemaVersion: string;
  unavailable: boolean;
};

const hex = (n: number) => `sha256:${n.toString(16).padStart(64, '0').slice(-64)}`;

export function fakeCompiler(): FakeCompiler {
  let counter = 0;
  const compiler: FakeCompiler = {
    compiled: [],
    errorCount: 0,
    irSchemaVersion: '1',
    unavailable: false,
    compile(_ctx, req) {
      if (compiler.unavailable) return Promise.reject(new Error('compiler down'));
      compiler.compiled.push({ document: req.document, target: req.target });
      counter += 1;
      const result: CompileResult = {
        compilationId: `cmp_${'0'.repeat(24)}${String(counter).padStart(2, '0')}`,
        irHash: hex(1000 + counter),
        irSchemaVersion: compiler.irSchemaVersion,
        compilerVersion: '1.0.0',
        optionsHash: hex(7),
        ir: { irSchemaVersion: compiler.irSchemaVersion, n: counter },
        diagnostics: [],
        errorCount: compiler.errorCount,
        resolvedDependencies: [],
      };
      return Promise.resolve(result);
    },
    getCompilation: () => Promise.resolve(null),
    getCompiledIr: () => Promise.resolve(null),
    supportedIrSchemaVersions: () => ['1'],
  };
  return compiler;
}

export const emptyLedger: CoverageLedgerQuery = {
  publicationBlockers: () =>
    Promise.resolve({ unresolvedMaterial: [], digest: hex(5), counts: {}, mappings: [] }),
};

/** IF-09 as a fake: the command pipeline already enforced the tenant's SoD rules. */
export const allowingAuthorization: AuthorizationPort = {
  evaluateSod: () => Promise.resolve({ allowed: true }),
  hasRoleMapping: () => Promise.resolve(true),
};

/** A ledger whose unresolved material clauses a test sets. */
export function scriptedLedger() {
  const state: { unresolved: { clauseId: string; anchor: string }[] } = { unresolved: [] };
  const ledger: CoverageLedgerQuery = {
    publicationBlockers: () =>
      Promise.resolve({
        unresolvedMaterial: state.unresolved,
        digest: hex(5),
        counts: { COVERED: 2 },
        mappings: [],
      }),
  };
  return { state, ledger };
}

export type World = {
  readonly tdb: TestDatabase;
  readonly api: AdministrationApi;
  readonly compiler: FakeCompiler;
  readonly ledger: ReturnType<typeof scriptedLedger>['state'];
  site(): ScriptedSite;
  tenantId(): TenantId;
  user(accountId: string): Caller;
  /** Provisions a new the tenant, accounts and role assignments. */
  reset(): Promise<void>;
  stop(): Promise<void>;
};

export async function startWorld(extra: Partial<ProcedureModuleDeps> = {}): Promise<World> {
  const tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  const compiler = fakeCompiler();
  const scripted = scriptedLedger();
  const api = await startAdministrationApi(tdb, {
    now: NOW,
    procedure: {
      compiler,
      ledger: scripted.ledger,
      authorization: allowingAuthorization,
      ...extra,
    },
  });
  let site: ScriptedSite;
  let tenantId: TenantId;
  const world: World = {
    tdb,
    api,
    compiler,
    ledger: scripted.state,
    site: () => site,
    tenantId: () => tenantId,
    user: (accountId) => ({ site, accountId }),
    async reset() {
      compiler.errorCount = 0;
      compiler.unavailable = false;
      scripted.state.unresolved = [];
      compiler.compiled.length = 0;
      site = api.site();
      for (const [accountId, name] of [
        [ADMIN, 'Ada Admin'],
        [OWNER, 'Olu Owner'],
        [AUTHOR, 'Ana Author'],
        [REVIEWER, 'Rae Reviewer'],
        [REVIEWER2, 'Rob Reviewer'],
        [PUBLISHER, 'Pat Publisher'],
      ] as const) {
        site.accounts.set(accountId, name);
      }
      site.admins.add(ADMIN);
      const admin: Caller = { site, accountId: ADMIN, userToken: true };
      const claimed = await api.command(admin, 'claimTenantAdministration', {});
      if (!claimed.body.ok)
        throw new Error(`the bootstrap claim failed: ${JSON.stringify(claimed.body)}`);
      tenantId = await api.tenantOf(site);
      for (const [roleKey, id] of [
        ['PROCEDURE_OWNER', OWNER],
        ['PROCEDURE_AUTHOR', AUTHOR],
        ['PROCEDURE_REVIEWER', REVIEWER],
        ['PROCEDURE_REVIEWER', REVIEWER2],
        ['PUBLISHER_CONTROL_OWNER', PUBLISHER],
      ] as const) {
        ok(await api.command(admin, 'assignRole', { roleKey, principal: { type: 'USER', id } }));
      }
      api.expirePolicyCache();
    },
    async stop() {
      await api.stop();
      await tdb.stop();
    },
  };
  return world;
}

export const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};

export const errorOf = (response: ApiResponse) => response.body.error;

export const expected = (aggregate: string, id: unknown, revision: number) => ({
  expected: [{ aggregate, id, revision }],
});

/** A procedure of the owner with one draft of the author, holding a one-step document. */
export async function draftedProcedure(world: World, key = 'supplier.qualification') {
  const created = ok(
    await world.api.command(world.user(OWNER), 'createProcedure', {
      key,
      name: `Procedure ${key}`,
    }),
  );
  const procedureId = created['procedureId'] as string;
  const draft = ok(
    await world.api.command(world.user(AUTHOR), 'createProcedureDraft', {
      procedureId,
      origin: 'MANUAL',
      document: { schemaVersion: '1.1', key, steps: [{ id: 'one' }] },
    }),
  );
  return { procedureId, key, draftId: draft['draftId'] as string };
}

export const submitPayload = (draftId: string, extra: Record<string, unknown> = {}) => ({
  draftId,
  semver: '1.0.0',
  releaseNotes: 'First release',
  effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
  applicability: { kind: 'ALL_SCOPES' },
  ...extra,
});

export const submit = (
  world: World,
  draftId: string,
  revision = 1,
  extra: Record<string, unknown> = {},
  caller: Caller = world.user(OWNER),
) =>
  world.api.command(
    caller,
    'submitProcedureForReview',
    submitPayload(draftId, extra),
    expected('procedure_draft', draftId, revision),
  );

/** A candidate `IN_REVIEW`, submitted by the owner. */
export async function submittedVersion(
  world: World,
  key = 'supplier.qualification',
  extra: Record<string, unknown> = {},
) {
  const drafted = await draftedProcedure(world, key);
  const result = ok(await submit(world, drafted.draftId, 1, extra));
  return {
    ...drafted,
    versionId: result['versionId'] as string,
    candidateHash: result['candidateHash'] as string,
  };
}

export const review = (world: World, who: string, versionId: string, candidateHash: string) =>
  world.api.command(world.user(who), 'recordProcedureReview', {
    versionId,
    candidateHash,
    outcome: 'APPROVE',
  });

export const publish = (world: World, who: string, versionId: string, candidateHash: string) =>
  world.api.command(world.user(who), 'publishProcedureVersion', { versionId, candidateHash });

/** A candidate approved by an independent reviewer, ready to publish. */
export async function approvedVersion(
  world: World,
  key = 'supplier.qualification',
  extra: Record<string, unknown> = {},
) {
  const v = await submittedVersion(world, key, extra);
  ok(await review(world, REVIEWER, v.versionId, v.candidateHash));
  return v;
}
