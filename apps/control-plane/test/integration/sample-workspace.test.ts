import { createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import { SampleWorkspaceCallError } from '@procedureos/atlassian-gateway';
import type { AtlassianTransport } from '@procedureos/atlassian-gateway';
import { confluenceFixtures } from '@procedureos/atlassian-gateway/testing';
import type { TenantId } from '@procedureos/contracts';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SAMPLE_ADMIN_ACCOUNT,
  SAMPLE_CAPA_LINK_ID,
  SAMPLE_PERSONAS,
  findingIdOf,
} from '../../src/modules/sample/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * The sample workspace (judge path A1–A3, plans/specs/00-program/judge-path-and-ai-drafter.md §3)
 * through the composition `main-api.ts` uses: a judge alone on their own site loads a sample
 * workspace, switches personas with the Custom UI's headers and walks the story, separation of
 * duties included, without one Atlassian call. Threat model:
 * docs/security/sample-workspace-threat-model.md.
 */

const NOW = '2026-12-19T10:00:00.000Z';
const JUDGE = '557058:judge-0001';
const QR_101 = { key: 'QR-101', issueId: '10101', site: 'SUP-ACME-SITE-01' };

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let judge: Caller;
let liveTenant: TenantId;
let sampleTenant: TenantId;
let loadMs = 0;

const accountOf = (key: string): string => {
  const persona = SAMPLE_PERSONAS.find((p) => p.key === key);
  if (persona === undefined) throw new Error(`no persona ${key}`);
  return persona.accountId;
};
const AUTHOR = accountOf('requester-author');
const REVIEWER = accountOf('quality-reviewer');
const OWNER = accountOf('control-owner');

const as = (persona: string): Caller => ({
  ...judge,
  headers: { 'x-pos-workspace': 'sample', 'x-pos-persona': persona },
});
const author = () => as('requester-author');
const reviewer = () => as('quality-reviewer');
const owner = () => as('control-owner');

const errorOf = (response: ApiResponse) => (response.body.ok ? null : response.body.error);
function ok(response: ApiResponse): Record<string, unknown> {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
}
const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);
/** Raw SQL as `pos_app`, bound to `tenant`: what row-level security lets the app see. */
const asApp = <T extends Record<string, unknown>>(tenant: TenantId, statement: string) =>
  tdb.postgres.sql<T>(`SET app.tenant_id = '${tenant}'; ${statement}`, [], 'pos_app');

async function stepOf(runId: string, nodeId: string) {
  const [row] = await sql<{ id: string; revision: string }>(
    `SELECT id, revision FROM step_executions WHERE run_id = $1 AND node_id = $2`,
    [runId, nodeId],
  );
  if (row === undefined) throw new Error(`no step ${nodeId}`);
  return { id: row.id, revision: Number(row.revision) };
}
async function runRevisions(runId: string) {
  const [row] = await sql<{ decision_revision: string; obligation_revision: string }>(
    `SELECT decision_revision, obligation_revision FROM execution_runs WHERE id = $1`,
    [runId],
  );
  return {
    decisionRevision: Number(row?.decision_revision),
    obligationRevision: Number(row?.obligation_revision),
  };
}
async function decisionOf(runId: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `SELECT current_decision_id AS id FROM execution_runs WHERE id = $1`,
    [runId],
  );
  return row?.id ?? '';
}
async function obligationOf(runId: string, key: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `SELECT id FROM execution_obligations WHERE run_id = $1 AND obligation_key = $2`,
    [runId, key],
  );
  if (row === undefined) throw new Error(`no obligation ${key}`);
  return row.id;
}
async function runOf(tenant: TenantId, issueId: string): Promise<string> {
  const [row] = await sql<{ run_id: string }>(
    `SELECT run_id FROM execution_issue_links
      WHERE tenant_id = $1 AND jira_issue_id = $2 AND link_role = 'ORIGIN_REQUEST'`,
    [tenant, issueId],
  );
  if (row === undefined) throw new Error(`no run for issue ${issueId}`);
  return row.run_id;
}
const stepExpected = (step: { id: string; revision: number }) => ({
  expected: [{ aggregate: 'step_execution', id: step.id, revision: step.revision }],
});

