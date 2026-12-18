import type { Instant, TenantId } from '@procedureos/contracts';
import { AuditPayloadRegistry, KernelAuditWriter, UlidGenerator } from '@procedureos/kernel';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import {
  GRAPH_DISCOVERY_ADAPTER,
  canonicalRecordScopeValue,
  QUALITY_CONTEXT_PROFILE,
  QUALITY_REGISTER_BINDINGS,
  QUALITY_REGISTER_FIELDS,
  QUALITY_REGISTER_FIELD_MAPPING,
  QUALITY_REGISTER_TEMPLATES,
  manufacturingCompileCatalog,
} from '../../../src/composition/industry.js';
import { composeContext } from '../../../src/composition/context.js';
import type { ComposedContext } from '../../../src/composition/context.js';
import { FakeJira } from '../../../src/modules/context/__tests__/fakes/fake-jira.js';
import { scopedQualityContract } from '../../../src/modules/context/__tests__/fixtures/scoped-quality.js';
import { createSiteResolver } from '../../../src/modules/context/adapters/jira-register/site-resolver.js';
import { JiraRegisterAdapter, JiraViewerAccess } from '../../../src/modules/context/index.js';
import type { JiraRegisterPort } from '../../../src/modules/context/index.js';
import type { JiraIssue } from '../../../src/modules/context/ports/jira-register.port.js';
import type { EvidenceVerifierRegistry } from '../../../src/modules/evidence/index.js';
import { ExecutionIssueLinkRepository } from '../../../src/modules/integration/index.js';
import { NORTHSTAR_SOP_ADF } from '../../../src/modules/source/__tests__/fixtures/northstar-sop.js';
import { createSeedInvoker } from '../../../src/scripts/seed-demo.js';
import { loadSeedTool } from '../../../src/scripts/seed-tool.js';
import { procedureDocument } from './manufacturing-package.js';
import { startAdministrationApi } from './administration-api.js';
import type { AdministrationApi, ApiResponse, Caller, ScriptedSite } from './administration-api.js';

/*
 * The R1 demo world: the composition `main-api.ts` uses (`composeExecution` in the admin-api
 * harness) over PostgreSQL, with the S19 COMPACT_3 personas and role mappings seeded and the
 * scoped-quality context contract registered. Only the Atlassian ports are fakes: the scripted
 * Confluence page (SOP-SQ-001 v1.0) and the Jira quality register holding NCR-204. Shared by the
 * demo story and the audit coverage suite.
 */

export const DEMO_NOW = '2026-12-16T10:00:00.000Z' as Instant;
export const ADMIN = '557058:admin-0001';
export const U1 = '557058:persona-u1';
export const U2 = '557058:persona-u2';
export const U3 = '557058:persona-u3';
/** An account the site knows that holds no role and no role mapping. */
export const STRANGER = '557058:persona-stranger';
/** Every account the world knows. */
export const DEMO_ACCOUNTS: readonly string[] = [ADMIN, U1, U2, U3, STRANGER];
export const PROCEDURE_KEY = 'manufacturing.scoped-supplier-qualification';
/** CAPA-88, the corrective action the effectiveness follow-up is linked to. */
export const CAPA_88 = `cap_01KCN${'0'.repeat(15)}CAPA88`;
/** The Jira id of the QR-101 request issue the run is started from (issue panel). */
export const QR_101_ISSUE_ID = '10101';

/** The QR-101 start inputs the execution workspace sends (key plus scope). */
export const QR_101 = {
  qualificationRequestKey: 'QR-101',
  supplierId: 'SUP-ACME',
  supplierSiteId: 'SUP-ACME-SITE-01',
  receivingPlantId: 'NS-PLANT-01',
  componentId: 'BRK-17',
  componentRevision: 'C',
  declaredCriticality: 'high',
};

// The Jira quality register (S19 `jira-quality-register@1.0.0`) as the fake site holds it. The
// site's field IDs are only known by the fields' names, as on a real site (resolved at runtime).
const SITE_IDS: Record<string, string> = Object.fromEntries(
  Object.keys(QUALITY_REGISTER_FIELDS).map((key, i) => [key, `customfield_${String(10100 + i)}`]),
);
const NCR_204: JiraIssue = {
  id: '10204',
  key: 'NCR-204',
  projectId: '10001',
  version: '2026-12-16T09:00:00.000Z',
  fields: {
    [SITE_IDS['supplierId'] ?? '']: ['SUP-ACME'],
    [SITE_IDS['supplierSiteId'] ?? '']: ['SUP-ACME-SITE-01'],
    [SITE_IDS['receivingPlantId'] ?? '']: ['NS-PLANT-01'],
    [SITE_IDS['componentId'] ?? '']: ['BRK-17'],
    [SITE_IDS['componentRevision'] ?? '']: ['C'],
    [SITE_IDS['dispositionState'] ?? '']: ['OPEN'],
    [SITE_IDS['severity'] ?? '']: ['MAJOR'],
    [SITE_IDS['nonWaivable'] ?? '']: ['false'],
  },
  links: [],
};

