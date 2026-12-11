import type { AuthorizationService, Clock } from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { Counter, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import {
  CapabilitiesService,
  ContinuationSource,
  FactsLoaderRegistry,
  IamAuthorizationService,
  IdentityDirectory,
  PolicyStore,
  conformanceViolations,
  describeViolation,
  sodEngine,
} from '../modules/iam/index.js';
import type {
  AuthzDecisionEvent,
  AuthzFactsLoader,
  CapabilitiesEvent,
  ContinuationSourceOptions,
  FactsLoaderReport,
  OperationRegistries,
} from '../modules/iam/index.js';
import { CompositionError } from './ports.js';

/** S03 authorization metrics (S03 design §8); permission keys and codes only. */
export function authzTelemetry(metrics: Registry): (event: AuthzDecisionEvent) => void {
  const decisions = new Counter({
    name: 'pos_authz_decisions_total',
    help: 'Authorization decisions, by permission, outcome, code, principal type and control.',
    labelNames: ['permission', 'decision', 'code', 'principal_type', 'controlled'],
    registers: [metrics],
  });
  const duration = new Histogram({
    name: 'pos_authz_duration_seconds',
    help: 'Time to answer authorize, by control and whether groups were refreshed.',
    labelNames: ['controlled', 'group_refresh'],
    buckets: [0.001, 0.0025, 0.005, 0.01, 0.015, 0.025, 0.05, 0.15, 0.5, 2],
    registers: [metrics],
  });
  return (event) => {
    const controlled = String(event.controlled);
    decisions.inc({
      permission: event.permission,
      decision: event.decision,
      code: event.code ?? 'NONE',
      principal_type: event.principalType,
      controlled,
    });
    duration.observe(
      { controlled, group_refresh: String(event.groupRefresh) },
      event.durationMs / 1000,
    );
  };
}

/** Upper bounds of the `resource_count_bucket` label: a request's size class, not its size. */
const RESOURCE_COUNT_BUCKETS = [1, 10, 50, 100] as const;

function resourceCountBucket(count: number): string {
  const bound = RESOURCE_COUNT_BUCKETS.find((limit) => count <= limit);
  return bound === undefined ? 'over_100' : `le_${String(bound)}`;
}

/** `pos_capabilities_duration_seconds` (S03 design §8, §10: 50 refs p95 ≤ 300 ms). */
export function capabilitiesTelemetry(metrics: Registry): (event: CapabilitiesEvent) => void {
  const duration = new Histogram({
    name: 'pos_capabilities_duration_seconds',
    help: 'Time to answer getMyCapabilities, by the size class of the request.',
    labelNames: ['resource_count_bucket'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.3, 0.5, 1, 2],
    registers: [metrics],
  });
  return (event) => {
    duration.observe(
      { resource_count_bucket: resourceCountBucket(event.resourceCount) },
      event.durationMs / 1000,
    );
  };
}

export type AuthorizationDeps = {
  readonly db: Pick<Database, 'withReadTx'>;
  readonly clock: Clock;
  /** The modules' facts loaders (P-02); a resource kind without one is never visible. */
  readonly factsLoaders?: readonly AuthzFactsLoader[];
  /**
   * The audit reader and sealed command registry `SYSTEM_JOB` continuations are checked against
   * (S03-DR-044); without them every job is denied.
   */
  readonly continuations?: ContinuationSourceOptions;
  readonly onDecision?: (event: AuthzDecisionEvent) => void;
  readonly onCapabilities?: (event: CapabilitiesEvent) => void;
};

export type ComposedAuthorization = {
  /** IF-09 `authorize`, for the S9 stage. */
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  /** IF-09 `getMyCapabilities`, behind the `getMyCapabilities` query. */
  readonly capabilities: Pick<CapabilitiesService, 'getMyCapabilities'>;
  /** The resource kinds with and without a facts loader, for the startup log. */
  readonly factsLoaders: FactsLoaderReport;
};

/**
 * S03's authorization service (IF-09): `authorize` for the S9 stage and `getMyCapabilities`,
 * sharing the per-tenant policy cache, the principal directory (group refresh arrives with the S15
 * gateway, T03-015), the SoD engine and the sealed facts-loader registry.
 */
export function composeAuthorization(deps: AuthorizationDeps): ComposedAuthorization {
  const policies = new PolicyStore({ clock: deps.clock });
  const directory = new IdentityDirectory({ clock: deps.clock });
  const registry = new FactsLoaderRegistry({ clock: deps.clock });
  for (const loader of deps.factsLoaders ?? []) registry.registerFactsLoader(loader);
  registry.seal();
  const shared = {
    db: deps.db,
    clock: deps.clock,
    policies,
    directory,
    sod: sodEngine,
    ...(deps.continuations === undefined
      ? {}
      : { continuations: new ContinuationSource(deps.continuations) }),
  };
  return {
    authz: new IamAuthorizationService({
      ...shared,
      ...(deps.onDecision === undefined ? {} : { onDecision: deps.onDecision }),
    }),
    capabilities: new CapabilitiesService({
      ...shared,
      facts: registry,
      ...(deps.onCapabilities === undefined ? {} : { onCapabilities: deps.onCapabilities }),
    }),
    factsLoaders: registry.report(),
  };
}

/**
 * The startup conformance check (S03-DR-051, S03-AC-029) over the sealed registries: a process
 * whose registrations break the principal policy must not start. Throws {@link CompositionError}
 * listing every violation.
 */
export function checkRegistrationConformance(registries: OperationRegistries): void {
  const violations = conformanceViolations(registries);
  if (violations.length === 0) return;
  throw new CompositionError(
    `${String(violations.length)} registration(s) break the principal policy (S03-DR-051): ` +
      violations.map(describeViolation).join('; '),
  );
}
