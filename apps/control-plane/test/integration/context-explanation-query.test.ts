import type {
  AuditWriter,
  AuthorizationService,
  AuthzDecision,
  OutboxWriter,
  TenantId,
} from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeJira } from '../../src/modules/context/__tests__/fakes/fake-jira.js';
import { NOW } from '../../src/modules/context/__tests__/fixtures/derivation.js';
import {
  referenceCatalog,
  scopedQualityContract,
} from '../../src/modules/context/__tests__/fixtures/scoped-quality.js';
import {
  EVALUATOR,
  snapshotInput,
} from '../../src/modules/context/__tests__/fixtures/snapshots.js';
import {
  ContextRegistry,
  ExplanationService,
  JiraViewerAccess,
  SnapshotWriter,
} from '../../src/modules/context/index.js';
import type {
  DecisionChainView,
  DecisionId,
  DecisionRecordReader,
  DecisionTraceView,
  RegisteredContract,
} from '../../src/modules/context/index.js';
import { buildSnapshot } from '../../src/modules/context/domain/snapshot-builder.js';
import type { JiraIssue } from '../../src/modules/context/ports/jira-register.port.js';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';

/**
 * `getDecisionExplanation` over HTTP, as `main-api.ts` composes it (S05 design §5.8, IF-18): the
 * kernel gates `execution.read` and the tenant's decision, the service re-checks the viewer's
 * source access per call (S05-AC-033), and a stranger or another tenant's decision is NOT_FOUND.
 */
const ADMIN = '557058:admin-0001';
const READER = '557058:reader-0004';
const STRANGER = '557058:stranger-0009';

const ids = new UlidGenerator();
const clock = new FixedClock(NOW);
const audit: AuditWriter = { append: () => Promise.resolve(ids.next('aud') as never) };
const outbox: OutboxWriter = { enqueue: () => Promise.resolve(ids.next('obx')) };
const writer = new SnapshotWriter({ ids, audit, outbox });
const registry = new ContextRegistry({ clock, ids, catalog: referenceCatalog() });

const NCR_12: JiraIssue = {
  id: '12',
  key: 'NSQ-12',
  projectId: '10001',
  version: '3',
  fields: { summary: 'Open NCR on the brake bracket' },
  links: [],
};
const CHAIN: DecisionChainView = {
  obligation: {
    obligationId: 'obl-hold-1',
    revision: 1,
    requiredActionKey: 'quality.reviewOpenFinding',
    responsibleRole: 'SUPPLIER_QUALITY_ENGINEER',
    status: 'OPEN',
  },
  rule: {
    ruleId: 'rule.open-finding-hold',
    ruleVersion: '1.0.0',
    clauseRef: { sourceId: ids.next('src'), anchor: 'sop-12#4.2', sourceVersion: 3 },
  },
  factPaths: [
    'qualityContext.applicableUnresolvedFinding',
    'qualityContext.nonWaivableBlocker',
    'qualityContext.sourceFindingIds',
  ],
};

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenant: TenantId;
let contract: RegisteredContract;
let browse: Record<string, boolean>;
const decisions = new Map<string, DecisionTraceView & { readonly tenant: TenantId }>();
const user = (accountId: string): Caller => ({ site, accountId });

const reader: DecisionRecordReader = {
  // S10's reader answers only for the caller's tenant.
  getDecision: (ctx, id) => {
    const found = decisions.get(id);
    return Promise.resolve(found?.tenant === ctx.tenantId ? found : null);
  },
  getRunContextStatus: () => Promise.resolve([]),
  listRunDecisions: () => Promise.resolve([]),
};
// The run facts S10 would load: the reader is a participant of every run here.
const runs = {
  executionFacts: (_tx: unknown, _tenant: unknown, runId: string) =>
    Promise.resolve({
      runId,
      procedureId: 'prc_1',
      versionId: 'pv_1',
      requesterAccountId: ADMIN,
      initiatorAccountId: ADMIN,
      ownerAccountIds: [ADMIN],
      participantAccountIds: [READER],
      procedureOwnerAccountIds: [ADMIN],
      policies: {},
    }),
};
const authz: Pick<AuthorizationService, 'authorize'> = {
  authorize: () =>
    Promise.resolve({
      allowed: true,
      policyVersionId: 'pol-1',
      evaluatedPrincipal: 'user',
      reasons: [],
    } satisfies AuthzDecision),
};
const jira = new FakeJira({
  get browse() {
    return browse;
  },
  get issues() {
    return [NCR_12];
  },
});