/**
 * Supplier sites besides QR-101's, each with its own open finding in the register, so each is a
 * scope of its own: one scope holds one current qualification record, so a suite that records
 * several decisions gives each its own site.
 */
export const EXTRA_SITES: readonly string[] = [2, 3, 4, 5, 6, 7, 8, 9].map(
  (n) => `SUP-ACME-SITE-0${String(n)}`,
);
const EXTRA_FINDINGS: readonly JiraIssue[] = EXTRA_SITES.map((site, i) => ({
  ...NCR_204,
  id: String(10211 + i),
  key: `NCR-${String(211 + i)}`,
  fields: { ...NCR_204.fields, [SITE_IDS['supplierSiteId'] ?? '']: [site] },
}));

export type DemoWorld = {
  readonly api: AdministrationApi;
  readonly context: ComposedContext;
  readonly tenantId: TenantId;
  readonly site: ScriptedSite;
  caller(accountId: string): Caller;
};

/** The thrown `ApiResponse` of a refused arrangement step, or its result. */
export function resultOf(response: ApiResponse): Record<string, unknown> {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
}

export async function startDemoWorld(
  tdb: TestDatabase,
  options: {
    readonly verifiers?: EvidenceVerifierRegistry;
    /** The AI drafter (`startAdministrationApi`'s `extraction`); default: absent. */
    readonly extraction?: Parameters<typeof startAdministrationApi>[1]['extraction'];
  } = {},
): Promise<DemoWorld> {
  const clock = new FixedClock(DEMO_NOW);
  const ids = new UlidGenerator();
  const findings = new FakeJira({ issues: [NCR_204, ...EXTRA_FINDINGS] });
  const actions = new FakeJira({ issues: [] });
  /** One adapter for both registers; the CAPA template goes to the corrective-action fake. */
  const jira: JiraRegisterPort = {
    search: (p, request, deadline) =>
      (request.jql.includes('"CAPA"') ? actions : findings).search(p, request, deadline),
    myPermissions: (p, projects) => findings.myPermissions(p, projects),
    issueSecuritySchemes: (p, projects) => findings.issueSecuritySchemes(p, projects),
    fieldMetadata: (p, fields) => findings.fieldMetadata(p, fields),
    readIssues: (p, issueIds) => findings.readIssues(p, issueIds),
  };
  const adapter = new JiraRegisterAdapter({
    port: jira,
    templates: QUALITY_REGISTER_TEMPLATES,
    fieldIds: {},
    scopeValue: canonicalRecordScopeValue,
    fieldMappings: { [QUALITY_REGISTER_FIELD_MAPPING.ref]: QUALITY_REGISTER_FIELD_MAPPING },
    sleep: () => Promise.resolve(),
    site: {
      projectKey: 'NSQ',
      resolver: createSiteResolver({
        clock,
        labels: Object.fromEntries(
          Object.entries(QUALITY_REGISTER_FIELDS).map(([key, f]) => [key, f.label]),
        ),
        source: {
          fieldList: () =>
            Promise.resolve(
              Object.entries(QUALITY_REGISTER_FIELDS).map(([key, f]) => ({
                id: SITE_IDS[key] ?? '',
                name: f.label,
              })),
            ),
          projectId: () => Promise.resolve('10001'),
        },
      }),
    },
  });
  const context = composeContext({
    db: tdb.db,
    clock,
    ids,
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: false,
    }),
    register: (catalog) => {
      catalog.registerContextAdapter(adapter);
      // Teamwork Graph discovery is not faked: its adapter is declared and never answers.
      catalog.registerContextAdapter({
        ...GRAPH_DISCOVERY_ADAPTER,
        query: () => Promise.reject(new Error('stub adapter')),
      });
      catalog.registerContextProfile(QUALITY_CONTEXT_PROFILE);
    },
    bindings: {
      bindingFor: (_tx, _tenant, key) => Promise.resolve(QUALITY_REGISTER_BINDINGS[key] ?? null),
    },
  });
  const api = await startAdministrationApi(tdb, {
    now: DEMO_NOW,
    factSchemas: context.registry,
    execution: {
      catalog: manufacturingCompileCatalog(),
      context: context.resolver,
      viewer: new JiraViewerAccess(jira),
      ...(options.verifiers === undefined ? {} : { verifiers: options.verifiers }),
    },
    ...(options.extraction === undefined ? {} : { extraction: options.extraction }),
    // The issue links read the runtime's run facts (participants included), as `main-api.ts` does.
    integration: {
      links: new ExecutionIssueLinkRepository(clock),
      // The browse proof as the signed-in user: every persona can see the request issue.
      issues: {
        visibleIssueIds: (_ctx, issueIds) =>
          Promise.resolve(new Set(issueIds.filter((id) => id === QR_101_ISSUE_ID))),
      },
    },
  });
  const site = api.site();
  // SOP-SQ-001 v1.0 as ADF: the importer reads ADF (the storage fallback is not wired).
  site.page = { format: 'atlas_doc_format', value: JSON.stringify(NORTHSTAR_SOP_ADF) };
  for (const [id, name] of [
    [ADMIN, 'Ada Admin'],
    [U1, 'Persona One'],
    [U2, 'Persona Two'],
    [U3, 'Persona Three'],
    [STRANGER, 'Sam Stranger'],
  ] as const) {
    site.accounts.set(id, name);
  }
  site.admins.add(ADMIN);
  const caller = (accountId: string): Caller => ({ site, accountId, userToken: true });
  resultOf(await api.command(caller(ADMIN), 'claimTenantAdministration', {}));
  const tenantId = await api.tenantOf(site);
  for (const accountId of [U1, U2, U3, STRANGER]) {
    await api.query(caller(accountId), 'getMyCapabilities', { resources: [] });
  }
  // The S19 COMPACT_3 personas: platform roles and the five role mappings.
  const seed = await loadSeedTool();
  const plan = seed.buildPlan(seed.files, {
    profile: 'COMPACT_3',
    accounts: { admin: ADMIN, U1, U2, U3 },
  });
  const invoker = await createSeedInvoker({ db: tdb.db, clock: api.clock, ids }, tenantId);
  const seeded = await seed.runPlan(plan, invoker);
  const failed = seeded.filter((r) => r.status !== 'DONE');
  if (failed.length > 0) throw new Error(`the seed failed: ${JSON.stringify(failed)}`);
  // The seed also grants the execution roles (PARTICIPANT to the requester, APPROVER to the
  // reviewers and the control owner).
  api.expirePolicyCache();
  // S05: the procedure's context contract, as publication would register it (IF-14).
  await tdb.db
    .withTenantTx(trustedContext({ tenantId }), {}, (tx) =>
      context.registry.registerContract(tx, tenantId, {
        contract: scopedQualityContract(),
        dataOrigin: 'LIVE',
        createdBy: `user:${U1}`,
      }),
    )
    .catch((error: unknown) => {
      throw new Error(JSON.stringify(error));
    });
  return { api, context, tenantId, site, caller };
}

