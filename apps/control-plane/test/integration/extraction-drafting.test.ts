import type { AiProvider, TenantId } from '@procedureos/contracts';
import type { TenantJobContext } from '@procedureos/kernel';
import {
  createTestDatabase,
  crossTenantHarness,
  trustedContext,
} from '@procedureos/kernel/testing';
import type {
  CrossTenantParent,
  CrossTenantTable,
  TestDatabase,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drafterProvider } from '../../src/composition/extraction.js';
import type { DrafterConfig } from '../../src/composition/extraction.js';
import {
  RecordedProvider,
  parseRecording,
} from '../../src/modules/extraction/eval/recorded-provider.js';
import { RUN_DRAFTING_TASK } from '../../src/modules/extraction/index.js';
import type { AdministrationApi, Caller } from './support/administration-api.js';
import { DEMO_NOW, STRANGER, U1, resultOf as ok, startDemoWorld } from './support/demo-world.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/*
 * The AI drafter end to end (judge-path plan §4 B): `startProcedureDrafting` queues a run and its
 * job, the job drafts outside any transaction and saves the draft as the requester through the
 * procedure commands, and `getDraftingRun` / `listDraftingRuns` read the run. Over the demo world
 * (SOP-SQ-001 v1.0 imported from the scripted Confluence page). No model is called: without a
 * key the run drafts the skeleton; the AI run replays a SYNTHETIC recording written for the
 * imported page's clauses.
 */

/** No OLLAMA_API_KEY: the drafter has no model. */
const CONFIG: DrafterConfig = { OLLAMA_HOST: 'https://ollama.com', POS_AI_DAILY_CALL_CAP: 200 };

const cite = (ref: string, quote: string) => ({
  citations: [{ ref, quote }],
  grounding: 'EXPLICIT_SOURCE',
});

/** SYNTHETIC replies for the imported SOP (refs are the page's clause order). */
const RECORDING = JSON.stringify({
  synthetic: true,
  note: 'SYNTHETIC, written by hand for the demo world page; not captured from any model.',
  model: 'recorded:integration',
  calls: [
    {
      pass: 'OUTLINE',
      usage: { input: 900, output: 400 },
      durationMs: 1200,
      reply: {
        roles: [
          {
            key: 'requester',
            label: 'Requester',
            mappingKey: 'procurement',
            ...cite('c003', 'Requester: opens the qualification request'),
          },
          {
            key: 'financeApprover',
            label: 'Finance approver',
            mappingKey: 'finance-approvers',
            ...cite('c018', 'Finance approves only after all reviews are complete'),
          },
        ],
        steps: [
          {
            key: 'collectIdentity',
            name: 'Collect the identity documents',
            instructions: null,
            kind: 'EVIDENCE_COLLECTION',
            roleKey: 'requester',
            after: null,
            branches: [],
            ...cite('c005', 'Collect these documents for the supplier site'),
          },
          {
            key: 'recordContainment',
            name: 'Record containment evidence',
            instructions: null,
            kind: 'EVIDENCE_COLLECTION',
            roleKey: 'requester',
            after: null,
            branches: [],
            ...cite('c014', 'Record containment evidence before any qualification decision'),
          },
          {
            key: 'approveFinance',
            name: 'Finance approval',
            instructions: null,
            kind: 'APPROVAL',
            roleKey: 'financeApprover',
            after: null,
            branches: [],
            ...cite('c018', 'Finance approves only after all reviews are complete'),
          },
        ],
        ends: [
          {
            key: 'qualified',
            name: 'Qualified',
            outcome: 'success',
            ...cite('c018', 'Finance approves only after all reviews are complete'),
          },
        ],
        issues: [],
      },
    },
    {
      pass: 'RULES',
      usage: { input: 1100, output: 300 },
      durationMs: 900,
      reply: {
        obligations: [],
        evidence: [
          {
            stepKey: 'collectIdentity',
            contract: 'evidence:supplier-identity@1.0.0',
            obligationKey: null,
            description: 'The identity documents of the supplier site.',
            ...cite('c005', 'Collect these documents for the supplier site'),
          },
          {
            stepKey: 'recordContainment',
            contract: 'evidence:scoped-containment@1.0.0',
            obligationKey: null,
            description: 'Containment evidence.',
            ...cite('c014', 'Record containment evidence'),
          },
        ],
        policies: [
          {
            policy: 'requesterSelfApproval',
            ...cite('c004', 'The requester cannot approve their own request'),
          },
        ],
        separations: [],
        issues: [],
      },
    },
  ],
});

