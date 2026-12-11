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
      'procedure.create': 'ALLOWED',
      'source.import': 'ALLOWED',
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
};

export function harnessTransport(request: TransportRequest): Promise<TransportResponse> {
  const name = request.path.slice(request.path.lastIndexOf('/') + 1);
  const result = RESULTS[name];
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
    setTimeout(() => {
      resolve({ status: 200, body });
    }, 300);
  });
}
