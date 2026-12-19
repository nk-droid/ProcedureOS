import { RegisterBindingV1 } from '@procedureos/contracts';
import type {
  AuditWriter,
  Instant,
  OutboxEventInput,
  OutboxWriter,
  Principal,
  ScopeRef,
  Sha256,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import type { FieldMappingSetV1 } from '@procedureos/extension-sdk';
import { DomainRejection, UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FakeJira,
  JiraRegisterError,
} from '../../src/modules/context/__tests__/fakes/fake-jira.js';
import type { FakeJiraOptions } from '../../src/modules/context/__tests__/fakes/fake-jira.js';
import { NOW } from '../../src/modules/context/__tests__/fixtures/derivation.js';
import {
  FIELD_IDS,
  QUALITY_FINDING_TEMPLATE,
} from '../../src/modules/context/__tests__/fixtures/jira-register.js';
import {
  REFERENCE_PROFILE,
  referenceCatalog,
  scopedQualityContract,
} from '../../src/modules/context/__tests__/fixtures/scoped-quality.js';
import { snapshotInput } from '../../src/modules/context/__tests__/fixtures/snapshots.js';
import {
  ContextRegistry,
  ContextResolver,
  JiraRegisterAdapter,
  SnapshotWriter,
  SubjectResolution,
  contextBlockingError,
} from '../../src/modules/context/index.js';
import type {
  JiraRegisterPort,
  RegisterBindings,
  RegisteredContract,
  ResolveRequest,
} from '../../src/modules/context/index.js';
import { buildSnapshot } from '../../src/modules/context/domain/snapshot-builder.js';
import type { JiraIssue } from '../../src/modules/context/ports/jira-register.port.js';

/**
 * T05-019: resolve orchestration over the fake Jira port and PostgreSQL (design §5.5, IF-15):
 * F-NORMAL and F-ADVERSE (S05-AC-009, -010), Jira down (S05-AC-014), freshness at the controlled
 * action (S05-AC-015), the principal policy, contract checks, reuse and an unmapped scope.
 */
const at = (offsetSeconds: number) =>
  new Date(Date.parse(NOW) + offsetSeconds * 1000).toISOString() as Instant;

const FINDINGS_TEMPLATE = 'jql:quality-finding-register@1.0.0';
const ACTIONS_TEMPLATE = 'jql:capa-by-site@1.0.0';
const MAPPING: FieldMappingSetV1 = {
  ref: 'fm:jira-quality-register@1.0.0',
  fields: {
    status: { path: 'customfield_10111', type: 'string' },
    severity: { path: 'customfield_10110', type: 'string' },
    effectivenessRequired: { path: 'customfield_10113', type: 'boolean' },
    effectivenessStatus: { path: 'customfield_10114', type: 'string' },
  },
};
const SCOPE_FIELDS = {
  supplierSite: 'customfield_10101',
  receivingPlant: 'customfield_10102',
  component: 'customfield_10103',
  revision: 'customfield_10104',
} as const;
const KINDS = {
  supplierSite: 'SUPPLIER_SITE',
  receivingPlant: 'RECEIVING_PLANT',
  component: 'COMPONENT',
  revision: 'COMPONENT_REVISION',
} as const;

function binding(registerKey: string, template: string, stableIds = true): RegisterBindingV1 {
  return RegisterBindingV1.parse({
    registerKey,
    adapterRef: 'adapter:jira-scoped-quality@1.0.0',
    projectIds: ['10001'],
    jqlTemplateRef: template,
    scopeFieldBindings: Object.fromEntries(
      Object.entries(SCOPE_FIELDS).map(([dim, fieldId]) => [
        dim,
        {
          fieldId,
          mappingKind: KINDS[dim as keyof typeof KINDS],
          ...(stableIds ? { stableIdExact: true } : {}),
        },
      ]),
    ),
    domainFieldMappingsRef: MAPPING.ref,
    pageSize: 50,
    maxRecords: 500,
    revision: 1,
  });
}

const SCOPE: ScopeRef = {
  kind: 'QUALIFICATION_SCOPE',
  scopeVersionId: 'qsc_01KCN0000000000000000000QS',
  scopeHash: `sha256:${'7'.repeat(64)}` as Sha256,
  dimensions: [
    { dimension: 'supplier', canonicalKind: 'SUPPLIER', canonicalId: 'ACME' },
    { dimension: 'supplierSite', canonicalKind: 'SUPPLIER_SITE', canonicalId: 'ACME-PLZ' },
    { dimension: 'receivingPlant', canonicalKind: 'RECEIVING_PLANT', canonicalId: 'PLANT-7' },
    { dimension: 'component', canonicalKind: 'COMPONENT', canonicalId: 'BRK-17' },
    { dimension: 'revision', canonicalKind: 'COMPONENT_REVISION', canonicalId: 'BRK-17/C' },
  ],
  discoveryAnchors: [],
};

const issue = (id: number, fields: Record<string, unknown>): JiraIssue => ({
  id: String(id),
  key: `NSQ-${String(id)}`,
  projectId: '10001',
  version: '2026-12-16T09:00:00.000Z',
  fields: {
    customfield_10101: ['ACME-PLZ'],
    customfield_10102: ['PLANT-7'],
    customfield_10103: ['BRK-17'],
    customfield_10104: ['BRK-17/C'],
    ...fields,
  },
  links: [],
});
const NCR_204 = issue(204, { customfield_10111: 'OPEN', customfield_10110: 'MAJOR' });
const CAPA_88 = issue(88, {
  customfield_10111: 'IMPLEMENTED',
  customfield_10113: 'true',
  customfield_10114: 'UNVERIFIED',
});

const ids = new UlidGenerator();
const clock = new FixedClock(NOW);
const events: OutboxEventInput[] = [];
const audit: AuditWriter = { append: () => Promise.resolve(ids.next('aud') as never) };
const outbox: OutboxWriter = {
  enqueue: (_tx, event) => {
    events.push(event);
    return Promise.resolve(ids.next('obx'));
  },
};
const writer = new SnapshotWriter({ ids, audit, outbox });
const registry = new ContextRegistry({ clock, ids, catalog: referenceCatalog() });

let tdb: TestDatabase;
let tenant: TenantId;
let contract: RegisteredContract;
let findings: FakeJira;
let actions: FakeJira;
let bindings: Record<string, RegisterBindingV1>;

/** One adapter serves both registers; the CAPA template routes to the actions fake. */
function routed(): JiraRegisterPort {
  return {
    search: (p, request, deadline) =>
      (request.jql.includes('"CAPA"') ? actions : findings).search(p, request, deadline),
    myPermissions: (p, projects) => findings.myPermissions(p, projects),
    issueSecuritySchemes: (p, projects) => findings.issueSecuritySchemes(p, projects),
    fieldMetadata: (p, fields) => findings.fieldMetadata(p, fields),
    readIssues: (p, issueIds) => findings.readIssues(p, issueIds),
  };
}

const adapter = new JiraRegisterAdapter({
  port: routed(),
  templates: {
    [FINDINGS_TEMPLATE]: QUALITY_FINDING_TEMPLATE,
    [ACTIONS_TEMPLATE]:
      'project = {projectKey} AND {f.recordType} = "CAPA" AND {f.supplierSiteId} = {scope.supplierSite}',
  },
  fieldIds: FIELD_IDS,
  fieldMappings: { [MAPPING.ref]: MAPPING },
  sleep: () => Promise.resolve(),
});
const tenantBindings: RegisterBindings = {
  bindingFor: (_tx, _tenant, key) => Promise.resolve(bindings[key] ?? null),
};

let resolver: ContextResolver;

const ctx = (principal: Principal = { type: 'USER', accountId: '557058:evaluator' }) =>
  trustedContext({ tenantId: tenant, correlationId: ids.next('cor'), principal });
const inTenant = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => tdb.db.withTenantTx(ctx(), {}, fn);
const request = (o: Partial<ResolveRequest> = {}): ResolveRequest => ({
  contractRef: contract.ref,
  contractHash: contract.hash,
  scope: SCOPE,
  checkpoint: 'RUN_START',
  ...o,
});
const fakes = (f: FakeJiraOptions = {}, a: FakeJiraOptions = {}) => {
  findings = new FakeJira(f);
  actions = new FakeJira(a);
};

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
  events.length = 0;
  clock.set(NOW);
  fakes();
  bindings = {
    qualityFindingRegister: binding('qualityFindingRegister', FINDINGS_TEMPLATE),
    correctiveActionRegister: binding('correctiveActionRegister', ACTIONS_TEMPLATE),
  };
  resolver = new ContextResolver({
    db: tdb.db,
    clock,
    ids,
    registry,
    catalog: {
      adapter: (ref) => (ref === adapter.ref ? adapter : undefined),
      profiles: () => [REFERENCE_PROFILE],
    },
    subjects: new SubjectResolution(),
    bindings: tenantBindings,
    writer,
  });
  tenant = await provisionTenant('cloud-resolve');
  contract = await inTenant((tx) =>
    registry.registerContract(tx, tenant, {
      contract: scopedQualityContract(),
      dataOrigin: 'LIVE',
      createdBy: 'user:557058:author',
    }),
  );
});

