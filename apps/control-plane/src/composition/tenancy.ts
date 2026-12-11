import { IAM_EVENTS, TENANCY_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type { Clock, Environment, TenantResolver } from '@procedureos/contracts';
import { KernelOutboxWriter, UlidGenerator } from '@procedureos/kernel';
import type { Database, PosEnv } from '@procedureos/kernel';
import { Counter, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import type { TenantResolutionTiming } from '../kernel/fit/context-builder.js';
import { TenancyTenantResolver } from '../modules/tenancy/index.js';
import type { ResolutionEvent } from '../modules/tenancy/index.js';
import { CompositionError } from './ports.js';

/** Recorded on tenants a `local` deployment provisions when `POS_DATA_REGION` is unset. */
export const LOCAL_DATA_REGION = 'local:dev';

/** The two pino levels the telemetry writes; messages are literal event names. */
export type TelemetryLogger = {
  info(fields: object, event: string): void;
  warn(fields: object, event: string): void;
};

export type TenancyTelemetry = {
  /** Context builder hook: `pos_tenant_resolution_duration_seconds{cache}`. */
  readonly onResolution: (timing: TenantResolutionTiming) => void;
  /** Resolver hook: `pos_tenant_provisioned_total{via,environment}` and resolution logs. */
  readonly onResolverEvent: (event: ResolutionEvent) => void;
  /** Dispatcher hook: `pos_security_client_identity_field_ignored_total{field}` (S03-DR-003). */
  readonly onIdentityFieldsIgnored: (fields: readonly string[]) => void;
};

/** S03 metrics and logs (S03 design §8); names only, never identity values. */
export function tenancyTelemetry(
  metrics: Registry,
  logger: TelemetryLogger,
  environment: Environment,
): TenancyTelemetry {
  const resolution = new Histogram({
    name: 'pos_tenant_resolution_duration_seconds',
    help: 'Installation-to-tenant resolution time, by cache hit or miss.',
    labelNames: ['cache'],
    buckets: [0.001, 0.0025, 0.005, 0.01, 0.03, 0.1, 0.25, 0.5, 1, 2],
    registers: [metrics],
  });
  const provisioned = new Counter({
    name: 'pos_tenant_provisioned_total',
    help: 'Tenants provisioned, by provisioning path and environment.',
    labelNames: ['via', 'environment'],
    registers: [metrics],
  });
  const ignoredFields = new Counter({
    name: 'pos_security_client_identity_field_ignored_total',
    help: 'Client-supplied identity fields ignored, by field name.',
    labelNames: ['field'],
    registers: [metrics],
  });

  return {
    onResolution: ({ cache, durationMs }) => {
      resolution.observe({ cache }, durationMs / 1000);
    },
    onResolverEvent: ({ outcome, tenantId }) => {
      switch (outcome) {
        case 'BOUND':
          return;
        case 'PROVISIONED':
          provisioned.inc({ via: 'FIRST_INVOCATION', environment });
          logger.info({ tenantId, via: 'FIRST_INVOCATION' }, 'tenancy.provisioned');
          return;
        case 'REFUSED':
          logger.info({ tenantId }, 'tenancy.resolution_refused');
          return;
        case 'NOT_ACCEPTED':
          logger.warn(
            { environmentType: environment },
            'security.tenancy_installation_not_accepted',
          );
      }
    },
    onIdentityFieldsIgnored: (fields) => {
      for (const field of fields) ignoredFields.inc({ field });
    },
  };
}

export type TenantResolverDeps = {
  readonly db: Pick<Database, 'withProvisioningTx'>;
  readonly clock: Clock;
  readonly posEnv: PosEnv;
  readonly appId: string;
  readonly environment: Environment;
  readonly dataRegion: string | undefined;
  readonly onResolverEvent: (event: ResolutionEvent) => void;
};

/** S03's resolver with lazy provisioning (IF-08); replaces the interim "no tenants" binding. */
export function composeTenantResolver(deps: TenantResolverDeps): TenantResolver {
  const dataRegion = deps.dataRegion ?? (deps.posEnv === 'local' ? LOCAL_DATA_REGION : undefined);
  if (dataRegion === undefined) {
    throw new CompositionError(
      `POS_DATA_REGION is required to provision tenants with POS_ENV=${deps.posEnv}`,
    );
  }
  const ids = new UlidGenerator();
  return new TenancyTenantResolver({
    db: deps.db,
    ids,
    outbox: new KernelOutboxWriter({
      ids,
      events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
    }),
    clock: deps.clock,
    appId: deps.appId,
    environment: deps.environment,
    dataRegion,
    onResolved: deps.onResolverEvent,
  });
}