/** The submitter starts the step and submits; the reviewer accepts; the submitter completes. */
async function evidence(
  runId: string,
  nodeId: string,
  obligationKey: string,
  contractRef: string,
  fields: Record<string, unknown>,
  people: { readonly submitter: Caller; readonly reviewer: Caller },
): Promise<void> {
  const step = await stepOf(runId, nodeId);
  ok(
    await api.command(
      people.submitter,
      'startStep',
      { runId, stepId: step.id },
      stepExpected(step),
    ),
  );
  const obligationId = await obligationOf(runId, obligationKey);
  const submitted = ok(
    await api.command(people.submitter, 'submitEvidence', {
      runId,
      obligationId,
      stepId: step.id,
      expectedRevisions: await runRevisions(runId),
      contractRef,
      content: { type: 'STRUCTURED_VALUE', fields },
    }),
  );
  ok(
    await api.command(people.reviewer, 'recordEvidenceAssessment', {
      evidenceId: submitted['evidenceId'],
      obligationId,
      expectedRevisions: await runRevisions(runId),
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
      statement: 'Checked against the source records for the scope.',
    }),
  );
  const current = await stepOf(runId, nodeId);
  ok(
    await api.command(
      people.submitter,
      'completeStep',
      { runId, stepId: step.id, inputs: {} },
      stepExpected(current),
    ),
  );
}

async function approve(runId: string, nodeId: string, caller: Caller): Promise<ApiResponse> {
  const step = await stepOf(runId, nodeId);
  return api.command(caller, 'decideApproval', {
    stepId: step.id,
    outcome: 'APPROVE',
    comment: 'Reviewed for the exact supplier site, plant, component and revision.',
    expected: { stepRevision: step.revision, ...(await runRevisions(runId)) },
  });
}

const scope = {
  supplierId: 'SUP-ACME',
  supplierSiteId: QR_101.site,
  receivingPlantId: 'NS-PLANT-01',
  componentId: 'BRK-17',
  componentRevision: 'C',
};

async function decide(runId: string, caller: Caller): Promise<ApiResponse> {
  const step = await stepOf(runId, 'recordQualificationDecision');
  const revisions = await runRevisions(runId);
  return api.command(caller, 'recordQualificationDecision', {
    runId,
    stepId: step.id,
    expectedDecisionRevision: revisions.decisionRevision,
    expectedObligationRevision: revisions.obligationRevision,
    requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
    restrictionInputs: {
      namedQualityOwnerAccountId: REVIEWER,
      receivingInspectionPlanRef: 'RIP-BRK-17-C',
    },
    conditionFollowUps: [
      { obligationKey: 'effectivenessFollowUp', capaLinkId: SAMPLE_CAPA_LINK_ID },
    ],
    rationale: 'Pilot supply only while the open finding and CAPA-88 stay open.',
  });
}

async function tour(): Promise<Record<string, boolean>> {
  const progress = ok(await api.query(author(), 'getSampleTourProgress', {}));
  const steps = progress['steps'] as { key: string; done: boolean }[];
  return Object.fromEntries(steps.map((s) => [s.key, s.done]));
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  // Judges install the production version, where releases must be signed (S09-AC-049).
  api = await startAdministrationApi(tdb, { now: NOW, environment: 'production', sample: true });
  site = api.site();
  site.accounts.set(JUDGE, 'Jo Judge');
  site.admins.add(JUDGE);
  judge = { site, accountId: JUDGE, userToken: true };
  // The judge's own site: claimed, with a live source the sample must never see.
  ok(await api.command(judge, 'claimTenantAdministration', {}));
  api.expirePolicyCache();
  liveTenant = await api.tenantOf(site);
  ok(
    await api.command(judge, 'assignRole', {
      roleKey: 'PROCEDURE_AUTHOR',
      principal: { type: 'USER', id: JUDGE },
    }),
  );
  api.expirePolicyCache();
  ok(
    await api.command(judge, 'importSource', {
      source: { kind: 'CONFLUENCE_PAGE', pageId: confluenceFixtures.PAGE_ID },
    }),
  );
}, 240_000);

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

