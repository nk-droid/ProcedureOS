import type { TenantId } from '@procedureos/contracts';
import type { TenantJobContext } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drafterProvider } from '../../src/composition/extraction.js';
import type { DrafterConfig } from '../../src/composition/extraction.js';
import { RUN_DRAFTING_TASK } from '../../src/modules/extraction/index.js';
import { NORTHSTAR_SOP_ADF } from '../../src/modules/source/__tests__/fixtures/northstar-sop.js';
import type { AdministrationApi, Caller, ScriptedSite } from './support/administration-api.js';
import {
  DEMO_NOW,
  PROCEDURE_KEY,
  QR_101,
  QR_101_ISSUE_ID,
  STRANGER,
  U1,
  U2,
  U3,
  publishReferenceProcedure,
  resultOf as ok,
  startDemoWorld,
} from './support/demo-world.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * The Rovo/MCP tools end to end (platform depth #5): `POST /v1/agent/{toolKey}` over the demo
 * world (the composition `main-api.ts` uses, PostgreSQL, fake Atlassian ports only). Each call
 * arrives as an agent on behalf of a user, through the surface of the module Forge names, and
 * every read or command goes through the buses, which authorize it again. No model is called:
 * drafting runs `withoutAi`.
 */

const CONFIG: DrafterConfig = { OLLAMA_HOST: 'https://ollama.com', POS_AI_DAILY_CALL_CAP: 200 };

let tdb: TestDatabase;
let api: AdministrationApi;
let tenantId: TenantId;
let user: (accountId: string) => Caller;
let sourceId: string;
let runId: string;
let site: ScriptedSite;

/** The caller as the Rovo agent (`pos-guide`) acting for the account. */
const asAgent = (accountId: string, moduleKey = 'pos-guide'): Caller => ({
  ...user(accountId),
  moduleKey,
});

type JobMeta = {
  baseKey: string;
  correlationId: string;
  causationId: string | null;
  installationId?: string;
  cloudId?: string;
  onBehalfOf?: string;
};

/** Runs the drafting job's handler with the context the kernel's task wrapper gives it. */
async function runJob(draftRunId: string): Promise<void> {
  const [job] = await tdb.postgres.sql<{ payload: { __pos: JobMeta } }>(
    `SELECT j.payload FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = $1 AND j.payload -> 'data' ->> 'runId' = $2`,
    [RUN_DRAFTING_TASK, draftRunId],
    'pos_kernel',
  );
  if (job === undefined) throw new Error(`no job for ${draftRunId}`);
  const meta = job.payload.__pos;
  const trusted = trustedContext({
    tenantId,
    installationId: meta.installationId ?? '',
    cloudId: meta.cloudId ?? '',
    principal: {
      type: 'SYSTEM_JOB',
      jobKey: meta.baseKey,
      ...(meta.onBehalfOf === undefined ? {} : { onBehalfOf: meta.onBehalfOf }),
    },
    surface: 'WORKER',
    tokens: { user: false, app: false },
    correlationId: meta.correlationId as TenantJobContext['correlationId'],
    ...(meta.causationId === null ? {} : { causationId: meta.causationId }),
    locale: 'en',
    receivedAt: DEMO_NOW,
  });
  const signal = new AbortController().signal;
  const ctx: TenantJobContext = {
    task: RUN_DRAFTING_TASK,
    jobKey: meta.baseKey,
    attempt: 1,
    maxAttempts: 2,
    correlationId: trusted.correlationId,
    causationId: meta.causationId,
    now: DEMO_NOW,
    signal,
    tenantId,
    trusted,
    withTenantTx: (fn, opts = {}) => tdb.db.withTenantTx(trusted, { ...opts, signal }, fn),
  };
  const task = api.extraction?.task;
  if (task === undefined) throw new Error('the drafter is not composed');
  await task.handler(ctx, { runId: draftRunId });
}

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

type Body = Record<string, unknown>;
const call = async (accountId: string, tool: string, body: Body = {}, moduleKey?: string) => {
  const res = await api.agent(asAgent(accountId, moduleKey), tool, body);
  expect(res.status).toBe(200);
  return res.body;
};