describe('ContextResolver.resolve (design §5.5)', () => {
  it('F-NORMAL: both registers complete and clear → known (S05-AC-009)', async () => {
    const snapshot = await resolver.resolve(ctx(), request());
    expect(snapshot.state).toBe('known');
    expect(snapshot.sources.map((s) => [s.sourceKey, s.coverage])).toEqual([
      ['correctiveActionRegister', 'COMPLETE_WITHIN_DECLARED_SCOPE'],
      ['qualityFindingRegister', 'COMPLETE_WITHIN_DECLARED_SCOPE'],
    ]);
    const fields = snapshot.facts['qualityContext']?.fields ?? {};
    expect(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]))).toMatchObject({
      state: 'known',
      scopeResolved: true,
      applicableUnresolvedFinding: false,
      requiredEffectivenessUnverified: false,
      nonWaivableBlocker: false,
      sourceFindingIds: [],
    });
    expect(contextBlockingError(snapshot)).toBeNull();
    expect(events.map((e) => e.eventType)).toEqual(['ContextSnapshotRecorded']);
    expect(findings.searches[0]?.principal).toMatchObject({ accountId: '557058:evaluator' });
  });

  it('F-ADVERSE: the open finding and unverified CAPA are applicable (S05-AC-010)', async () => {
    fakes({ issues: [NCR_204] }, { issues: [CAPA_88] });
    const snapshot = await resolver.resolve(ctx(), request());
    const fields = snapshot.facts['qualityContext']?.fields ?? {};
    expect(snapshot.state).toBe('known');
    expect(fields['applicableUnresolvedFinding']?.value).toBe(true);
    expect(fields['requiredEffectivenessUnverified']?.value).toBe(true);
    expect(fields['sourceFindingIds']?.value).toEqual(['jira:issue:204', 'jira:issue:88']);
  });

  it('records the project the search covered, not the placeholder a package binding declares', async () => {
    resolver = new ContextResolver({
      db: tdb.db,
      clock,
      ids,
      registry,
      catalog: {
        adapter: (ref) =>
          ref === adapter.ref
            ? {
                ref: adapter.ref,
                kind: adapter.kind,
                capabilities: adapter.capabilities,
                query: async (c, q) => ({ ...(await adapter.query(c, q)), projectIds: ['10077'] }),
              }
            : undefined,
        profiles: () => [REFERENCE_PROFILE],
      },
      subjects: new SubjectResolution(),
      bindings: tenantBindings,
      writer,
    });
    const snapshot = await resolver.resolve(ctx(), request());
    // The explanation checks the viewer against this project, so a placeholder hides every fact.
    expect(snapshot.sources.map((s) => s.declaredScope.projectIds)).toEqual([['10077'], ['10077']]);
  });

  it('Jira 503 on every attempt → UNAVAILABLE, unknown, still persisted (S05-AC-014)', async () => {
    const down = new JiraRegisterError('SOURCE_UNAVAILABLE');
    fakes({ failures: { 0: down, 1: down, 2: down } });
    const snapshot = await resolver.resolve(ctx(), request());
    expect(snapshot.sources.find((s) => s.sourceKey === 'qualityFindingRegister')?.coverage).toBe(
      'UNAVAILABLE',
    );
    expect(snapshot.state).toBe('unknown');
    expect(contextBlockingError(snapshot)?.code).toBe('CONTEXT_INCOMPLETE');
    expect((await resolver.getSnapshot(ctx(), snapshot.id)).hash).toBe(snapshot.hash);
  });

  it('an unmapped dimension leaves the source unqueried (SCOPE_UNMAPPED_FOR_SOURCE)', async () => {
    bindings['correctiveActionRegister'] = binding(
      'correctiveActionRegister',
      ACTIONS_TEMPLATE,
      false,
    );
    const snapshot = await resolver.resolve(ctx(), request());
    const capa = snapshot.sources.find((s) => s.sourceKey === 'correctiveActionRegister');
    expect(capa?.reasons.some((r) => r.startsWith('SCOPE_UNMAPPED_FOR_SOURCE'))).toBe(true);
    expect(actions.searches).toHaveLength(0);
    expect(snapshot.state).toBe('unknown');
  });

  it('reuses a fresh snapshot of the same user and refreshes on demand (S05-DR-111)', async () => {
    const first = await resolver.resolve(ctx(), request());
    clock.set(at(30));
    const second = await resolver.resolve(ctx(), request());
    expect(second.reusedFromSnapshotId).toBe(first.id);
    expect(findings.searches).toHaveLength(1);
    const forced = await resolver.resolve(ctx(), request({ forceRefresh: true }));
    expect(forced.reusedFromSnapshotId).toBeUndefined();
    expect(findings.searches).toHaveLength(2);
  });

  it('rejects APP principals, undeclared checkpoints and a different contract hash', async () => {
    const app = await rejection(
      resolver.resolve(ctx({ type: 'APP', reason: 'PRODUCT_TRIGGER' }), request()),
    );
    expect([app.code, app.reason]).toEqual(['PRECONDITION_FAILED', 'PRINCIPAL_NOT_PERMITTED']);
    const runStartOnly = await inTenant((tx) =>
      registry.registerContract(tx, tenant, {
        contract: { ...scopedQualityContract('1.1.0'), checkpoints: ['RUN_START'] },
        dataOrigin: 'LIVE',
        createdBy: 'user:557058:author',
      }),
    );
    const checkpoint = await rejection(
      resolver.resolve(
        ctx(),
        request({
          contractRef: runStartOnly.ref,
          contractHash: runStartOnly.hash,
          checkpoint: 'QUALIFICATION_DECISION',
        }),
      ),
    );
    expect([checkpoint.code, checkpoint.reason]).toEqual([
      'VALIDATION_FAILED',
      'CHECKPOINT_NOT_DECLARED',
    ]);
    const hash = await rejection(
      resolver.resolve(ctx(), request({ contractHash: `sha256:${'0'.repeat(64)}` as Sha256 })),
    );
    expect([hash.code, hash.reason]).toEqual(['PRECONDITION_FAILED', 'CONTRACT_HASH_MISMATCH']);
    expect(findings.searches).toHaveLength(0);
  });
});

