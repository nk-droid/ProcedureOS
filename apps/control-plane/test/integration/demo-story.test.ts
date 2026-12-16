import type { Instant, TenantId } from '@procedureos/contracts';
import {
  GRAPH_DISCOVERY_ADAPTER,
  canonicalRecordScopeValue,
  QUALITY_CONTEXT_PROFILE,
  QUALITY_REGISTER_BINDINGS,
  QUALITY_REGISTER_FIELDS,
  QUALITY_REGISTER_FIELD_MAPPING,
  QUALITY_REGISTER_TEMPLATES,
  manufacturingCompileCatalog,
} from '../../src/composition/industry.js';
import { AuditPayloadRegistry, KernelAuditWriter, UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeContext } from '../../src/composition/context.js';
import { executionAuthzFacts } from '../../src/composition/decision-records.js';
import type { ComposedContext } from '../../src/composition/context.js';
import { FakeJira } from '../../src/modules/context/__tests__/fakes/fake-jira.js';
import { scopedQualityContract } from '../../src/modules/context/__tests__/fixtures/scoped-quality.js';
import { createSiteResolver } from '../../src/modules/context/adapters/jira-register/site-resolver.js';
import { JiraRegisterAdapter, JiraViewerAccess } from '../../src/modules/context/index.js';
import { ExecutionIssueLinkRepository } from '../../src/modules/integration/index.js';
import { RuntimeQueryRepository } from '../../src/modules/runtime/index.js';
import { NORTHSTAR_SOP_ADF } from '../../src/modules/source/__tests__/fixtures/northstar-sop.js';
import type { JiraRegisterPort } from '../../src/modules/context/index.js';
import type { JiraIssue } from '../../src/modules/context/ports/jira-register.port.js';
import { createSeedInvoker } from '../../src/scripts/seed-demo.js';
import { loadSeedTool } from '../../src/scripts/seed-tool.js';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, ApiResponse, Caller } from './support/administration-api.js';
import { procedureDocument } from './support/manufacturing-package.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * The R1 demo story (SEQ-03–SEQ-08, plans/specs/23-codegeist-submission) through the composition
 * `main-api.ts` uses (`composeExecution` in the admin-api harness) over PostgreSQL. Only the
 * Atlassian ports are fakes: the scripted Confluence page (SOP-SQ-001 v1.0) and the Jira quality
 * register holding NCR-204. Personas and role mappings come from the S19 COMPACT_3 seed.
 */

const NOW = '2026-12-16T10:00:00.000Z' as Instant;
const ADMIN = '557058:admin-0001';
const U1 = '557058:persona-u1';
const U2 = '557058:persona-u2';
const U3 = '557058:persona-u3';
const PROCEDURE_KEY = 'manufacturing.scoped-supplier-qualification';
/** CAPA-88, the corrective action the effectiveness follow-up is linked to. */
const CAPA_88 = `cap_01KCN${'0'.repeat(15)}CAPA88`;

/** The QR-101 start inputs the execution workspace sends (key plus scope). */
/** The Jira id of the QR-101 request issue the run is started from (issue panel). */
const QR_101_ISSUE_ID = '10101';

const QR_101 = {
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

let tdb: TestDatabase;
let api: AdministrationApi;
let context: ComposedContext;
let tenantId: TenantId;
let caller: (accountId: string) => Caller;
const findings = new FakeJira({ issues: [NCR_204] });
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

const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};
const errorOf = (response: ApiResponse) => (response.body.ok ? null : response.body.error);
const expected = (aggregate: string, id: unknown, revision: number) => ({
  expected: [{ aggregate, id, revision }],
});
const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);
const stepOf = async (runId: unknown, nodeId: string) => {
  const [row] = await sql<{ id: string; state: string; revision: string }>(
    `SELECT id, state, revision FROM step_executions WHERE run_id = $1 AND node_id = $2`,
    [runId, nodeId],
  );
  if (row === undefined) throw new Error(`no step ${nodeId}`);
  return { ...row, revision: Number(row.revision) };
};
const stepRevision = (step: { id: string; revision: number }) =>
  expected('step_execution', step.id, step.revision);
