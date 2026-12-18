import type { TransportRequest, TransportResponse } from '../bridge/transport.js';

/**
 * Local harness transport (development builds outside Forge): canned envelopes so the shell can be
 * exercised with `pnpm --filter @procedureos/web dev`. Not a mock of business behaviour; the
 * offline e2e harness with typed fixtures is T17-039.
 */
const CORRELATION_ID = 'cor_01JHARNESS0000000000000000';
const NOW = '2026-12-11T12:00:00.000Z';

const RESULTS: Readonly<Record<string, unknown>> = {
  getSystemStatus: {
    service: 'procedureos-control-plane',
    version: '0.0.0-dev',
    buildSha: '0'.repeat(40),
    environment: 'development',
    invocation: {
      verified: true,
      surface: 'UI_GLOBAL_PAGE',
      principalType: 'USER',
      installationBound: true,
    },
    serverTime: NOW,
  },
  getMyCapabilities: {
    policyVersionId: 'harness',
    evaluatedAt: NOW,
    principal: 'USER:harness',
    tenant: {
      'tenant.admin': 'ALLOWED',
      'tenant.settings.manage': 'ALLOWED',
      'roles.manage': 'ALLOWED',
      'integrations.manage': 'ALLOWED',
      'retention.manage': 'ALLOWED',
      'demo.manage': 'ALLOWED',
      'procedure.read': 'ALLOWED',
      'procedure.create': 'ALLOWED',
      'source.import': 'ALLOWED',
      // A grant that admits only some runs, as S03 answers before any resource is named.
      'execution.read': 'CONDITIONAL',
      'audit.read': 'ALLOWED',
      'analytics.read': 'DENIED',
      'validation.manage': 'DENIED',
      'agent.use': 'ALLOWED',
    },
    resources: [],
    omittedCount: 0,
  },
  getTenantSettings: {
    view: 'FULL',
    tenantId: 'tnt_01JHARNESS0000000000000000',
    orgName: 'Harness Org',
    timezone: 'UTC',
    defaultLanguage: 'en',
    dateFormat: 'ISO_8601',
    timeFormat: 'H24',
    environment: 'development',
    demoDataEnabled: true,
    administrationClaimable: false,
    weekStart: 1,
    aiAssistanceEnabled: false,
    demoNamespacesAllowed: [],
    appContextGrants: [],
    environmentOverrides: {},
    publicationPolicy: { requireIndependentReview: true, minIndependentApprovals: 1 },
    uninstallGraceDays: 30,
    revision: 1,
  },
  getInstallationDetails: {
    tenantId: 'tnt_01JHARNESS0000000000000000',
    environment: 'development',
    cloudId: 'harness-cloud',
    installations: [
      {
        installationId: 'ins_01JHARNESS0000000000000000',
        product: 'JIRA',
        status: 'ACTIVE',
        lastSeenAt: NOW,
      },
    ],
    dataRegion: 'aws:us-west-2',
    policyVersionNo: 2,
  },
  getAdminHealthOverview: {
    asOf: NOW,
    installation: {
      status: 'OK',
      asOf: NOW,
      environment: 'development',
      products: [{ product: 'JIRA', status: 'ACTIVE' }],
      policyVersionNo: 2,
    },
    scopes: { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerUnavailable' },
    integrations: { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerUnavailable' },
    failedIntegrationJobs: { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerUnavailable' },
    eventProcessingFailures: { status: 'OK', asOf: NOW, last24hCount: 0, latest: [] },
    backgroundJobs: {
      status: 'OK',
      asOf: NOW,
      jobs: { pending: 0, running: 0, failedLast24h: 0, oldestPendingAgeSeconds: null },
      outbox: { pending: 0, oldestPendingAgeSeconds: null },
      deadLetters: { open: 0, replaying: 0 },
    },
    permissionGaps: { status: 'UNAVAILABLE', messageKey: 'pos.admin.providerUnavailable' },
  },
};

const SAMPLE_TENANT = 'tnt_01JSAMPLE0000000000000000';
const SAMPLE_PERSONAS = [
  { key: 'requester-author', displayName: 'Maya Okafor', roles: ['Procurement Requester'] },
  { key: 'quality-reviewer', displayName: 'Tomas Lindqvist', roles: ['Quality Reviewer'] },
  { key: 'control-owner', displayName: 'Priya Raman', roles: ['Control Owner', 'Publisher'] },
] as const;
const TOUR_KEYS = [
  'SEE_SOP_CLAUSES',
  'WATCH_COMPILER_REFUSE',
  'TRY_EARLY_DECISION',
  'RECORD_RESTRICTED_DECISION',
  'IMPORT_SOP_REVISION',
  'DRAFT_WITH_AI',
] as const;

/** Sample workspace fixtures (judge path A): the sample answers when the request carries its header. */
function sampleResult(name: string, inSample: boolean): unknown {
  switch (name) {
    case 'getSampleWorkspace':
      return {
        workspace: inSample ? 'SAMPLE' : 'LIVE',
        status: inSample ? 'READY' : 'NONE',
        ...(inSample ? { sampleTenantId: SAMPLE_TENANT, loadedAt: NOW } : {}),
        label: 'Sample · synthetic data',
        contextLabel: 'Sample context, not from your Jira',
        personas: SAMPLE_PERSONAS,
        ...(inSample
          ? {
              counts: {
                sources: 1,
                procedures: 1,
                procedureVersions: 2,
                drafts: 1,
                runs: 3,
                qualificationRecords: 1,
              },
              sopPageVersion: 1,
            }
          : {}),
      };
    case 'getSampleTourProgress':
      return {
        steps: TOUR_KEYS.map((key, index) => ({ key, done: index < 2 })),
        completed: 2,
      };
    case 'loadSampleWorkspace':
    case 'resetSampleWorkspace':
      return { status: 'READY', sampleTenantId: SAMPLE_TENANT, created: true };
    case 'publishSampleSopRevision':
      return { sopPageVersion: 2, changed: true };
    default:
      return undefined;
  }
}

const RUN_ID = 'exr_01JHARNESS0000000000000000';
const SOURCE_ID = 'src_01JHARNESS0000000000000000';
const SNAPSHOT_ID = 'snp_01JHARNESS0000000000000000';
const CLAUSE = (n: number) => `cls_01JHARNESS${String(n).padStart(12, '0')}`;

/** A drafting run for the smoke scenarios; the run's own ID picks the state to show. */
function draftingRun(shape: string): Record<string, unknown> {
  const base = {
    runId: RUN_ID,
    sourceId: SOURCE_ID,
    snapshotId: SNAPSHOT_ID,
    baseSnapshotId: null,
    procedureId: 'prc_01JHARNESS0000000000000000',
    baseVersionId: null,
    requestedMode: 'AI',
    mode: 'AI',
    kind: 'FULL',
    status: 'SUCCEEDED',
    stage: 'DONE',
    fallbackReason: null,
    passes: [],
    coverage: { total: 6, covered: [1, 2, 3, 4, 5].map(CLAUSE), uncovered: [CLAUSE(6)] },
    reviewItems: [
      {
        id: 'UNBOUND_ROLE:1',
        kind: 'UNBOUND_ROLE',
        severity: 'ADVISORY',
        code: 'ROLE-01',
        clauseIds: [CLAUSE(2)],
        item: 'step:collectIdentity',
        pointer: '/steps/0',
        detail: 'This role has no role mapping yet.',
      },
      {
        id: 'UNBOUND_CONDITION:1',
        kind: 'UNBOUND_CONDITION',
        severity: 'BLOCKING',
        code: 'COND-01',
        clauseIds: [CLAUSE(4)],
        item: 'rule:enhancedReview',
        pointer: '/decisionRules/rules/0',
        detail: 'The condition is written in words and needs an expression.',
      },
    ],
    diagnostics: { errors: 0, warnings: 1, remaining: [] },
    draftId: 'drf_01JHARNESS0000000000000000',
    counts: { items: 11, groundingFailures: 0, repairRounds: 1, providerCalls: 4 },
    tokens: { input: 5200, output: 1400 },
    latencyMs: 18400,
    provider: { key: 'ollama', model: 'demo-model' },
    promptHashes: {},
    error: null,
    createdAt: NOW,
    startedAt: NOW,
    completedAt: NOW,
  };
  if (shape === 'running') {
    return { ...base, status: 'RUNNING', stage: 'PASS_RULES', draftId: null, completedAt: null };
  }
  if (shape === 'skeleton') {
    return {
      ...base,
      mode: 'SKELETON',
      fallbackReason: 'AI_NOT_CONFIGURED',
      coverage: { total: 6, covered: [1, 2, 3, 4, 5, 6].map(CLAUSE), uncovered: [] },
      reviewItems: [
        {
          id: 'SKELETON_PLACEHOLDER:1',
          kind: 'SKELETON_PLACEHOLDER',
          severity: 'ADVISORY',
          code: 'SKEL-01',
          clauseIds: [CLAUSE(1)],
          item: 'step:clause1',
          pointer: '/steps/0',
          detail: 'A placeholder step for you to write.',
        },
      ],
      counts: { items: 6, groundingFailures: 0, repairRounds: 0, providerCalls: 0 },
      tokens: { input: 0, output: 0 },
      provider: null,
    };
  }
  return base;
}

/** Loading the sample takes a few seconds on the server; the harness imitates that. */
const SAMPLE_LOAD_MS = 3_000;
const EMPTY_PAGE = { items: [] };

/** The drafting reads: `?shape` is carried in the source ID's query, so scenarios pick a state. */
let draftingShape = 'succeeded';
export function setHarnessDraftingShape(shape: string): void {
  draftingShape = shape;
}
function draftingResult(name: string, _body: unknown): unknown {
  switch (name) {
    case 'getSource':
      return {
        sourceId: SOURCE_ID,
        sourceType: 'CONFLUENCE_PAGE',
        externalId: '123456',
        status: 'ACTIVE',
        title: 'Supplier Qualification SOP',
        url: null,
        currentSnapshotId: SNAPSHOT_ID,
        latestImportedVersion: 1,
        syncStatus: null,
        dataOrigin: 'SYNTHETIC',
        namespace: null,
        updatedAt: NOW,
        revision: 1,
        sync: null,
        snapshots: [
          {
            snapshotId: SNAPSHOT_ID,
            sourceVersion: 1,
            contentHash: `sha256:${'a'.repeat(64)}`,
            clauseCount: 6,
            retrievedAt: NOW,
            normalizerVersion: 'norm@1.0.0',
            segmenterVersion: 'seg@1.0.0',
          },
        ],
      };
    case 'getDraftingRun':
      return draftingRun(draftingShape);
    case 'listDraftingRuns':
      return {
        items: [
          {
            runId: RUN_ID,
            snapshotId: SNAPSHOT_ID,
            procedureId: 'prc_01JHARNESS0000000000000000',
            baseVersionId: null,
            requestedMode: 'AI',
            mode: draftingShape === 'skeleton' ? 'SKELETON' : 'AI',
            kind: 'FULL',
            status: draftingShape === 'running' ? 'RUNNING' : 'SUCCEEDED',
            stage: draftingShape === 'running' ? 'PASS_RULES' : 'DONE',
            fallbackReason: draftingShape === 'skeleton' ? 'AI_NOT_CONFIGURED' : null,
            draftId: draftingShape === 'running' ? null : 'drf_01JHARNESS0000000000000000',
            reviewItemCount: 2,
            uncoveredClauseCount: 1,
            createdAt: NOW,
            completedAt: draftingShape === 'running' ? null : NOW,
          },
        ],
      };
    case 'getSourceClauses':
      return {
        items: [1, 2, 3, 4, 5, 6].map((n) => ({
          clauseId: CLAUSE(n),
          snapshotId: SNAPSHOT_ID,
          sourceId: SOURCE_ID,
          seq: n,
          anchor: `id:SQ-3.${String(n)}`,
          lineageKey: `id:SQ-3.${String(n)}`,
          explicitClauseId: `SQ-3.${String(n)}`,
          ordinal: n,
          structureKind: 'PARAGRAPH',
          blockIds: [`b${String(n)}`],
          spans: [],
          textLength: 20,
          contentHash: `sha256:${'a'.repeat(64)}`,
          looseHash: `sha256:${'a'.repeat(64)}`,
          operativeHint: 'OPERATIVE',
          predecessorClauseId: null,
          matchKind: null,
          matchSimilarity: null,
          textChange: null,
          origin: 'SOURCE_VERBATIM',
          headingPath: ['Supplier qualification'],
          text: 'Suppliers shall hold a current certificate.',
        })),
      };
    default:
      return undefined;
  }
}

export function harnessTransport(request: TransportRequest): Promise<TransportResponse> {
  const name = request.path.slice(request.path.lastIndexOf('/') + 1);
  const inSample = request.headers['x-pos-workspace'] === 'sample';
  const result =
    RESULTS[name] ??
    sampleResult(name, inSample) ??
    draftingResult(name, request.body) ??
    (['listProcedures', 'listExecutions', 'listSources'].includes(name) ? EMPTY_PAGE : undefined);
  const body =
    result === undefined
      ? {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: 'The requested resource was not found.',
            messageKey: 'pos.error.notFound',
            retryable: false,
            correlationId: CORRELATION_ID,
          },
        }
      : { ok: true, result, correlationId: CORRELATION_ID };
  return new Promise((resolve) => {
    setTimeout(
      () => {
        resolve({ status: 200, body });
      },
      name === 'loadSampleWorkspace' || name === 'resetSampleWorkspace' ? SAMPLE_LOAD_MS : 300,
    );
  });
}
