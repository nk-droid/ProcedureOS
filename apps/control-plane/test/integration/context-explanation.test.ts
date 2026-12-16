import type {
  AuditWriter,
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  ExecutionFacts,
  OutboxWriter,
  PermissionFilteredExplanation,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, UlidGenerator } from '@procedureos/kernel';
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

/**
 * T05-030: `getDecisionExplanation` over stored snapshots, a fake S10 `DecisionRecordReader` and
 * the Jira viewer re-check (design §5.8, IF-18): the FULL chain (S05-AC-031), CPR-04 identical
 * ACTION_ONLY payloads (S05-AC-032), the current viewer's access per call (S05-AC-033).
 */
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
let tenant: TenantId;
let contract: RegisteredContract;
let allowed: boolean;
let browse: Record<string, boolean>;
let readable: JiraIssue[];
const decisions = new Map<string, DecisionTraceView>();

const reader: DecisionRecordReader = {
  getDecision: (_ctx, id) => Promise.resolve(decisions.get(id) ?? null),
  getRunContextStatus: () => Promise.resolve([]),
  listRunDecisions: () => Promise.resolve([]),
};
const authz: Pick<AuthorizationService, 'authorize'> = {
  authorize: () =>
    Promise.resolve({
      allowed,
      policyVersionId: 'pol-1',
      evaluatedPrincipal: 'user',
      reasons: [],
    } satisfies AuthzDecision),
};
// The fake reads `browse` and `issues` at call time, so a test can revoke access between calls.
const jira = new FakeJira({
  get browse() {
    return browse;
  },
  get issues() {
    return readable;
  },
});
const service = new ExplanationService({
  db: {
    withTenantTx: (ctx, opts, fn) => tdb.db.withTenantTx(ctx, opts, fn),
  },
  clock,
  authz,
  decisions: reader,
  viewer: new JiraViewerAccess(jira),
});

const viewer = (accountId = EVALUATOR) =>
  trustedContext({ tenantId: tenant, principal: { type: 'USER', accountId } });
const inTenant = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(viewer(), {}, fn);

async function decision(adverse: boolean, stored = true): Promise<DecisionId> {
  const runId = ids.next('run');
  const built = buildSnapshot(
    snapshotInput({
      id: ids.next('css'),
      contractId: contract.id,
      contractRef: contract.ref,
      contractHash: contract.hash,
      runId,
      adverse,
    }),
  );
  if (stored) await inTenant((tx) => writer.write(tx, tenant, built));
  const decisionId = ids.next('dec');
  decisions.set(decisionId, {
    decisionId,
    runId,
    subject: { kind: 'EXECUTION', id: runId },
    snapshotId: built.snapshot.id,
    chains: [CHAIN],
  });
  return decisionId;
}

const explain = (id: DecisionId, accountId?: string) =>
  service.getDecisionExplanation(viewer(accountId), id);

const shape = (e: PermissionFilteredExplanation) => ({ ...e, decisionId: null, runId: null });

async function rejection(promise: Promise<unknown>): Promise<DomainRejection> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof DomainRejection)) throw new Error('expected a DomainRejection');
  return error;
}

async function provisionTenant(cloudId: string): Promise<TenantId> {
  const [row] = await tdb.postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'JIRA', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:jira::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  decisions.clear();
  allowed = true;
  browse = { '10001': true };
  readable = [NCR_12];
  tenant = await provisionTenant('cloud-explanation');
  contract = await inTenant((tx) =>
    registry.registerContract(tx, tenant, {
      contract: scopedQualityContract(),
      dataOrigin: 'LIVE',
      createdBy: 'user:557058:author',
    }),
  );
});