const runRevisions = async (runId: unknown) => {
  const [row] = await sql<{ decision_revision: string; obligation_revision: string }>(
    `SELECT decision_revision, obligation_revision FROM execution_runs WHERE id = $1`,
    [runId],
  );
  return {
    decisionRevision: Number(row?.decision_revision),
    obligationRevision: Number(row?.obligation_revision),
  };
};
const obligationOf = async (runId: unknown, key: string) => {
  const [row] = await sql<{ id: string }>(
    `SELECT id FROM execution_obligations WHERE run_id = $1 AND obligation_key = $2`,
    [runId, key],
  );
  if (row === undefined) throw new Error(`no obligation ${key}`);
  return row.id;
};

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  const clock = new FixedClock(NOW);
  const ids = new UlidGenerator();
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
  context = composeContext({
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
  api = await startAdministrationApi(tdb, {
    now: NOW,
    factSchemas: context.registry,
    execution: {
      catalog: manufacturingCompileCatalog(),
      context: context.resolver,
      viewer: new JiraViewerAccess(jira),
    },
    integration: {
      links: new ExecutionIssueLinkRepository(clock),
      runs: executionAuthzFacts(new RuntimeQueryRepository()),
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
  ] as const) {
    site.accounts.set(id, name);
  }
  site.admins.add(ADMIN);
  caller = (accountId) => ({ site, accountId, userToken: true });
  ok(await api.command(caller(ADMIN), 'claimTenantAdministration', {}));
  tenantId = await api.tenantOf(site);
  for (const accountId of [U1, U2, U3]) {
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
}, 240_000);

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

const story: {
  snapshotId?: string;
  procedureId?: string;
  draftId?: string;
  versionId?: string;
  candidateHash?: string;
  runId?: string;
  decisionId?: string | undefined;
} = {};

describe('the R1 demo story (SEQ-03–SEQ-08)', () => {
  it('imports SOP-SQ-001 v1.0 from Confluence (S04)', async () => {
    const imported = ok(
      await api.command(caller(U1), 'importSource', {
        source: { kind: 'CONFLUENCE_PAGE', pageId: '163842' },
      }),
    );
    expect(imported).toMatchObject({ alreadyImported: false });
    expect(imported['clauseCount']).toBeGreaterThan(0);
    story.snapshotId = String(imported['snapshotId']);
  });

  it('saves the reference procedure v1.0.0 as a draft and validates it with no errors (SEQ-03)', async () => {
    const created = ok(
      await api.command(caller(U1), 'createProcedure', {
        key: PROCEDURE_KEY,
        name: 'Scoped supplier qualification',
      }),
    );
    story.procedureId = String(created['procedureId']);
    const draft = ok(
      await api.command(caller(U1), 'createProcedureDraft', {
        procedureId: story.procedureId,
        origin: 'MANUAL',
        document: procedureDocument(),
      }),
    );
    story.draftId = String(draft['draftId']);
    const validated = ok(
      await api.command(caller(U1), 'validateProcedure', {
        draftId: story.draftId,
        expectedDraftRevision: Number(draft['revision']),
      }),
    );
    expect({ status: validated['status'], counts: validated['counts'] }).toMatchObject({
      status: 'SUCCEEDED',
      counts: { error: 0 },
    });
  });

  it('submits, reviews and publishes v1.0.0; the author cannot publish (SEQ-04)', async () => {
    const submitted = ok(
      await api.command(
        caller(U1),
        'submitProcedureForReview',
        {
          draftId: story.draftId,
          semver: '1.0.0',
          releaseNotes: 'First release',
          effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
          applicability: { kind: 'ALL_SCOPES' },
        },
        expected('procedure_draft', story.draftId, 1),
      ),
    );
    story.versionId = String(submitted['versionId']);
    story.candidateHash = String(submitted['candidateHash']);
    ok(
      await api.command(caller(U2), 'recordProcedureReview', {
        versionId: story.versionId,
        candidateHash: story.candidateHash,
        outcome: 'APPROVE',
      }),
    );
    const byAuthor = await api.command(caller(U1), 'publishProcedureVersion', {
      versionId: story.versionId,
      candidateHash: story.candidateHash,
    });
    expect(errorOf(byAuthor)?.code).toBeDefined();
    const published = ok(
      await api.command(caller(U3), 'publishProcedureVersion', {
        versionId: story.versionId,
        candidateHash: story.candidateHash,
      }),
    );
    expect(published).toMatchObject({ versionId: story.versionId });
  });

  it('starts QR-101; NCR-204 makes the route ENHANCED (SEQ-05)', async () => {
    const started = ok(
      await api.command(caller(U1), 'startExecution', {
        procedureKey: PROCEDURE_KEY,
        inputs: QR_101,
        linkedIssueRef: { issueId: QR_101_ISSUE_ID },
      }),
    );
    expect(started).toMatchObject({ state: 'RUNNING', versionId: story.versionId });
    story.runId = String(started['runId']);
    const [decision] = await sql<{ id: string; route: string; snapshot_id: string }>(
      `SELECT id, route, snapshot_id FROM decision_evaluations WHERE run_id = $1`,
      [story.runId],
    );
    expect(decision?.route).toBe('ENHANCED');
    story.decisionId = decision?.id;
    const snapshot = await context.resolver.getSnapshot(
      trustedContext({ tenantId, principal: { type: 'USER', accountId: U1 } }),
      String(decision?.snapshot_id) as `css_${string}`,
    );
    expect(snapshot.scope.resolution.resolved).toBe(true);
    const fields = snapshot.facts['qualityContext']?.fields ?? {};
    expect(fields['applicableUnresolvedFinding']?.value).toBe(true);
    expect(fields['sourceFindingIds']?.value).toEqual(['jira:issue:10204']);
    expect((await stepOf(story.runId, 'collectContainment')).state).toBe('ASSIGNED');
  });

  it('links the run to the QR-101 issue and lists it in the issue panel', async () => {
    const linked = ok(
      await api.command(caller(U1), 'linkExecutionToIssue', {
        runId: story.runId,
        jiraIssueId: QR_101_ISSUE_ID,
        linkRole: 'ORIGIN_REQUEST',
      }),
    );
    expect(linked).toMatchObject({ replayed: false });
    // The control owner reads the panel: `getIssueLinks` is gated on the run register, which only
    // tenant-wide `execution.read` grants pass (participant-scoped U1 is not admitted yet).
    const panel = ok(
      await api.query(caller(U3), 'getIssueLinks', { jiraIssueId: QR_101_ISSUE_ID }),
    );
    expect(panel['links']).toEqual([
      expect.objectContaining({
        runId: story.runId,
        linkRole: 'ORIGIN_REQUEST',
        viewerAccess: 'VISIBLE',
      }),
    ]);
    // The linked run's scope chip: what its context snapshot was resolved for.
    const run = ok(await api.query(caller(U1), 'getExecution', { runId: story.runId }));
    expect(run['scopeDimensions']).toEqual({
      supplierId: QR_101.supplierId,
      supplierSiteId: QR_101.supplierSiteId,
      receivingPlantId: QR_101.receivingPlantId,
      componentId: QR_101.componentId,
      componentRevision: QR_101.componentRevision,
    });
  });

  it('explains the ENHANCED decision: NCR-204 → applicableQualityRisk → containment (SEQ-05)', async () => {
    const explained = ok(
      await api.query(caller(U1), 'getDecisionExplanation', { decisionId: story.decisionId }),
    );
    const chains = explained['chains'] as {
      obligation: { requiredActionKey: string };
      rule: { ruleId: string };
      facts: unknown[];
    }[];
    const containment = chains.find((c) => c.obligation.requiredActionKey === 'containment');
    expect(containment?.rule.ruleId).toBe('applicableQualityRisk');
    expect(JSON.stringify(containment?.facts)).toContain('applicableUnresolvedFinding');
  });

  it('routes a run whose scope does not resolve to CONTEXT_REVIEW (SEQ-06)', async () => {
    // QR-105: the request names no supplier site, so the scope cannot resolve.
    const started = ok(
      await api.command(caller(U1), 'startExecution', {
        procedureKey: PROCEDURE_KEY,
        inputs: { ...QR_101, qualificationRequestKey: 'QR-105', supplierSiteId: '' },
      }),
    );
    const [decision] = await sql<{ route: string }>(
      `SELECT route FROM decision_evaluations WHERE run_id = $1`,
      [started['runId']],
    );
    expect(decision?.route).toBe('CONTEXT_REVIEW');
  });

  it("refuses the control owner's decision before containment, naming the obligations (SEQ-07)", async () => {
    const step = await stepOf(story.runId, 'recordQualificationDecision');
    const refused = await api.command(caller(U3), 'recordQualificationDecision', {
      runId: story.runId,
      stepId: step.id,
      expectedDecisionRevision: 1,
      expectedObligationRevision: 1,
      requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
      rationale: 'Pilot supply only while NCR-204 stays open.',
    });
    const error = errorOf(refused);
    expect(error?.code).toBe('OBLIGATION_UNSATISFIED');
    expect(JSON.stringify(error)).toContain('containment');
    const audits = await sql<{ kind: string; result: string; error_code: string }>(
      `SELECT kind, result, error_code FROM kernel.audit_events
        WHERE tenant_id = $1 AND action = 'recordQualificationDecision'`,
      [tenantId],
    );
    expect(audits).toEqual([
      { kind: 'REJECTION', result: 'REJECTED', error_code: 'OBLIGATION_UNSATISFIED' },
    ]);
    // The refusal leaves the decision step as it was and stores no scope or record for the run.
    expect((await stepOf(story.runId, 'recordQualificationDecision')).state).toBe(step.state);
    const status = await api.query(caller(U3), 'getQualificationStatus', { runId: story.runId });
    expect(errorOf(status)?.code).toBe('NOT_FOUND');
  });

  it('shows the participant the containment task the route assigned (SEQ-08 entry)', async () => {
    const step = await stepOf(story.runId, 'collectContainment');
    const detail = ok(await api.query(caller(U1), 'getTaskDetail', { stepId: step.id }));
    expect(detail).toMatchObject({
      stepId: step.id,
      runId: story.runId,
      nodeId: 'collectContainment',
      state: 'ASSIGNED',
    });
  });
  /** Starts an evidence step as `submitter`, who submits; `reviewer` accepts; the step completes. */
  const collectEvidence = async (
    nodeId: string,
    obligationKey: string,
    contractRef: string,
    fields: Record<string, unknown>,
    people: { readonly submitter: string; readonly reviewer: string },
  ) => {
    const step = await stepOf(story.runId, nodeId);
    ok(
      await api.command(
        caller(people.submitter),
        'startStep',
        { runId: story.runId, stepId: step.id },
        stepRevision(step),
      ),
    );
    const obligationId = await obligationOf(story.runId, obligationKey);
    const submitted = ok(
      await api.command(caller(people.submitter), 'submitEvidence', {
        runId: story.runId,
        obligationId,
        stepId: step.id,
        expectedRevisions: await runRevisions(story.runId),
        contractRef,
        content: { type: 'STRUCTURED_VALUE', fields },
      }),
    );
    expect(submitted).toMatchObject({ acceptance: 'PENDING' });
    const assess = async (accountId: string) =>
      api.command(caller(accountId), 'recordEvidenceAssessment', {
        evidenceId: submitted['evidenceId'],
        obligationId,
        expectedRevisions: await runRevisions(story.runId),
        method: 'HUMAN_ATTESTED',
        acceptance: 'ACCEPTED',
        statement: 'Checked against the source records for the scope.',
      });
    // The submitter cannot accept their own evidence (a safe denial: no assess grant on it).
    const own = errorOf(await assess(people.submitter))?.code;
    const accepted = ok(await assess(people.reviewer));
    expect(accepted).toMatchObject({ acceptance: 'ACCEPTED', gate: { satisfied: true } });
    const done = ok(
      await api.command(
        caller(people.submitter),
        'completeStep',
        { runId: story.runId, stepId: step.id },
        stepRevision(await stepOf(story.runId, nodeId)),
      ),
    );
    expect(done).toMatchObject({ state: 'COMPLETED' });
    return { ownAssessment: own, evidenceId: submitted['evidenceId'] };
  };

  /**
   * `accountId` decides the approval step `nodeId`. The controlled-approval checkpoint re-reads the
   * context; a new snapshot ID is a material decision input, so the first attempt can meet
   * `DECISION_SUPERSEDED` (retryable). The approver reloads and decides again, as the UI does.
   */
  const approve = async (nodeId: string, accountId: string) => {
    const attempt = async () => {
      const step = await stepOf(story.runId, nodeId);
      return api.command(caller(accountId), 'decideApproval', {
        stepId: step.id,
        outcome: 'APPROVE',
        comment: 'Reviewed for the exact supplier site, plant, component and revision.',
        expected: { stepRevision: step.revision, ...(await runRevisions(story.runId)) },
      });
    };
    const first = await attempt();
    return errorOf(first)?.code === 'DECISION_SUPERSEDED' ? attempt() : first;
  };

  it('U1 submits the containment evidence and U2, not the submitter, accepts it (SEQ-08)', async () => {
    const containment = await collectEvidence(
      'collectContainment',
      'containment',
      'evidence:scoped-containment@1.0.0',
      {
        supplierId: QR_101.supplierId,
        supplierSiteId: QR_101.supplierSiteId,
        receivingPlantId: QR_101.receivingPlantId,
        componentId: QR_101.componentId,
        componentRevision: QR_101.componentRevision,
        findingRefs: ['jira:issue:10204'],
        containmentActions: 'Suspect lots quarantined; 100% sort at receiving for BRK-17 rev C.',
        suspectBatchIds: ['LOT-2026-1201'],
        quarantinedQuantity: '240',
        sortInspectionReportRef: 'confluence-page:163900',
        containmentEffectiveAt: '2026-12-15T08:00:00.000Z',
        containmentStatus: 'CONTAINED',
      },
      { submitter: U1, reviewer: U2 },
    );
    expect(containment.ownAssessment).toBe('NOT_FOUND');
    expect((await stepOf(story.runId, 'qualityReview')).state).toBe('WAITING_APPROVAL');
  });

  it("refuses the requester's own quality review; U2 approves it (SEQ-08)", async () => {
    // U1 requested the run and holds no quality-reviewer mapping: a safe denial.
    expect(errorOf(await approve('qualityReview', U1))?.code).toBe('NOT_FOUND');
    expect(ok(await approve('qualityReview', U2))).toMatchObject({ nodeResolved: true });
  });

  it('U3 approves the compliance review and the restricted disposition (SEQ-08)', async () => {
    expect(ok(await approve('complianceReview', U3))).toMatchObject({ nodeResolved: true });
    // The quality reviewer holds no control-owner mapping: a safe denial, the step stays hidden.
    expect(errorOf(await approve('approveRestrictedDisposition', U2))?.code).toBe('NOT_FOUND');
    expect(ok(await approve('approveRestrictedDisposition', U3))).toMatchObject({
      nodeResolved: true,
    });
  });

  it('U1 submits the supplier identity, U3 accepts it and U2 gives the finance approval (SEQ-08)', async () => {
    const document = (documentType: string) => ({
      documentType,
      issuer: 'Acme registry office',
      issueDate: '2026-01-15',
      expiryDate: '2027-12-31',
      documentRef: 'confluence-page:163901',
      appliesToSupplierId: QR_101.supplierId,
      appliesToSiteId: QR_101.supplierSiteId,
    });
    await collectEvidence(
      'collectSupplierIdentity',
      'supplierIdentity',
      'evidence:supplier-identity@1.0.0',
      {
        legalName: 'Acme Components GmbH',
        registrationId: 'HRB-204-ACME',
        appliesToSupplierId: QR_101.supplierId,
        appliesToSiteId: QR_101.supplierSiteId,
        documents: ['REGISTRATION_CERTIFICATE', 'TAX_CERTIFICATE', 'BANK_VERIFICATION'].map(
          document,
        ),
      },
      { submitter: U1, reviewer: U3 },
    );
    expect(ok(await approve('financeApproval', U2))).toMatchObject({ nodeResolved: true });
  });

  it('records QUALIFIED_WITH_RESTRICTIONS for the control owner, not the reviewer; the run completes (SEQ-08)', async () => {
    const step = await stepOf(story.runId, 'recordQualificationDecision');
    const decide = async (accountId: string) =>
      api.command(caller(accountId), 'recordQualificationDecision', {
        runId: story.runId,
        stepId: step.id,
        expectedDecisionRevision: (await runRevisions(story.runId)).decisionRevision,
        expectedObligationRevision: (await runRevisions(story.runId)).obligationRevision,
        requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
        restrictionInputs: {
          namedQualityOwnerAccountId: U2,
          receivingInspectionPlanRef: 'RIP-BRK-17-C',
        },
        conditionFollowUps: [{ obligationKey: 'effectivenessFollowUp', capaLinkId: CAPA_88 }],
        rationale: 'Pilot supply only while NCR-204 and CAPA-88 stay open.',
      });
    // U2 gave the independent quality review, so U2 cannot also decide.
    expect(errorOf(await decide(U2))?.code).toBe('SOD_VIOLATION');
    const recorded = ok(await decide(U3));
    expect(recorded).toMatchObject({
      disposition: 'QUALIFIED_WITH_RESTRICTIONS',
      authorityMode: 'INTERNAL_RECORD',
      externalStatus: 'NOT_APPLICABLE',
    });
    const restrictions = recorded['restrictions'] as { kind: string; isCondition: boolean }[];
    // Pilot supply only, receiving inspection, the named quality owner and the CAPA-88 follow-up.
    expect(restrictions.map((r) => [r.kind, r.isCondition])).toEqual([
      ['PERMITTED_USE', false],
      ['RECEIVING_INSPECTION_REQUIRED', false],
      ['NAMED_QUALITY_OWNER', false],
      ['EFFECTIVENESS_FOLLOW_UP', true],
    ]);
    const [run] = await sql<{ state: string }>(`SELECT state FROM execution_runs WHERE id = $1`, [
      story.runId,
    ]);
    expect(run?.state).toBe('COMPLETED');
    const [condition] = await sql<{ status: string; condition_handoff: unknown }>(
      `SELECT status, condition_handoff FROM execution_obligations
        WHERE run_id = $1 AND obligation_key = 'effectivenessFollowUp'`,
      [story.runId],
    );
    expect(condition).toMatchObject({
      status: 'ACTIVE',
      condition_handoff: {
        qualificationRecordId: recorded['recordId'],
        linkedCaseRef: CAPA_88,
        ownerRef: `user:${U3}`,
      },
    });
  });

  it('shows the restricted record: restrictions, the condition owner and due date, ≤ 7 days (SEQ-08)', async () => {
    const status = ok(
      await api.query(caller(U3), 'getQualificationStatus', { runId: story.runId }),
    );
    expect(status['scope']).toMatchObject({
      supplier: QR_101.supplierId,
      supplierSite: QR_101.supplierSiteId,
      receivingPlant: QR_101.receivingPlantId,
    });
    expect(status['current']).toMatchObject({
      disposition: 'QUALIFIED_WITH_RESTRICTIONS',
      effectiveDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
      isCurrent: true,
    });
    const current = status['current'] as {
      daysRemaining: number;
      restrictions: unknown[];
      conditions: unknown[];
    };
    expect(current.restrictions).toHaveLength(4);
    expect(current.daysRemaining).toBeLessThanOrEqual(7);
    const conditions = current.conditions as { kind: string; owner: unknown; dueAt?: string }[];
    expect(conditions.map((c) => [c.kind, c.owner])).toEqual([
      ['EFFECTIVENESS_FOLLOW_UP', { type: 'USER', id: U3 }],
    ]);
    expect(Date.parse(conditions[0]?.dueAt ?? '')).toBeGreaterThan(Date.parse(NOW));
  });
});