describe('routing by headers (judge path A2)', () => {
  it('refuses a persona without the sample workspace header', async () => {
    const response = await api.query(
      { ...judge, headers: { 'x-pos-persona': 'quality-reviewer' } },
      'getSampleWorkspace',
      {},
    );
    expect(response.status).toBe(400);
    expect(errorOf(response)).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'headers.x-pos-persona', code: 'CUSTOM:SAMPLE_WORKSPACE_REQUIRED' }],
    });
  });

  it('tells an agent that asks for the sample workspace that none is loaded', async () => {
    const res = await api.agent({ ...judge, moduleKey: 'pos-guide' }, 'explain-route', {
      workspace: 'sample',
      issueKey: 'QR-101',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'NOT_FOUND', data: {} });
    expect(String(res.body['summary'])).toContain('Try it with sample data');
  });

  it('refuses a sample request while the tenant has no sample workspace', async () => {
    const before = ok(await api.query(judge, 'getSampleWorkspace', {}));
    expect(before).toMatchObject({ workspace: 'LIVE', status: 'NONE' });
    expect((before['personas'] as unknown[]).length).toBe(3);
    const response = await api.query(author(), 'getSampleWorkspace', {});
    expect(response.status).toBe(412);
    expect(errorOf(response)).toMatchObject({
      code: 'PRECONDITION_FAILED',
      fieldErrors: [{ path: 'headers.x-pos-workspace', code: 'CUSTOM:SAMPLE_WORKSPACE_NOT_FOUND' }],
    });
  });

  it('refuses sample-only operations in the live workspace', async () => {
    const tourLive = await api.query(judge, 'getSampleTourProgress', {});
    expect(errorOf(tourLive)?.code).toBe('PRECONDITION_FAILED');
    const revision = await api.command(judge, 'publishSampleSopRevision', {});
    expect(errorOf(revision)?.code).toBe('PRECONDITION_FAILED');
  });
});

