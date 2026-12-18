import type {
  CorrelationId,
  Instant,
  Principal,
  PrincipalType,
  Surface,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';

export const TENANT: TenantId = 'tnt_01JF0000000000000000000000';
export const OTHER_TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const CORRELATION: CorrelationId = 'cor_01JF0000000000000000000000';

export const PRINCIPALS: Readonly<Record<PrincipalType, Principal>> = {
  USER: { type: 'USER', accountId: 'acc-user-1' },
  AGENT_ON_BEHALF_OF_USER: {
    type: 'AGENT_ON_BEHALF_OF_USER',
    accountId: 'acc-user-1',
    agent: 'ROVO',
    toolKey: 'pos-start-procedure',
  },
  APP: { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' },
  SYSTEM_JOB: { type: 'SYSTEM_JOB', jobKey: 'integration.dispatch' },
};

const SURFACE_BY_PRINCIPAL: Readonly<Record<PrincipalType, Surface>> = {
  USER: 'UI_GLOBAL_PAGE',
  AGENT_ON_BEHALF_OF_USER: 'ROVO_ACTION',
  APP: 'SCHEDULED',
  SYSTEM_JOB: 'WORKER',
};

/** A trusted context for `principal`; user-acting principals carry a user token. */
export function contextFor(
  principal: Principal,
  overrides: Partial<TrustedContext> = {},
): TrustedContext {
  const actsForUser = principal.type === 'USER' || principal.type === 'AGENT_ON_BEHALF_OF_USER';
  return {
    tenantId: TENANT,
    workspace: 'LIVE',
    installationId: 'installation-1',
    cloudId: 'cloud-1',
    environment: 'development',
    principal,
    surface: SURFACE_BY_PRINCIPAL[principal.type],
    tokens: { user: actsForUser, app: true },
    correlationId: CORRELATION,
    locale: 'en-US',
    timezone: 'UTC',
    receivedAt: '2026-12-10T12:00:00.000Z' as Instant,
    ...overrides,
  };
}