/** SOP-SQ-001 as edited on the page: SQ-1.2 reworded, SQ-1.1 removed, SQ-9.9 added. */
type Block = { type: string; attrs?: object; content?: { type?: string; text?: string }[] };
type Doc = { content: Block[] };
const textOf = (block: Block): string => (block.content ?? []).map((c) => c.text ?? '').join('');
const headingFor = (doc: Doc, id: string) =>
  doc.content.findIndex((b) => b.type === 'heading' && textOf(b).startsWith(`[${id}]`));
function editedPage(): string {
  const doc = structuredClone<unknown>(NORTHSTAR_SOP_ADF) as Doc;
  const reword = doc.content[headingFor(doc, 'SQ-1.2') + 1];
  if (reword === undefined) throw new Error('fixture changed');
  reword.content = [
    { type: 'text', text: 'A supplier-level status is a summary only and needs a site review.' },
  ];
  doc.content.splice(headingFor(doc, 'SQ-1.1'), 2);
  doc.content.push(
    {
      type: 'heading',
      content: [{ type: 'text', text: '[SQ-9.9] First article inspection' }],
      attrs: { level: 3 },
    },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'A first article inspection must pass before supply.' }],
    },
  );
  return JSON.stringify(doc);
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  const world = await startDemoWorld(tdb, {
    extraction: { config: CONFIG, provider: () => drafterProvider(CONFIG) },
  });
  ({ api, tenantId, site } = world);
  user = (accountId) => world.caller(accountId);
  await publishReferenceProcedure(world);
  const started = ok(
    await api.command(user(U1), 'startExecution', {
      procedureKey: PROCEDURE_KEY,
      inputs: QR_101,
      linkedIssueRef: { issueId: QR_101_ISSUE_ID },
    }),
  );
  runId = String(started['runId']);
  ok(
    await api.command(user(U1), 'linkExecutionToIssue', {
      runId,
      jiraIssueId: QR_101_ISSUE_ID,
      linkRole: 'ORIGIN_REQUEST',
    }),
  );
  const imported = ok(
    await api.command(user(U1), 'importSource', {
      source: { kind: 'CONFLUENCE_PAGE', pageId: '163842' },
    }),
  );
  sourceId = String(imported['sourceId']);
}, 240_000);

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