let tdb: TestDatabase;
let api: AdministrationApi;
let tenantId: TenantId;
let caller: (accountId: string) => Caller;
let sourceId: string;
let snapshotId: string;
/** The model the next run uses; `null` falls back to the configuration (no key). */
let model: AiProvider | null = null;

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

type JobRow = {
  key: string;
  payload: {
    data: { runId: string };
    __pos: {
      correlationId: string;
      causationId: string | null;
      baseKey: string;
      installationId?: string;
      cloudId?: string;
      onBehalfOf?: string;
    };
  };
};

/** The run's scheduled job, as the worker would fetch it. */
async function jobOf(runId: string): Promise<JobRow | undefined> {
  const [job] = await tdb.postgres.sql<JobRow>(
    `SELECT j.key, j.payload FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = $1 AND j.payload -> 'data' ->> 'runId' = $2`,
    [RUN_DRAFTING_TASK, runId],
    'pos_kernel',
  );
  return job;
}

/** Runs the job's handler with the context the kernel's task wrapper gives it. */
async function runJob(runId: string): Promise<void> {
  const job = await jobOf(runId);
  if (job === undefined) throw new Error(`no job for ${runId}`);
  const meta = job.payload.__pos;
  const now = DEMO_NOW;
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
    receivedAt: now,
  });
  const signal = new AbortController().signal;
  const ctx: TenantJobContext = {
    task: RUN_DRAFTING_TASK,
    jobKey: meta.baseKey,
    attempt: 1,
    maxAttempts: 2,
    correlationId: trusted.correlationId,
    causationId: meta.causationId,
    now,
    signal,
    tenantId,
    trusted,
    withTenantTx: (fn, opts = {}) => tdb.db.withTenantTx(trusted, { ...opts, signal }, fn),
  };
  const task = api.extraction?.task;
  if (task === undefined) throw new Error('the drafter is not composed');
  await task.handler(ctx, { runId });
}

async function newProcedure(key: string): Promise<string> {
  // Runs are listed newest first: each starts a second after the last.
  api.clock.advance(1_000);
  const created = ok(
    await api.command(caller(U1), 'createProcedure', { key, name: `Drafted ${key}` }),
  );
  return String(created['procedureId']);
}

async function draftingRun(runId: string): Promise<Record<string, unknown>> {
  return ok(await api.query(caller(U1), 'getDraftingRun', { runId }));
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  const world = await startDemoWorld(tdb, {
    extraction: { config: CONFIG, provider: () => model ?? drafterProvider(CONFIG) },
  });
  ({ api, tenantId } = world);
  caller = (accountId) => world.caller(accountId);
  const imported = ok(
    await api.command(caller(U1), 'importSource', {
      source: { kind: 'CONFLUENCE_PAGE', pageId: '163842' },
    }),
  );
  sourceId = String(imported['sourceId']);
  snapshotId = String(imported['snapshotId']);
}, 240_000);

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