/**
 * Publishes the reference procedure v1.0.0 as the story does (SEQ-03/04): U1 authors and submits,
 * U2 reviews, U3 publishes.
 */
export async function publishReferenceProcedure(world: DemoWorld): Promise<void> {
  const { api } = world;
  const caller = (accountId: string) => world.caller(accountId);
  const created = resultOf(
    await api.command(caller(U1), 'createProcedure', {
      key: PROCEDURE_KEY,
      name: 'Scoped supplier qualification',
    }),
  );
  const draft = resultOf(
    await api.command(caller(U1), 'createProcedureDraft', {
      procedureId: created['procedureId'],
      origin: 'MANUAL',
      document: procedureDocument(),
    }),
  );
  const draftId = String(draft['draftId']);
  const submitted = resultOf(
    await api.command(
      caller(U1),
      'submitProcedureForReview',
      {
        draftId,
        semver: '1.0.0',
        releaseNotes: 'First release',
        effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
        applicability: { kind: 'ALL_SCOPES' },
      },
      { expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }] },
    ),
  );
  const version = { versionId: submitted['versionId'], candidateHash: submitted['candidateHash'] };
  resultOf(
    await api.command(caller(U2), 'recordProcedureReview', { ...version, outcome: 'APPROVE' }),
  );
  resultOf(await api.command(caller(U3), 'publishProcedureVersion', version));
}