beforeAll(async () => {
  tdb = await createTestDatabase();
  const service = new ExplanationService({
    db: { withTenantTx: (ctx, opts, fn) => tdb.db.withTenantTx(ctx, opts, fn) },
    clock,
    authz,
    decisions: reader,
    viewer: new JiraViewerAccess(jira),
  });
  api = await startAdministrationApi(tdb, {
    now: NOW,
    context: { explanations: service, decisions: reader, runs },
  });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};
const codeOf = (response: ApiResponse) => response.body.error?.code;

beforeEach(async () => {
  decisions.clear();
  browse = { '10001': true };
  site = api.site();
  site.accounts.set(ADMIN, 'Ada Admin');
  site.accounts.set(READER, 'Rae Reader');
  site.admins.add(ADMIN);
  ok(
    await api.command({ site, accountId: ADMIN, userToken: true }, 'claimTenantAdministration', {}),
  );
  tenant = await api.tenantOf(site);
  ok(
    await api.command({ site, accountId: ADMIN, userToken: true }, 'assignRole', {
      roleKey: 'PARTICIPANT',
      principal: { type: 'USER', id: READER },
    }),
  );
  api.expirePolicyCache();
  const ctx = trustedContext({
    tenantId: tenant,
    principal: { type: 'USER', accountId: EVALUATOR },
  });
  contract = await tdb.db.withTenantTx(ctx, {}, (tx) =>
    registry.registerContract(tx, tenant, {
      contract: scopedQualityContract(),
      dataOrigin: 'LIVE',
      createdBy: 'user:557058:author',
    }),
  );
});

async function decision(tenantId: TenantId, stored: boolean): Promise<DecisionId> {
  const runId = ids.next('run');
  const built = buildSnapshot(
    snapshotInput({
      id: ids.next('css'),
      contractId: contract.id,
      contractRef: contract.ref,
      contractHash: contract.hash,
      runId,
      adverse: true,
    }),
  );
  if (stored) {
    const ctx = trustedContext({
      tenantId,
      principal: { type: 'USER', accountId: EVALUATOR },
    });
    await tdb.db.withTenantTx(ctx, {}, (tx) => writer.write(tx, tenantId, built));
  }
  const decisionId = ids.next('dec');
  decisions.set(decisionId, {
    tenant: tenantId,
    decisionId,
    runId,
    subject: { kind: 'EXECUTION', id: runId },
    snapshotId: built.snapshot.id,
    chains: [CHAIN],
  });
  return decisionId;
}

const explain = (caller: Caller, decisionId: string) =>
  api.query(caller, 'getDecisionExplanation', { decisionId });
const levelOf = (result: Record<string, unknown>) =>
  (result['chains'] as { disclosureLevel: string }[])[0]?.disclosureLevel;

describe('getDecisionExplanation', () => {
  it("serves the FULL chain, then re-checks the viewer's access on the next call", async () => {
    const id = await decision(tenant, true);
    const full = ok(await explain(user(READER), id));
    expect(levelOf(full)).toBe('FULL');
    expect(full).toMatchObject({ decisionId: id });
    expect(JSON.stringify(full)).toContain('NSQ-12');
    browse = { '10001': false };
    const limited = ok(await explain(user(READER), id));
    expect(levelOf(limited)).toBe('ACTION_ONLY');
    expect(JSON.stringify(limited)).not.toMatch(/jira:issue|NSQ-|brake/);
  });

  it('marks a purged snapshot as RETENTION_EXPIRED', async () => {
    const result = ok(await explain(user(READER), await decision(tenant, false)));
    expect(levelOf(result)).toBe('ACTION_ONLY');
    expect(result['notices']).toContain('RETENTION_EXPIRED');
  });

  it('says NOT_FOUND to a stranger, for an unknown decision and across tenants', async () => {
    const id = await decision(tenant, true);
    expect(codeOf(await explain(user(STRANGER), id))).toBe('NOT_FOUND');
    expect(codeOf(await explain(user(READER), ids.next('dec')))).toBe('NOT_FOUND');
    const other = api.site();
    other.accounts.set(ADMIN, 'Ada');
    other.admins.add(ADMIN);
    const otherAdmin = { site: other, accountId: ADMIN, userToken: true };
    ok(await api.command(otherAdmin, 'claimTenantAdministration', {}));
    expect(codeOf(await explain(otherAdmin, id))).toBe('NOT_FOUND');
  });
});