describe('drafting a procedure from an imported SOP', () => {
  const runs: string[] = [];

  it('queues a run and its job, then drafts the skeleton without a model key', async () => {
    const procedureId = await newProcedure('manufacturing.drafted-skeleton');
    const started = ok(
      await api.command(caller(U1), 'startProcedureDrafting', {
        sourceId,
        procedureId,
        mode: 'AI',
      }),
    );
    expect(started).toMatchObject({ status: 'QUEUED', kind: 'FULL', snapshotId });
    const runId = String(started['runId']);
    runs.push(runId);
    expect((await jobOf(runId))?.key).toContain(runId);
    expect(await draftingRun(runId)).toMatchObject({ status: 'QUEUED', draftId: null });

    await runJob(runId);

    const run = await draftingRun(runId);
    expect(run).toMatchObject({
      status: 'SUCCEEDED',
      stage: 'DONE',
      requestedMode: 'AI',
      mode: 'SKELETON',
      fallbackReason: 'AI_NOT_CONFIGURED',
      diagnostics: { errors: 0 },
      provider: null,
      error: null,
    });
    expect(run['reviewItems']).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'SKELETON_PLACEHOLDER' })]),
    );
    // Saved as the requester through createProcedureDraft / saveProcedureDraft.
    const [draft] = await sql<{
      origin: string;
      origin_ref: string;
      last_saved_by: string;
      last_save_kind: string;
      source_snapshot_ids: string[];
    }>(
      `SELECT origin, origin_ref, last_saved_by, last_save_kind, source_snapshot_ids
         FROM public.procedure_drafts WHERE id = $1`,
      [run['draftId']],
    );
    expect(draft).toMatchObject({
      origin: 'EXTRACTION',
      origin_ref: runId,
      last_saved_by: `user:${U1}`,
      last_save_kind: 'SYSTEM',
      source_snapshot_ids: [snapshotId],
    });
  });

  it('drafts with the model, grounded in the imported clauses', async () => {
    model = new RecordedProvider(parseRecording(RECORDING));
    const procedureId = await newProcedure('manufacturing.drafted-ai');
    const started = ok(
      await api.command(caller(U1), 'startProcedureDrafting', {
        sourceId,
        snapshotId,
        procedureId,
        mode: 'AI',
      }),
    );
    const runId = String(started['runId']);
    runs.push(runId);
    await runJob(runId);

    const run = await draftingRun(runId);
    expect(run).toMatchObject({
      status: 'SUCCEEDED',
      mode: 'AI',
      fallbackReason: null,
      diagnostics: { errors: 0 },
      counts: { groundingFailures: 0, providerCalls: 2 },
      tokens: { input: 2000, output: 700 },
      provider: { key: 'fake', model: 'recorded:integration' },
    });
    expect(run['passes']).toEqual([
      expect.objectContaining({ key: 'OUTLINE', status: 'SUCCEEDED' }),
      expect.objectContaining({ key: 'RULES', status: 'SUCCEEDED' }),
    ]);
    expect((run['coverage'] as { covered: string[] }).covered.length).toBeGreaterThan(0);
    const [draft] = await sql<{ document: Record<string, unknown> }>(
      'SELECT document FROM public.procedure_drafts WHERE id = $1',
      [run['draftId']],
    );
    const steps = (draft?.document['steps'] ?? []) as { id: string }[];
    expect(steps.map((step) => step.id)).toEqual(
      expect.arrayContaining(['collectIdentity', 'recordContainment', 'approveFinance']),
    );
    expect(draft?.document['x-pos-extraction']).toMatchObject({
      provenanceClass: 'AI_SUGGESTION',
      runId,
      mode: 'AI',
    });
    const [usage] = await sql<{ calls: number }>(
      'SELECT calls FROM public.extraction_ai_usage WHERE tenant_id = $1',
      [tenantId],
    );
    expect(usage?.calls).toBe(2);

    // The author corrects the AI's draft as text, without taking it anywhere else.
    const draftId = String(run['draftId']);
    const read = async () => ok(await api.query(caller(U1), 'getProcedureDraft', { draftId }));
    const view = await read();
    const text = String(view['yamlText']);
    expect(text.startsWith("schemaVersion: '1.1'\nkey: manufacturing.drafted-ai\n")).toBe(true);
    expect(ok(await api.query(caller(U1), 'listProcedureDrafts', { procedureId }))).toMatchObject({
      items: [{ draftId, origin: 'EXTRACTION', stepCount: steps.length }],
    });
    const edited = text.replace(/^name: .*$/m, 'name: Corrected by a person');
    const saved = ok(
      await api.command(
        caller(U1),
        'saveProcedureDraft',
        { draftId, saveKind: 'EXPLICIT', yamlText: edited },
        {
          expected: [
            { aggregate: 'procedure_draft', id: draftId, revision: Number(view['revision']) },
          ],
        },
      ),
    );
    expect(saved['revision']).toBe(Number(view['revision']) + 1);
    expect(await read()).toMatchObject({
      yamlText: edited,
      document: { ...draft?.document, name: 'Corrected by a person' },
    });
  });

  it('falls back to the skeleton once the daily allowance is used', async () => {
    model = new RecordedProvider(parseRecording(RECORDING));
    await sql(`UPDATE public.extraction_ai_usage SET calls = $2 WHERE tenant_id = $1`, [
      tenantId,
      CONFIG.POS_AI_DAILY_CALL_CAP,
    ]);
    const procedureId = await newProcedure('manufacturing.drafted-capped');
    const runId = String(
      ok(
        await api.command(caller(U1), 'startProcedureDrafting', {
          sourceId,
          procedureId,
          mode: 'AI',
        }),
      )['runId'],
    );
    runs.push(runId);
    await runJob(runId);
    expect(await draftingRun(runId)).toMatchObject({
      status: 'SUCCEEDED',
      mode: 'SKELETON',
      fallbackReason: 'DAILY_CAP_REACHED',
      counts: { providerCalls: 0 },
    });
  });

  it('lists the runs of the source, newest first', async () => {
    const listed = ok(await api.query(caller(U1), 'listDraftingRuns', { sourceId }));
    expect((listed['items'] as { runId: string }[]).map((item) => item.runId)).toEqual(
      [...runs].reverse(),
    );
  });

  it('refuses a second run while one is queued, and a requester without authoring', async () => {
    const procedureId = await newProcedure('manufacturing.drafted-busy');
    const payload = { sourceId, procedureId, mode: 'SKELETON' };
    ok(await api.command(caller(U1), 'startProcedureDrafting', payload));
    const again = await api.command(caller(U1), 'startProcedureDrafting', payload);
    expect(again.body).toMatchObject({ ok: false, error: { code: 'PRECONDITION_FAILED' } });
    const stranger = await api.command(caller(STRANGER), 'startProcedureDrafting', payload);
    expect(stranger.body).toMatchObject({ ok: false });
  });
});

const tenantRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.tenants',
  row: {
    id: tenant,
    cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
    environment: 'development',
    status: 'ACTIVE',
    provisioned_via: 'FIRST_INVOCATION',
    data_region: 'aws:us-west-2',
  },
});

const ULID_TAIL = (n: number) => String(n).padStart(22, '0');

const TABLES: readonly CrossTenantTable[] = [
  {
    table: 'public.extraction_runs',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n) => ({
      id: `exr_01JF${ULID_TAIL(n)}`,
      source_id: `src_01JF${ULID_TAIL(n)}`,
      snapshot_id: `snp_01JF${ULID_TAIL(n)}`,
      procedure_id: `prc_01JF${ULID_TAIL(n)}`,
      requested_mode: 'AI',
      mode: 'AI',
      kind: 'FULL',
      status: 'QUEUED',
      stage: 'QUEUED',
      requested_by: 'account-probe',
      correlation_id: `cor-probe-${String(n)}`,
    }),
  },
  {
    table: 'public.extraction_ai_usage',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n) => ({ usage_date: `2026-01-${String((n % 28) + 1).padStart(2, '0')}`, calls: 1 }),
  },
];

describe('the drafter tables (0031)', () => {
  it.each(TABLES.map((spec) => [spec.table, spec] as const))(
    '%s is isolated across tenants and without a tenant',
    async (_table, spec) => {
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    },
  );

  it('keeps a finished run as it is, and never deletes one', async () => {
    const [run] = await sql<{ id: string }>(
      `SELECT id FROM public.extraction_runs WHERE tenant_id = $1 AND status = 'SUCCEEDED' LIMIT 1`,
      [tenantId],
    );
    await expect(
      sql(`UPDATE public.extraction_runs SET stage = 'SAVING' WHERE id = $1`, [run?.id]),
    ).rejects.toThrow(/VERSION_IMMUTABLE/);
    await expect(
      sql(`DELETE FROM public.extraction_runs WHERE id = $1`, [run?.id]),
    ).rejects.toThrow(/VERSION_IMMUTABLE/);
  });
});