describe('the five tools', () => {
  it('explain-route: the route, the rules that fired and the facts behind them', async () => {
    const answer = await call(U1, 'explain-route', { run: runId }, 'pos-explain-route');
    expect(answer).toMatchObject({
      status: 'OK',
      tool: 'explain-route',
      data: {
        route: 'ENHANCED',
        rules: [
          { rule: 'applicableQualityRisk', sopClauses: ['SQ-4.3', 'SQ-4.3.1', 'SQ-4.5', 'SQ-4.6'] },
        ],
      },
    });
    expect(answer['summary']).toContain('qualityContext.applicableUnresolvedFinding = true');
  });

  it('explain-route and open-obligations find the run through the Jira context', async () => {
    const context = { jira: { issueKey: 'QR-101', issueId: QR_101_ISSUE_ID } };
    const elsewhere = { jira: { issueKey: 'QR-900', issueId: '90000' } };
    const byIssue = await call(U1, 'explain-route', { context }, 'pos-explain-route-ep');
    expect(byIssue).toMatchObject({ status: 'OK', data: { runId, route: 'ENHANCED' } });
    const wrapped = await call(
      U1,
      'open-obligations',
      { payload: { context } },
      'pos-open-obligations',
    );
    expect(wrapped).toMatchObject({ status: 'OK', data: { runId } });
    // Asked by key from another issue's page: the named issue's run, through its current key.
    const named = await call(U1, 'explain-route', { issueKey: 'qr-101', context: elsewhere });
    expect(named).toMatchObject({ status: 'OK', data: { runId } });
  });

  it('open-obligations: what is open, what it needs and who must act', async () => {
    const answer = await call(U1, 'open-obligations', { run: runId });
    expect(answer).toMatchObject({ status: 'OK', data: { decisionCanBeRecorded: false } });
    const { blockingTheDecision, followUpsAfterTheDecision } = answer['data'] as Record<
      string,
      { key: string }[]
    >;
    expect(blockingTheDecision).toHaveLength(6);
    expect(followUpsAfterTheDecision?.map((o) => o.key)).toEqual(['effectivenessFollowUp']);
  });

  it('trace-clause: where a clause is used, with a short excerpt', async () => {
    const answer = await call(U1, 'trace-clause', { clause: 'SQ-4.5', source: sourceId });
    expect(answer['status']).toBe('OK');
    // Read from the published version itself: no run has to rely on the clause first.
    const { usedBy } = answer['data'] as { usedBy: { version: string; versionState: string }[] };
    expect(usedBy.length).toBeGreaterThan(0);
    expect(usedBy[0]).toMatchObject({ procedure: PROCEDURE_KEY, versionState: 'PUBLISHED' });
  });

  it('sop-changes: says so when there is one snapshot only', async () => {
    const answer = await call(U1, 'sop-changes', {});
    expect(answer).toMatchObject({ status: 'OK', data: { changes: [] } });
    expect(answer['summary']).toContain('one imported snapshot');
  });

  it('sop-changes: after a second import, what was added, removed and reworded', async () => {
    site.page = { format: 'atlas_doc_format', value: editedPage(), version: 8 };
    ok(await api.command(user(U1), 'refreshSource', { sourceId, mode: 'CHECK_AND_IMPORT' }));
    const answer = await call(U1, 'sop-changes', { source: '163842' });
    expect(answer).toMatchObject({
      status: 'OK',
      data: { compared: { from: 7, to: 8 } },
    });
    const changes = (answer['data'] as { changes: { change: string; anchor: string }[] }).changes;
    expect(changes.map((c) => [c.change, c.anchor])).toEqual(
      expect.arrayContaining([
        ['ADDED', 'id:SQ-9.9'],
        ['REMOVED', 'id:SQ-1.1'],
      ]),
    );
    expect(changes.some((c) => c.change === 'MODIFIED' && c.anchor === 'id:SQ-1.2')).toBe(true);
  });

  it('trace-clause: asks for a clause, and reports one that is not there', async () => {
    expect((await call(U1, 'trace-clause', {}))['status']).toBe('NEEDS_INPUT');
    expect((await call(U1, 'trace-clause', { clause: 'SQ-404' }))['status']).toBe('NOT_FOUND');
    // The removed clause is gone from the current import.
    expect((await call(U1, 'trace-clause', { clause: 'SQ-1.1' }))['status']).toBe('NOT_FOUND');
    expect(await call(U1, 'trace-clause', { clause: 'sq-9.9' })).toMatchObject({
      status: 'OK',
      data: { clause: { id: 'SQ-9.9' } },
    });
  });

  it('draft-from-sop: starts one run, replays a retry, and the worker completes it as the user', async () => {
    const first = await call(U1, 'draft-from-sop', { withoutAi: true });
    expect(first).toMatchObject({
      status: 'OK',
      data: { status: 'QUEUED', mode: 'SKELETON', reviewRequired: true },
    });
    expect(first['summary']).toContain('A person must review the draft');
    const draftRun = (first['data'] as { runId: string }).runId;
    // A model retry within the minute is the same call: the same run, no second one.
    const retry = await call(U1, 'draft-from-sop', { withoutAi: true });
    expect((retry['data'] as { runId: string }).runId).toBe(draftRun);
    expect(
      await sql(`SELECT 1 FROM public.extraction_runs WHERE tenant_id = $1`, [tenantId]),
    ).toHaveLength(1);

    await runJob(draftRun);
    const finished = ok(await api.query(user(U1), 'getDraftingRun', { runId: draftRun }));
    expect(finished).toMatchObject({
      status: 'SUCCEEDED',
      mode: 'SKELETON',
      requestedMode: 'SKELETON',
    });
    const [draft] = await sql<{ origin: string; last_saved_by: string }>(
      'SELECT origin, last_saved_by FROM public.procedure_drafts WHERE id = $1',
      [finished['draftId']],
    );
    expect(draft).toEqual({ origin: 'EXTRACTION', last_saved_by: `user:${U1}` });
    // The run was started by an agent, and the audit says so.
    const [audit] = await sql<{ principal: string }>(
      `SELECT principal_type AS principal FROM kernel.audit_events
        WHERE tenant_id = $1 AND action = 'startProcedureDrafting' AND kind <> 'REJECTION' LIMIT 1`,
      [tenantId],
    );
    expect(audit?.principal).toBe('AGENT_ON_BEHALF_OF_USER');
  });
});