describe('ContextResolver.assertFresh (design §4.4 item 7)', () => {
  it('passes before fresh_until, is CONTEXT_STALE after, and a re-resolve is fresh (S05-AC-015)', async () => {
    const snapshot = await resolver.resolve(ctx(), request());
    await inTenant((tx) => resolver.assertFresh(tx, ctx(), snapshot.id, at(60)));
    const stale = await rejection(
      inTenant((tx) => resolver.assertFresh(tx, ctx(), snapshot.id, at(121))),
    );
    expect(stale.code).toBe('CONTEXT_STALE');
    clock.set(at(121));
    const again = await resolver.resolve(ctx(), request());
    expect(again.reusedFromSnapshotId).toBeUndefined();
    await inTenant((tx) => resolver.assertFresh(tx, ctx(), again.id, at(122)));
  });

  it('a background snapshot is SNAPSHOT_NOT_ELIGIBLE', async () => {
    const input = snapshotInput({
      id: ids.next('css'),
      contractId: contract.id,
      contractRef: contract.ref,
      contractHash: contract.hash,
      purpose: 'BACKGROUND_REFRESH',
      accessContext: 'APP_SERVICE_PRINCIPAL',
    });
    const built = buildSnapshot({
      ...input,
      evaluation: { ...input.evaluation, principalKind: 'SYSTEM_JOB' },
    });
    await inTenant((tx) => writer.write(tx, tenant, built));
    const error = await rejection(
      inTenant((tx) => resolver.assertFresh(tx, ctx(), built.snapshot.id, at(1))),
    );
    expect([error.code, error.reason]).toEqual(['PRECONDITION_FAILED', 'SNAPSHOT_NOT_ELIGIBLE']);
    const missing = await rejection(
      inTenant((tx) => resolver.assertFresh(tx, ctx(), ids.next('css'), at(1))),
    );
    expect(missing.code).toBe('NOT_FOUND');
  });
});