describe('loading the sample workspace (judge path A1)', () => {
  it('loads within a request, through the command bus, without one Atlassian call', async () => {
    const calls = api.calls.length;
    const started = performance.now();
    const response = await api.command(judge, 'loadSampleWorkspace', {});
    loadMs = performance.now() - started;
    expect(api.sampleFailures).toEqual([]);
    const loaded = ok(response);
    expect(loaded).toMatchObject({ status: 'READY', created: true });
    sampleTenant = loaded['sampleTenantId'] as TenantId;
    expect(sampleTenant).not.toBe(liveTenant);
    // Every Atlassian read of the load went to the fixtures: the gateway saw nothing.
    expect(api.calls.length).toBe(calls);
    expect(loadMs).toBeLessThan(10_000);
    const [tenant] = await sql<{ kind: string; status: string; sample_of_tenant_id: string }>(
      `SELECT kind, status, sample_of_tenant_id FROM public.tenants WHERE id = $1`,
      [sampleTenant],
    );
    expect(tenant).toEqual({ kind: 'SAMPLE', status: 'ACTIVE', sample_of_tenant_id: liveTenant });
  });

  it('is idempotent: a second load returns the same workspace', async () => {
    const again = ok(await api.command(judge, 'loadSampleWorkspace', {}));
    expect(again).toEqual({ status: 'READY', sampleTenantId: sampleTenant, created: false });
    const [tenants] = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.tenants WHERE sample_of_tenant_id = $1`,
      [liveTenant],
    );
    expect(tenants?.n).toBe(1);
  });

  it('shows the workspace, its personas and what it holds', async () => {
    const live = ok(await api.query(judge, 'getSampleWorkspace', {}));
    expect(live).toMatchObject({
      workspace: 'LIVE',
      status: 'READY',
      sampleTenantId: sampleTenant,
    });
    const view = ok(await api.query(reviewer(), 'getSampleWorkspace', {}));
    expect(view).toMatchObject({
      workspace: 'SAMPLE',
      status: 'READY',
      sampleTenantId: sampleTenant,
      contextLabel: 'Sample context, not from your Jira',
      sopPageVersion: 1,
      counts: {
        sources: 1,
        procedures: 1,
        procedureVersions: 1,
        drafts: 2,
        runs: 3,
        qualificationRecords: 1,
      },
    });
    expect(view['personas']).toEqual(
      SAMPLE_PERSONAS.map((p) => ({ key: p.key, displayName: p.displayName, roles: p.roles })),
    );
  });

  it('explains an ENHANCED route with the finding behind it, for a persona who can see it', async () => {
    const list = ok(await api.query(author(), 'listExecutions', {}));
    // Each run names the request it was started from, so the list can tell them apart.
    expect(
      (list['items'] as { linkedIssueRef?: { issueId: string } }[])
        .map((run) => run.linkedIssueRef?.issueId)
        .toSorted(),
    ).toEqual(['10101', '10102', '10103']);
    const decisions: string[] = [];
    for (const run of list['items'] as { runId: string }[]) {
      const view = ok(await api.query(author(), 'getExecution', { runId: run.runId }));
      const decision = view['currentDecision'] as { decisionId: string; route: string } | undefined;
      if (decision?.route === 'ENHANCED') decisions.push(decision.decisionId);
    }
    expect(decisions.length).toBeGreaterThan(0);
    for (const decisionId of decisions) {
      const explained = ok(await api.query(author(), 'getDecisionExplanation', { decisionId }));
      const chains = explained['chains'] as {
        disclosureLevel: string;
        facts: { path: string; value: unknown; sources: { displayKey: string; title: string }[] }[];
      }[];
      expect(chains.map((c) => c.disclosureLevel)).not.toContain('ACTION_ONLY');
      const finding = chains
        .flatMap((c) => c.facts)
        .find((f) => f.path.endsWith('applicableUnresolvedFinding'));
      expect(finding?.value).toBe(true);
      expect(finding?.sources[0]?.displayKey).toMatch(/^NCR-/);
      expect(finding?.sources[0]?.title).toContain('BRK-17');
    }
  });

  it('refuses an unknown persona, and loading from inside a sample workspace', async () => {
    const unknown = await api.query(as('site-admin'), 'getSampleWorkspace', {});
    expect(unknown.status).toBe(400);
    expect(errorOf(unknown)).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: 'headers.x-pos-persona', code: 'CUSTOM:SAMPLE_PERSONA_UNKNOWN' }],
    });
    const nested = await api.command(author(), 'loadSampleWorkspace', {});
    expect(errorOf(nested)?.code).toBe('PRECONDITION_FAILED');
  });

  it('signs the releases it publishes, as production requires', async () => {
    const rows = await sql<{ signature_status: string; signing_key_id: string }>(
      `SELECT signature_status, signing_key_id FROM procedure_versions
        WHERE tenant_id = $1 AND signature_status IS NOT NULL`,
      [sampleTenant],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => `${r.signature_status} ${r.signing_key_id}`))).toEqual(
      new Set(['SIGNED test-release']),
    );
  });

  it('marks every sample row SYNTHETIC', async () => {
    const tables = await sql<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c
         JOIN information_schema.columns t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name
          AND t.column_name = 'tenant_id'
        WHERE c.table_schema IN ('public', 'kernel') AND c.column_name = 'data_origin'`,
    );
    expect(tables.length).toBeGreaterThan(10);
    const origins = new Set<string>();
    let rows = 0;
    for (const { table_name: table } of tables) {
      const schema = table === 'audit_events' || table === 'outbox_events' ? 'kernel' : 'public';
      const found = await sql<{ data_origin: string; n: number }>(
        `SELECT data_origin, count(*)::int AS n FROM ${schema}.${table}
          WHERE tenant_id = $1 GROUP BY data_origin`,
        [sampleTenant],
      ).catch(() => []);
      for (const row of found) {
        origins.add(row.data_origin);
        rows += row.n;
      }
    }
    expect(rows).toBeGreaterThan(100);
    expect([...origins]).toEqual(['SYNTHETIC']);
  });

  it('records the persona as actor and the judge as operator on every audit row', async () => {
    const rows = await sql<{ principal_ref: string; operator_ref: string | null; n: number }>(
      `SELECT principal_ref, operator_ref, count(*)::int AS n FROM kernel.audit_events
        WHERE tenant_id = $1 GROUP BY principal_ref, operator_ref ORDER BY principal_ref`,
      [sampleTenant],
    );
    expect(rows.map((r) => r.operator_ref)).toEqual(rows.map(() => JUDGE));
    const actors = rows.map((r) => r.principal_ref);
    expect(actors).not.toContain(JUDGE);
    expect(actors).not.toContain(`user:${JUDGE}`);
    for (const account of [SAMPLE_ADMIN_ACCOUNT, AUTHOR, REVIEWER, OWNER]) {
      expect(actors.some((actor) => actor.endsWith(account))).toBe(true);
    }
    // No live audit row names an operator.
    const [live] = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM kernel.audit_events
        WHERE tenant_id = $1 AND operator_ref IS NOT NULL`,
      [liveTenant],
    );
    expect(live?.n).toBe(0);
  });

  it("keeps the author's refused self-publish in the sample's audit trail", async () => {
    const [refusal] = await sql<{
      principal_ref: string;
      error_code: string;
      operator_ref: string;
    }>(
      `SELECT principal_ref, error_code, operator_ref FROM kernel.audit_events
        WHERE tenant_id = $1 AND action = 'publishProcedureVersion' AND kind = 'REJECTION'`,
      [sampleTenant],
    );
    expect(refusal?.principal_ref.endsWith(AUTHOR)).toBe(true);
    expect(refusal?.error_code).toMatch(/SOD_VIOLATION|FORBIDDEN/);
    expect(refusal?.operator_ref).toBe(JUDGE);
  });
});

describe('the Rovo agent in the sample workspace (platform depth #5)', () => {
  const agent = (tool: string, body: Record<string, unknown> = {}) =>
    api.agent({ ...judge, moduleKey: 'pos-guide' }, tool, body);
  const inSample = async (tool: string, body: Record<string, unknown> = {}) => {
    const res = await agent(tool, { workspace: 'sample', ...body });
    expect(res.status).toBe(200);
    return res.body as Record<string, unknown> & { data: Record<string, unknown> };
  };

  it('explains a sample run, its finding and its clauses, without one Atlassian call', async () => {
    const before = api.calls.length;
    const answer = await inSample('explain-route', {
      issueKey: 'QR-101',
      // The real issue on screen plays no part.
      context: { jira: { issueKey: 'NSQ-3', issueId: '10003' } },
    });
    expect(answer).toMatchObject({
      status: 'OK',
      data: {
        runId: await runOf(sampleTenant, QR_101.issueId),
        route: 'ENHANCED',
        rules: [{ rule: 'applicableQualityRisk' }],
      },
    });
    expect(answer['summary']).toMatch(
      /^Sample workspace: .*applicableUnresolvedFinding = true \(from NCR-/,
    );
    expect(answer['summary']).toContain('SQ-4.5');
    const open = await inSample('open-obligations', { run: 'QR-101' });
    expect((open.data['blockingTheDecision'] as unknown[]).length).toBeGreaterThan(0);
    const finished = await inSample('open-obligations', { run: 'QR-103' });
    expect(finished.data['blockingTheDecision']).toEqual([]);
    expect(api.calls.length).toBe(before);
  });

  it('offers the sample runs by key when none is named', async () => {
    const answer = await inSample('explain-route');
    expect(answer).toMatchObject({ status: 'NEEDS_INPUT' });
    const titles = (answer['candidates'] as { title: { text: string } }[]).map((c) => c.title.text);
    expect([...titles].sort()).toEqual(['QR-101', 'QR-102', 'QR-103']);
  });

  it('traces a clause of the sample SOP; the read is audited and ticks no tour step', async () => {
    const answer = await inSample('trace-clause', { clause: 'SQ-4.5' });
    expect(answer['status']).toBe('OK');
    expect((answer.data['usedBy'] as unknown[]).length).toBeGreaterThan(0);
    expect((await inSample('sop-changes'))['status']).toBe('OK');
    const rows = await sql<{ principal_type: string; principal_ref: string; operator_ref: string }>(
      `SELECT DISTINCT principal_type, principal_ref, operator_ref FROM kernel.audit_events
        WHERE tenant_id = $1 AND action = 'getSourceClauses' AND kind = 'READ'`,
      [sampleTenant],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      principal_type: 'AGENT_ON_BEHALF_OF_USER',
      operator_ref: JUDGE,
    });
    expect(rows[0]?.principal_ref.endsWith(AUTHOR)).toBe(true);
    const progress = ok(await api.query(author(), 'getSampleTourProgress', {}));
    expect(progress['completed']).toBe(0);
  });

  it('starts no draft there, and the live workspace only points to it', async () => {
    const drafts = () =>
      sql<{ n: string }>(`SELECT count(*) AS n FROM public.extraction_runs`).then((r) => r[0]?.n);
    const before = await drafts();
    expect((await inSample('draft-from-sop', { withoutAi: true }))['status']).toBe('DENIED');
    expect(await drafts()).toBe(before);
    const live = await agent('explain-route', { issueKey: 'QR-101' });
    expect(live.body['status']).not.toBe('OK');
    expect(JSON.stringify(live.body)).toContain('workspace \\"sample\\"');
    expect(JSON.stringify(live.body)).not.toContain('NCR-');
  });
});

describe('isolation between the live and the sample tenant', () => {
  it('serves each workspace its own sources only', async () => {
    const live = ok(await api.query(judge, 'listSources', {}));
    const sample = ok(await api.query(author(), 'listSources', {}));
    const ids = (page: Record<string, unknown>) =>
      (page['items'] as { sourceId: string }[]).map((s) => s.sourceId);
    expect(ids(live)).toHaveLength(1);
    expect(ids(sample)).toHaveLength(1);
    expect(ids(live)).not.toEqual(ids(sample));
  });

  it('lets row-level security show neither tenant the other’s rows', async () => {
    for (const table of ['sources', 'procedures', 'execution_runs', 'role_members']) {
      const [fromLive] = await asApp<{ n: number }>(
        liveTenant,
        `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = '${sampleTenant}'`,
      );
      const [fromSample] = await asApp<{ n: number }>(
        sampleTenant,
        `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = '${liveTenant}'`,
      );
      expect([table, fromLive?.n, fromSample?.n]).toEqual([table, 0, 0]);
    }
    const [own] = await asApp<{ n: number }>(
      sampleTenant,
      `SELECT count(*)::int AS n FROM public.execution_runs`,
    );
    expect(own?.n).toBe(3);
  });
});

describe('the gateway guard', () => {
  it('throws before any I/O for a call made in a sample context', async () => {
    const sent: string[] = [];
    const transport: AtlassianTransport = {
      kind: 'FORGE_REMOTE',
      send: (request) => {
        sent.push(request.path);
        return Promise.reject(new Error('no transport in a sample context'));
      },
    };
    const clock = new FixedClock(NOW);
    const core = createGatewayCore({ transport, clock });
    const ctx = {
      ...trustedContext({ tenantId: sampleTenant }),
      workspace: 'SAMPLE' as const,
      operator: { accountId: JUDGE },
    };
    const client = createJiraClient(
      { core, clock },
      { ctx, operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE', as: 'USER' },
    );
    await expect(client.getProject('NSQ')).rejects.toBeInstanceOf(SampleWorkspaceCallError);
    expect(sent).toEqual([]);
  });
});

describe('the tour, walked by personas (judge path A3)', () => {
  let runId: string;
  let calls: number;

  beforeAll(async () => {
    runId = await runOf(sampleTenant, QR_101.issueId);
    calls = api.calls.length;
  });

  it('answers many readers at once: no read holds a connection and waits for another', async () => {
    // Several times the pool of four. One nested connection per read starves it: every holder
    // waits for a holder, and all of them time out.
    const step = await stepOf(runId, 'collectContainment');
    const reads: readonly (readonly [string, Record<string, unknown>])[] = [
      ['getExecution', { runId }],
      ['listExecutions', {}],
      ['getExecutionObligations', { runId }],
      ['getRequiredEvidence', { runId }],
      ['getIssueLinks', { jiraIssueId: QR_101.issueId }],
      ['getTaskDetail', { stepId: step.id }],
      ['getDecisionExplanation', { decisionId: await decisionOf(runId) }],
    ];
    for (const [name, params] of reads) {
      const answers = await Promise.all(
        Array.from({ length: 12 }, () => api.query(author(), name, params)),
      );
      expect([name, answers.map((a) => errorOf(a)?.code).filter(Boolean)]).toEqual([name, []]);
    }
  });

  it('lists what a run needs in the order the procedure asks for it', async () => {
    const listed = ok(await api.query(author(), 'getExecutionObligations', { runId }));
    const items = listed['items'] as { key: string; activationState: string }[];
    expect(
      items.filter((o) => o.activationState === 'ACTIVATED_BY_CURRENT_DECISION').map((o) => o.key),
    ).toEqual([
      'containment',
      'independentQuality',
      'complianceReview',
      'restrictedDisposition',
      'supplierIdentity',
      'financeApproval',
      'effectivenessFollowUp',
    ]);
  });

  it('starts with no step done; the AI draft step is a hook that answers false', async () => {
    expect(await tour()).toEqual({
      SEE_SOP_CLAUSES: false,
      WATCH_COMPILER_REFUSE: false,
      TRY_EARLY_DECISION: false,
      RECORD_RESTRICTED_DECISION: false,
      IMPORT_SOP_REVISION: false,
      DRAFT_WITH_AI: false,
    });
  });

  it('1. reads the SOP clauses', async () => {
    const [snapshot] = await sql<{ id: string }>(
      `SELECT id FROM source_snapshots WHERE tenant_id = $1`,
      [sampleTenant],
    );
    const clauses = ok(await api.query(author(), 'getSourceClauses', { snapshotId: snapshot?.id }));
    expect((clauses['items'] as unknown[]).length).toBeGreaterThan(0);
    expect((await tour())['SEE_SOP_CLAUSES']).toBe(true);
  });

  it('2. watches the compiler refuse the draft that skips the independent review', async () => {
    const [state] = await sql<{ broken_draft_id: string }>(
      `SELECT broken_draft_id FROM public.sample_workspace_state WHERE tenant_id = $1`,
      [sampleTenant],
    );
    const [draft] = await sql<{ revision: string }>(
      `SELECT revision FROM procedure_drafts WHERE id = $1`,
      [state?.broken_draft_id],
    );
    const validated = ok(
      await api.command(author(), 'validateProcedure', {
        draftId: state?.broken_draft_id,
        expectedDraftRevision: Number(draft?.revision),
      }),
    );
    expect(validated['status']).toBe('FAILED');
    const codes = (validated['diagnostics'] as { code: string }[]).map((d) => d.code);
    expect(codes).toContain('OBLIGATION_UNSATISFIABLE');
    expect((await tour())['WATCH_COMPILER_REFUSE']).toBe(true);
  });

  it('3. refuses the early decision on QR-101 while the obligations are open', async () => {
    const early = await decide(runId, owner());
    expect(errorOf(early)?.code).toBe('OBLIGATION_UNSATISFIED');
    expect((await tour())['TRY_EARLY_DECISION']).toBe(true);
  });

  it('4. the personas finish QR-101; SoD refuses the reviewer’s own decision', async () => {
    await evidence(
      runId,
      'collectContainment',
      'containment',
      'evidence:scoped-containment@1.0.0',
      {
        ...scope,
        findingRefs: [`jira:issue:${findingIdOf(QR_101.site)}`],
        containmentActions: 'Suspect lots quarantined; 100% sort at receiving for BRK-17 rev C.',
        suspectBatchIds: ['LOT-2026-1201'],
        quarantinedQuantity: '240',
        sortInspectionReportRef: 'confluence-page:163900',
        containmentEffectiveAt: '2026-12-15T08:00:00.000Z',
        containmentStatus: 'CONTAINED',
      },
      { submitter: author(), reviewer: reviewer() },
    );
    // The requester cannot give the independent quality review.
    expect(errorOf(await approve(runId, 'qualityReview', author()))?.code).toBeDefined();
    ok(await approve(runId, 'qualityReview', reviewer()));
    ok(await approve(runId, 'complianceReview', owner()));
    ok(await approve(runId, 'approveRestrictedDisposition', owner()));
    const document = (documentType: string) => ({
      documentType,
      issuer: 'Acme registry office',
      issueDate: '2026-01-15',
      expiryDate: '2027-12-31',
      documentRef: 'confluence-page:163901',
      appliesToSupplierId: 'SUP-ACME',
      appliesToSiteId: QR_101.site,
    });
    await evidence(
      runId,
      'collectSupplierIdentity',
      'supplierIdentity',
      'evidence:supplier-identity@1.0.0',
      {
        legalName: 'Acme Components GmbH',
        registrationId: 'HRB-204-ACME',
        appliesToSupplierId: 'SUP-ACME',
        appliesToSiteId: QR_101.site,
        documents: ['REGISTRATION_CERTIFICATE', 'TAX_CERTIFICATE', 'BANK_VERIFICATION'].map(
          document,
        ),
      },
      { submitter: author(), reviewer: owner() },
    );
    ok(await approve(runId, 'financeApproval', reviewer()));
    // The run says who may record the decision before anyone tries.
    const mayDecide = async (caller: Caller) => {
      const view = ok(await api.query(caller, 'getExecution', { runId }));
      const step = await stepOf(runId, 'recordQualificationDecision');
      return (view['nextActions'] as { stepId: string; allowed: boolean }[]).find(
        (action) => action.stepId === step.id,
      )?.allowed;
    };
    expect(await mayDecide(owner())).toBe(true);
    expect(await mayDecide(reviewer())).toBe(false);
    expect(await mayDecide(author())).toBe(false);
    // The quality reviewer gave the independent review, so cannot also decide.
    expect(errorOf(await decide(runId, reviewer()))?.code).toBe('SOD_VIOLATION');
    const recorded = ok(await decide(runId, owner()));
    expect(recorded).toMatchObject({ disposition: 'QUALIFIED_WITH_RESTRICTIONS' });
    expect((await tour())['RECORD_RESTRICTED_DECISION']).toBe(true);
  });

  it('5. imports the SOP revision once its next page version is published', async () => {
    expect(ok(await api.command(owner(), 'publishSampleSopRevision', {}))).toEqual({
      sopPageVersion: 2,
      changed: true,
    });
    expect(ok(await api.command(owner(), 'publishSampleSopRevision', {}))).toEqual({
      sopPageVersion: 2,
      changed: false,
    });
    const imported = ok(
      await api.command(author(), 'importSource', {
        source: { kind: 'CONFLUENCE_PAGE', pageId: '163842' },
      }),
    );
    expect(imported['alreadyImported']).toBe(false);
    const progress = await tour();
    expect(progress).toMatchObject({ IMPORT_SOP_REVISION: true, DRAFT_WITH_AI: false });
    expect(Object.values(progress).filter(Boolean)).toHaveLength(5);
  });

  it('made no Atlassian call while the personas worked', () => {
    expect(api.calls.length).toBe(calls);
  });

  it('wrote each persona request’s audit row with the judge as operator', async () => {
    const [row] = await sql<{ principal_ref: string; operator_ref: string }>(
      `SELECT principal_ref, operator_ref FROM kernel.audit_events
        WHERE tenant_id = $1 AND action = 'recordQualificationDecision' AND kind = 'COMMAND'
        ORDER BY seq DESC LIMIT 1`,
      [sampleTenant],
    );
    expect(row?.principal_ref.endsWith(OWNER)).toBe(true);
    expect(row?.operator_ref).toBe(JUDGE);
  });
});

describe('resetting the sample workspace (judge path A1)', () => {
  it('gives a fresh workspace and suspends the old one', async () => {
    const reset = ok(await api.command(judge, 'resetSampleWorkspace', {}));
    expect(reset).toMatchObject({ status: 'READY', created: true });
    const fresh = reset['sampleTenantId'] as TenantId;
    expect(fresh).not.toBe(sampleTenant);
    const [old] = await sql<{ status: string; superseded_by_tenant_id: string }>(
      `SELECT status, superseded_by_tenant_id FROM public.tenants WHERE id = $1`,
      [sampleTenant],
    );
    expect(old).toEqual({ status: 'SUSPENDED', superseded_by_tenant_id: fresh });
    const [pointer] = await sql<{ sample_tenant_id: string; retired_tenant_ids: string[] }>(
      `SELECT sample_tenant_id, retired_tenant_ids FROM public.sample_workspaces
        WHERE tenant_id = $1`,
      [liveTenant],
    );
    expect(pointer).toEqual({ sample_tenant_id: fresh, retired_tenant_ids: [sampleTenant] });
    const view = ok(await api.query(author(), 'getSampleWorkspace', {}));
    expect(view).toMatchObject({ sampleTenantId: fresh, sopPageVersion: 1 });
    expect(Object.values(await tour()).filter(Boolean)).toHaveLength(0);
  });
});
