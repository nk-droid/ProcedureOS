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

const SAMPLE_TENANT = 'tnt_01JSAMPLE00000000000000000';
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

/** Loading the sample takes a few seconds on the server; the harness imitates that. */
const SAMPLE_LOAD_MS = 3_000;
const EMPTY_PAGE = { items: [] };

export function harnessTransport(request: TransportRequest): Promise<TransportResponse> {
  const name = request.path.slice(request.path.lastIndexOf('/') + 1);
  const inSample = request.headers['x-pos-workspace'] === 'sample';
  const result =
    RESULTS[name] ??
    sampleResult(name, inSample) ??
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