describe('getDecisionExplanation (design §5.8)', () => {
  it('shows the FULL chain to a viewer with access to every source (S05-AC-031)', async () => {
    const e = await explain(await decision(true));
    const [chain] = e.chains;
    expect(chain?.disclosureLevel).toBe('FULL');
    expect(chain?.rule).toMatchObject({
      ruleId: 'rule.open-finding-hold',
      ruleVersion: '1.0.0',
      clauseRef: { anchor: 'sop-12#4.2' },
    });
    expect(chain?.obligation).toMatchObject({
      requiredActionKey: 'quality.reviewOpenFinding',
      responsibleRole: 'SUPPLIER_QUALITY_ENGINEER',
    });
    const [fact] = chain?.facts ?? [];
    expect(fact).toMatchObject({
      path: 'qualityContext.applicableUnresolvedFinding',
      value: true,
      state: 'known',
    });
    expect(fact?.sources).toEqual([
      {
        objectKey: 'jira:issue:12',
        displayKey: 'NSQ-12',
        title: 'Open NCR on the brake bracket',
        version: '3',
        checkedAt: NOW,
      },
    ]);
    expect(fact?.coverage.map((c) => [c.sourceKey, c.coverage])).toEqual([
      ['qualityFindingRegister', 'COMPLETE_WITHIN_DECLARED_SCOPE'],
    ]);
    expect(chain?.facts[2]?.value).toEqual(['jira:issue:12']);
    expect(e.notices).toEqual(['SOURCES_LIMITED_TO_VIEWER_ACCESS', 'VERIFIED_AT_WITH_TOLERANCE']);
    expect(e.consistency).toEqual({
      verifiedAt: NOW,
      toleranceSeconds: 120,
      atomicExternalLock: false,
    });
  });

  it('is identical ACTION_ONLY with or without a hidden NCR for a viewer without access (S05-AC-032)', async () => {
    browse = { '10001': false };
    const hidden = await explain(await decision(true), '557058:outsider');
    const none = await explain(await decision(false), '557058:outsider');
    expect(hidden.chains[0]?.disclosureLevel).toBe('ACTION_ONLY');
    expect(shape(hidden)).toEqual(shape(none));
    expect(JSON.stringify(hidden)).not.toMatch(/jira:issue|NSQ-|brake/);
  });

  it('omits a record the viewer cannot read, also from values (PARTIAL)', async () => {
    readable = [];
    const e = await explain(await decision(true));
    const [chain] = e.chains;
    expect(chain?.disclosureLevel).toBe('PARTIAL');
    expect(chain?.facts[0]?.sources).toEqual([]);
    expect(chain?.facts[2]?.value).toEqual([]);
    expect(JSON.stringify(e)).not.toMatch(/jira:issue:12|NSQ-12/);
  });

  it("re-checks the current viewer's access on every call (S05-AC-033)", async () => {
    const id = await decision(true);
    expect((await explain(id)).chains[0]?.disclosureLevel).toBe('FULL');
    browse = { '10001': false };
    expect((await explain(id)).chains[0]?.disclosureLevel).toBe('ACTION_ONLY');
  });

  it("judges a participant grant against the decision's own run facts", async () => {
    const id = await decision(true);
    const runId = decisions.get(id)?.subject.id ?? '';
    const execution: ExecutionFacts = {
      runId,
      procedureId: 'prc_1',
      versionId: 'pv_1',
      requesterAccountId: EVALUATOR,
      initiatorAccountId: EVALUATOR,
      ownerAccountIds: [],
      participantAccountIds: [EVALUATOR],
      procedureOwnerAccountIds: [],
      policies: {},
    };
    let known = true;
    const seen: (AuthzFacts | undefined)[] = [];
    const participating = new ExplanationService({
      db: { withTenantTx: (ctx, opts, fn) => tdb.db.withTenantTx(ctx, opts, fn) },
      clock,
      authz: {
        authorize: (_ctx, _action, _resource, facts) => {
          seen.push(facts);
          return Promise.resolve({
            allowed: facts?.kind === 'EXECUTION' && facts.execution.runId === runId,
            policyVersionId: 'pol-1',
            evaluatedPrincipal: 'user',
            reasons: [],
          } satisfies AuthzDecision);
        },
      },
      decisions: reader,
      viewer: new JiraViewerAccess(jira),
      runs: { executionFacts: () => Promise.resolve(known ? execution : null) },
    });
    const explained = await participating.getDecisionExplanation(viewer(), id);
    expect(explained.chains[0]?.disclosureLevel).toBe('FULL');
    expect(seen).toEqual([expect.objectContaining({ kind: 'EXECUTION', execution })]);
    known = false;
    const gone = await rejection(participating.getDecisionExplanation(viewer(), id));
    expect(gone.code).toBe('NOT_FOUND');
    expect(seen).toHaveLength(1);
  });

  it('is NOT_FOUND for an unknown or unreadable decision; a purged snapshot is RETENTION_EXPIRED', async () => {
    expect((await rejection(explain(ids.next('dec')))).code).toBe('NOT_FOUND');
    const id = await decision(true);
    allowed = false;
    expect((await rejection(explain(id))).code).toBe('NOT_FOUND');
    allowed = true;
    const purged = await explain(await decision(true, false));
    expect(purged.chains[0]?.disclosureLevel).toBe('ACTION_ONLY');
    expect(purged.notices).toContain('RETENTION_EXPIRED');
  });
});
