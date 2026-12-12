import { OVERVIEW_LATEST_LIMIT } from '@procedureos/contracts';
import { backgroundJobHealth, eventProcessingFailures } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import { AdminOverviewAggregator, S03_OVERVIEW_PROVIDERS } from '../modules/tenancy/index.js';
import type {
  AdminOverviewProviders,
  ProviderFailure,
  SectionProvider,
} from '../modules/tenancy/index.js';

/*
 * The ADM-007 overview's providers in this process (S03 design §4.3, §5.8; T03-024):
 *  - installation: S03 (tenancy);
 *  - backgroundJobs, eventProcessingFailures: IF-47. S22's `OpsDiagnosticsQuery` is not served
 *    yet, so the S02 kernel's reads stand in: `getBackgroundJobHealth`'s figures and the dead-letter
 *    items of event deliveries, outbox fan-outs and inbound events;
 *  - scopes, integrations, failedIntegrationJobs: S15 IF-53, not served yet (the integration
 *    module exposes no health query), so those sections are UNAVAILABLE;
 *  - permissionGaps: T03-025, not built yet, so UNAVAILABLE.
 */

const backgroundJobs: SectionProvider<'backgroundJobs'> = async (tx, { now }) => {
  const { jobs, outbox, deadLetters } = await backgroundJobHealth(tx, now);
  return { jobs, outbox, deadLetters };
};

const eventFailures: SectionProvider<'eventProcessingFailures'> = async (tx, { now }) => {
  const failures = await eventProcessingFailures(tx, now, OVERVIEW_LATEST_LIMIT);
  return { last24hCount: failures.last24hCount, latest: [...failures.latest] };
};

/** IF-47 as the kernel serves it until S22 delivers `OpsDiagnosticsQuery`. */
export const KERNEL_OPS_PROVIDERS: AdminOverviewProviders = Object.freeze({
  backgroundJobs,
  eventProcessingFailures: eventFailures,
});

export type AdminOverviewDeps = {
  readonly db: Pick<Database, 'withReadTx'>;
  /** Replaces or adds providers (tests; S15 and T03-025 once they land). */
  readonly providers?: AdminOverviewProviders;
  /** Each provider's budget; default 1.5 s. */
  readonly timeoutMs?: number;
  readonly onProviderFailed?: (failure: ProviderFailure) => void;
};

export function composeAdminOverview(deps: AdminOverviewDeps): AdminOverviewAggregator {
  return new AdminOverviewAggregator({
    db: deps.db,
    providers: { ...S03_OVERVIEW_PROVIDERS, ...KERNEL_OPS_PROVIDERS, ...deps.providers },
    ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }),
    ...(deps.onProviderFailed === undefined ? {} : { onProviderFailed: deps.onProviderFailed }),
  });
}

/** The pino level a provider failure is logged at; the message is a literal event name. */
export type AdminOverviewLogger = { warn(fields: object, event: string): void };

/** Logs each provider that failed or was late: which section, why, and whether stale data shows. */
export function adminOverviewTelemetry(
  logger: AdminOverviewLogger,
): (failure: ProviderFailure) => void {
  return (failure) => {
    logger.warn(
      {
        tenantId: failure.tenantId,
        section: failure.section,
        reason: failure.reason,
        stale: failure.stale,
      },
      'admin_overview.provider_failed',
    );
  };
}