describe('what an agent cannot do', () => {
  it('is refused every controlled command by the command bus, whoever it acts for', async () => {
    const [step] = await sql<{ id: string; revision: string }>(
      `SELECT id, revision FROM step_executions WHERE run_id = $1 LIMIT 1`,
      [runId],
    );
    const attempts: [string, Body][] = [
      [
        'decideApproval',
        {
          stepId: step?.id,
          outcome: 'APPROVE',
          comment: 'ok',
          expected: { stepRevision: 1, decisionRevision: 1, obligationRevision: 1 },
        },
      ],
      [
        'recordQualificationDecision',
        {
          runId,
          stepId: step?.id,
          expectedDecisionRevision: 1,
          expectedObligationRevision: 1,
          requestedDisposition: 'QUALIFIED',
          rationale: 'The agent decided.',
        },
      ],
      [
        'submitEvidence',
        {
          runId,
          obligationId: 'obl_01JF0000000000000000000001',
          stepId: step?.id,
          expectedRevisions: { decisionRevision: 1, obligationRevision: 1 },
          contractRef: 'evidence:scoped-containment@1.0.0',
          content: { type: 'STRUCTURED_VALUE', fields: {} },
        },
      ],
      [
        'publishProcedureVersion',
        { versionId: 'pv_01JF0000000000000000000001', candidateHash: `sha256:${'a'.repeat(64)}` },
      ],
    ];
    for (const accountId of [U1, U2, U3]) {
      for (const [name, payload] of attempts) {
        const res = await api.command(asAgent(accountId), name, payload);
        expect(res.body.ok).toBe(false);
        expect(res.body.error?.code).toBe('FORBIDDEN');
        expect(res.status).toBe(403);
      }
    }
    // Nothing was decided or published: the run still waits on every obligation.
    const [open] = await sql<{ n: string }>(
      `SELECT count(*) AS n FROM execution_obligations WHERE run_id = $1 AND status = 'ACTIVE'`,
      [runId],
    );
    expect(Number(open?.n)).toBe(7);
  });

  it('gets DENIED where the user may not act, and nothing about what it may not see', async () => {
    const stranger = await call(STRANGER, 'draft-from-sop', { withoutAi: true });
    expect(stranger).toMatchObject({ status: 'DENIED', data: {} });
    const hidden = await call(STRANGER, 'explain-route', { run: runId });
    // The run reads as missing, as for the user in the UI.
    expect(hidden['status']).toBe('NOT_FOUND');
    expect(JSON.stringify(hidden)).not.toContain('ENHANCED');
    const none = await call(STRANGER, 'open-obligations', { run: runId });
    expect(none['status']).toBe('NOT_FOUND');
  });

  it('refuses a UI caller, and a surface whose tool is another one', async () => {
    expect((await api.agent(user(U1), 'explain-route', { run: runId })).status).toBe(403);
    expect(
      (await api.agent(asAgent(U1, 'pos-trace-clause'), 'explain-route', { run: runId })).status,
    ).toBe(403);
    expect((await api.agent(asAgent(U1, 'pos-mcp'), 'nope', {})).status).toBe(404);
    expect((await api.agent(asAgent(U1, 'pos-mcp'), 'explain-route', { run: runId })).status).toBe(
      200,
    );
  });
});
