import type { AuthorizationService, Clock } from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { Counter, Gauge, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import {
  CapabilitiesService,
  ContinuationSource,
  FactsLoaderRegistry,
  GatewayDirectorySource,
  GatewayGroupMemberSource,
  GatewayPrincipalSearch,
  IamAuthorizationService,
  IdentityDirectory,
  PolicyChangeListener,
  PolicyStore,
  RoleMappingResolver,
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
  GroupLookupEvent,
  IdentityJiraClients,
  OperationRegistries,
  PolicyListenerEvent,
  PrincipalSearchSource,
  RoleMappingResolutionEvent,
} from '../modules/iam/index.js';
import { CompositionError } from './ports.js';
import type { TelemetryLogger } from './tenancy.js';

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

/**
 * `pos_authz_group_refresh_total` and `pos_authz_group_cache_age_seconds` (S03 design §8): every
 * evaluation that needed groups, by refresh outcome and by the age of the cache it found.
 */
export function groupTelemetry(metrics: Registry): (event: GroupLookupEvent) => void {
  const refreshes = new Counter({
    name: 'pos_authz_group_refresh_total',
    help: 'Group-membership refreshes, by outcome (ok, stale_used, failed).',
    labelNames: ['outcome'],
    registers: [metrics],
  });
  const age = new Histogram({
    name: 'pos_authz_group_cache_age_seconds',
    help: 'Age of the cached group memberships an evaluation found, by freshness class.',
    labelNames: ['class'],
    buckets: [5, 15, 30, 60, 120, 300, 900, 1_800, 3_600, 21_600, 86_400],
    registers: [metrics],
  });
  return (event) => {
    if (event.cacheAgeSeconds !== null) {
      age.observe({ class: event.freshnessClass }, Math.max(0, event.cacheAgeSeconds));
    }
    if (event.outcome !== 'cached') refreshes.inc({ outcome: event.outcome });
  };
}

/**
 * `pos_policy_cache_listener_up` (T03-023, alerted by S22) and the listener's logs: at 0 only the
 * 5 s TTL bounds how stale a non-controlled evaluation's policy may be.
 */
export function policyListenerTelemetry(
  metrics: Registry,
  logger: TelemetryLogger,
): (event: PolicyListenerEvent) => void {
  const up = new Gauge({
    name: 'pos_policy_cache_listener_up',
    help: 'Whether the policy cache hears pos_policy_changed (1) or relies on its TTL alone (0).',
    registers: [metrics],
  });
  up.set(0);
  return (event) => {
    switch (event.type) {
      case 'listening':
        up.set(1);
        logger.info({ reconnected: event.reconnected }, 'iam.policy_listener.listening');
        return;
      case 'lost':
        up.set(0);
        logger.warn({ errorName: event.errorName }, 'iam.policy_listener.lost');
        return;
      case 'connect_failed':
        up.set(0);
        logger.warn(
          { attempt: event.attempt, retryInMs: event.retryInMs, errorName: event.errorName },
          'iam.policy_listener.connect_failed',
        );
        return;
      case 'closed':
        up.set(0);
    }
  };
}

/** `pos_role_mapping_resolutions_total` (S03 design §8): resolutions by status and expansion. */
export function roleMappingTelemetry(
  metrics: Registry,
): (event: RoleMappingResolutionEvent) => void {
  const resolutions = new Counter({
    name: 'pos_role_mapping_resolutions_total',
    help: 'Role-mapping resolutions, by status and whether groups were expanded.',
    labelNames: ['status', 'expanded'],
    registers: [metrics],
  });
  return (event) => {
    resolutions.inc({ status: event.status, expanded: String(event.expanded) });
  };
}

export type AuthorizationDeps = {
  /**
   * Reads for evaluations; the directory writes its caches and JIT rows in their own transaction,
   * and the policy cache listens on `pos_policy_changed` (T03-023).
   */
  readonly db: Pick<Database, 'withReadTx' | 'withTenantTx' | 'listen'>;
  readonly clock: Clock;
  /**
   * The S15 gateway's Jira client (T03-015): accounts are added on their first request and stale
   * groups refreshed through it. Without it the directory only reads, so controlled checks that
   * need groups older than 60 s fail closed, role-mapping group expansion is `PARTIAL`, and
   * `searchPrincipals` answers from the directory alone (T03-013).
   */
  readonly jira?: IdentityJiraClients;
  /** The modules' facts loaders (P-02); a resource kind without one is never visible. */
  readonly factsLoaders?: readonly AuthzFactsLoader[];
  /**
   * The audit reader and sealed command registry `SYSTEM_JOB` continuations are checked against
   * (S03-DR-044); without them every job is denied.
   */
  readonly continuations?: ContinuationSourceOptions;
  readonly onDecision?: (event: AuthzDecisionEvent) => void;
  readonly onCapabilities?: (event: CapabilitiesEvent) => void;
  readonly onGroupLookup?: (event: GroupLookupEvent) => void;
  readonly onRoleMappingResolution?: (event: RoleMappingResolutionEvent) => void;
  readonly onPolicyListener?: (event: PolicyListenerEvent) => void;
};

export type ComposedAuthorization = {
  /** IF-09 `authorize`, for the S9 stage. */
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  /** IF-09 `getMyCapabilities`, behind the `getMyCapabilities` query. */
  readonly capabilities: Pick<CapabilitiesService, 'getMyCapabilities'>;
  /** IF-09 `resolveRoleMapping`, and `previewRoleMapping` behind its query (T03-017). */
  readonly roleMappings: Pick<RoleMappingResolver, 'resolveRoleMapping' | 'previewRoleMapping'>;
  /** The resource kinds with and without a facts loader, for the startup log. */
  readonly factsLoaders: FactsLoaderReport;
  /**
   * Evicts cached policies on `pos_policy_changed` (T03-023): the process starts it before
   * serving and closes it before ending the database. Until it listens, the 5 s TTL alone bounds
   * non-controlled staleness.
   */
  readonly policyChanges: Pick<PolicyChangeListener, 'start' | 'close'>;
  /**
   * Evicts a tenant's cached policy at once, for a writer that acts on its own IAM writes before
   * `pos_policy_changed` could arrive (the sample workspace loader).
   */
  readonly policies: Pick<PolicyStore, 'invalidate'>;
  /** The principal directory `authorize` reads, for the role-assignment commands (T03-013/016). */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
  /** Atlassian's half of `searchPrincipals`, as the caller; absent without a gateway. */
  readonly principalSearch: PrincipalSearchSource | undefined;
};

/**
 * S03's authorization service (IF-09): `authorize` for the S9 stage, `getMyCapabilities` and
 * `resolveRoleMapping`, sharing the per-tenant policy cache (evicted on `pos_policy_changed`), the
 * principal directory (kept current through the S15 gateway when one is given, T03-015), the SoD
 * engine and the sealed facts-loader registry. Role-mapping group expansion goes through the same
 * gateway (T03-017).
 */
export function composeAuthorization(deps: AuthorizationDeps): ComposedAuthorization {
  const policies = new PolicyStore({ clock: deps.clock });
  const policyChanges = new PolicyChangeListener({
    db: deps.db,
    policies,
    ...(deps.onPolicyListener === undefined ? {} : { onEvent: deps.onPolicyListener }),
  });
  const directory = new IdentityDirectory({
    clock: deps.clock,
    ...(deps.jira === undefined
      ? {}
      : {
          sync: {
            source: new GatewayDirectorySource({ jira: deps.jira, clock: deps.clock }),
            db: deps.db,
          },
        }),
    ...(deps.onGroupLookup === undefined ? {} : { onGroupLookup: deps.onGroupLookup }),
  });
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
    roleMappings: new RoleMappingResolver({
      db: deps.db,
      policies,
      ...(deps.jira === undefined
        ? {}
        : { groups: new GatewayGroupMemberSource({ jira: deps.jira, clock: deps.clock }) }),
      ...(deps.onRoleMappingResolution === undefined
        ? {}
        : { onResolution: deps.onRoleMappingResolution }),
    }),
    factsLoaders: registry.report(),
    policyChanges,
    policies,
    directory,
    principalSearch:
      deps.jira === undefined
        ? undefined
        : new GatewayPrincipalSearch({ jira: deps.jira, clock: deps.clock }),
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
