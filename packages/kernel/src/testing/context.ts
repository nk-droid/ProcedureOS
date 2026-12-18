import type { CorrelationId, Instant, TenantId, TrustedContext } from '@procedureos/contracts';

export const TEST_TENANT_ID = 'tnt_01JF0000000000000000000001' as TenantId;
export const TEST_CORRELATION_ID = 'cor_01JF0000000000000000000002' as CorrelationId;

/** A trusted context for a `USER` on the global page; override any field. */
export function trustedContext(overrides: Partial<TrustedContext> = {}): TrustedContext {
  return {
    tenantId: TEST_TENANT_ID,
    workspace: 'LIVE',
    installationId: 'installation-0001',
    cloudId: 'cloud-0001',
    environment: 'development',
    principal: { type: 'USER', accountId: 'account-0001' },
    surface: 'UI_GLOBAL_PAGE',
    tokens: { user: true, app: true },
    correlationId: TEST_CORRELATION_ID,
    locale: 'en-US',
    timezone: 'UTC',
    receivedAt: '2026-12-10T12:00:00.000Z' as Instant,
    ...overrides,
  };
}
