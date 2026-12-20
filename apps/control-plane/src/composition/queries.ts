import type { AuditWriter, AuthorizationService, Clock } from '@procedureos/contracts';
import {
  CursorCodec,
  QueryBus,
  QueryRegistry,
  listFeatureFlagsQuery,
  recordQuery,
} from '@procedureos/kernel';
import type {
  CursorKey,
  Database,
  FlagReader,
  FlagRegistry,
  QueryBusHooks,
  Secret,
} from '@procedureos/kernel';
import { queryDispatcher } from '../kernel/http/query-dispatcher.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';
import type { MetricRecorder } from '../kernel/metrics.js';
import { getBackgroundJobHealthQuery } from '../kernel/queries/get-background-job-health.js';
import {
  GET_SYSTEM_STATUS_MAX_BODY_BYTES,
  getSystemStatusQuery,
} from '../kernel/queries/get-system-status.js';
import type { SystemInfo } from '../kernel/queries/get-system-status.js';
import { listDeadLetterItemsQuery } from '../kernel/queries/list-dead-letter-items.js';
import {
  getMyCapabilitiesQuery,
  getRoleMappingQuery,
  getRoleQuery,
  listRoleAssignmentsQuery,
  listRoleMappingsQuery,
  listRolesQuery,
  listTenantUsersQuery,
  previewRoleMappingQuery,
  searchPrincipalsQuery,
} from '../modules/iam/index.js';
import type {
  CapabilitiesService,
  PrincipalSearchSource,
  RoleMappingResolver,
} from '../modules/iam/index.js';
import { registerQualificationQueries } from '../modules/qualification/index.js';
import { registerWorkQueries } from '../modules/work/index.js';
import type { WorkQueryDeps } from '../modules/work/index.js';
import {
  listIssueSecurityAttestationsQuery,
  registerContextQueries,
} from '../modules/context/index.js';
import type { AttestedRegister } from '../modules/context/index.js';
import type { ContextQueryDeps } from '../modules/context/index.js';
import { registerCompilerQueries } from '../modules/compiler/index.js';
import { registerAuditQueries } from '../modules/audit/index.js';
import type { AuditQueryDeps } from '../modules/audit/index.js';
import { registerIntegrationQueries } from '../modules/integration/index.js';
import type { IssueLinkModuleDeps } from '../modules/integration/index.js';
import { registerEvidenceQueries } from '../modules/evidence/index.js';
import { extractionQueries } from '../modules/extraction/index.js';
import type { EvidenceModuleDeps } from '../modules/evidence/index.js';
import { registerProcedureQueries } from '../modules/procedure/index.js';
import type { ProcedureModuleDeps } from '../modules/procedure/index.js';
import {
  getAdminHealthOverviewQuery,
  getInstallationDetailsQuery,
  getTenantSettingsQuery,
} from '../modules/tenancy/index.js';
import { runtimeQueries } from '../modules/runtime/index.js';
import type { RuntimeQueryDeps } from '../modules/runtime/index.js';
import { sourceQueries } from '../modules/source/index.js';
import { getSampleTourProgressQuery, getSampleWorkspaceQuery } from '../modules/sample/index.js';
import type { AiDraftedProcedureHook } from '../modules/sample/index.js';
import type { SourceQueryDeps } from '../modules/source/index.js';
import { composeAdminOverview } from './admin-overview.js';
import type { AdminOverviewDeps } from './admin-overview.js';

export type QueryCompositionDeps = {
  readonly info: SystemInfo;
  readonly db: Pick<Database, 'withReadTx' | 'withTenantTx'>;
  readonly flags: FlagReader;
  /** The flags `listFeatureFlags` shows (S02-DR-110). */
  readonly flagDefinitions: Pick<FlagRegistry, 'list'>;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly capabilities: Pick<CapabilitiesService, 'getMyCapabilities'>;
  readonly roleMappings: Pick<RoleMappingResolver, 'previewRoleMapping'>;
  /** Atlassian's half of `searchPrincipals`; without it the directory alone answers. */
  readonly principalSearch?: PrincipalSearchSource;
  readonly audit: Pick<AuditWriter, 'append'>;
  readonly cursorKeys: Secret<readonly CursorKey[]>;
  readonly clock: Clock;
  readonly onInvariant: (invariant: string, security: boolean) => void;
  readonly onIdentityFieldsIgnored?: (fields: readonly string[]) => void;
  /** `pos_query_*` and `query.served` ({@link queryTelemetry}). */
  readonly hooks?: QueryBusHooks;
  /** The source read queries (T04-009; `composeSource`); left out when absent. */
  readonly source?: SourceQueryDeps;
  /** The ADM-007 overview's extra providers, budget and failure hook (T03-024). */
  readonly adminOverview?: Omit<AdminOverviewDeps, 'db'>;
  /** Ports of the procedure module (holds, ...). */
  readonly procedure?: ProcedureModuleDeps;
  /** The evidence read queries (S12); left out when absent. */
  readonly evidence?: EvidenceModuleDeps;
  /** The execution to Jira issue link queries (S15); left out when absent. */
  readonly integration?: IssueLinkModuleDeps;
  /** The audit and execution timeline queries (S12); left out when absent. */
  readonly auditQueries?: AuditQueryDeps;
  /** The context queries (`getDecisionExplanation`, S05); left out when absent. */
  readonly context?: ContextQueryDeps;
  /** The registers `listIssueSecurityAttestations` reports on (T05-016 thin); left out when absent. */
  readonly attestedRegisters?: readonly AttestedRegister[];
  /**
   * The work queries' own ports (`getTaskDetail`, `getApprovalHistory`, S11); left out when the
   * runtime port is absent. `iam`, `capabilities`, `clock` and the run facts come from here.
   */
  readonly work?: Pick<WorkQueryDeps, 'runtime' | 'ir' | 'evidence' | 'roles'>;
  /** The runtime read model (T10-025; `composeTasks`); left out when absent. */
  readonly runtime?: Pick<
    RuntimeQueryDeps,
    'state' | 'reads' | 'irs' | 'scopes' | 'deciderIndependent'
  >;
  /** The AI drafter's run reads (`getDraftingRun`, `listDraftingRuns`); left out when false. */
  readonly extraction?: boolean;
  /**
   * The sample workspace queries (judge path A1, A3; `composeSampleWorkspace`); left out when
   * absent. `aiDrafted` is the tour's sixth step, unwired (false) until the AI drafter lands.
   */
  readonly sampleWorkspace?: { readonly aiDrafted?: AiDraftedProcedureHook };
};

export type ComposedQueries = {
  /** Routes `POST /v1/query/{name}` to the query bus. */
  readonly dispatcher: RouteDispatcher;
  /** The sealed registry, for the startup conformance check (S03-DR-051). */
  readonly registry: QueryRegistry;
};

/**
 * The queries the `api` role serves (S02-DR-034): kernel diagnostics, `getMyCapabilities`,
 * `listFeatureFlags` (T02-021), `listDeadLetterItems` and `getBackgroundJobHealth` (T02-035),
 * and module queries as their slices land (role mappings and `previewRoleMapping`, T03-017;
 * roles, assignments, the directory and principal search, T03-013; tenant settings, T03-008;
 * installation details and the ADM-007 overview, T03-024). The registry is sealed before the
 * server starts.
 * `getMyCapabilities` answers any authenticated principal about itself, and `getTenantSettings`
 * any active principal of the tenant (choosing its projection by `tenant.settings.manage`), so
 * both register as kernel queries: module queries must name a permission.
 */
export function composeQueries(deps: QueryCompositionDeps): ComposedQueries {
  const registry = new QueryRegistry()
    .registerKernel(getSystemStatusQuery(deps.info))
    .registerKernel(getMyCapabilitiesQuery(deps.capabilities))
    .registerKernel(getTenantSettingsQuery(deps.authz))
    .register(listFeatureFlagsQuery(deps.flagDefinitions))
    .register(listDeadLetterItemsQuery())
    .register(getBackgroundJobHealthQuery())
    .register(previewRoleMappingQuery(deps.roleMappings))
    .register(listRoleMappingsQuery())
    .register(getRoleMappingQuery())
    .register(listRolesQuery())
    .register(getRoleQuery())
    .register(listRoleAssignmentsQuery())
    .register(listTenantUsersQuery())
    .register(searchPrincipalsQuery(deps.principalSearch))
    .register(getInstallationDetailsQuery())
    .register(
      getAdminHealthOverviewQuery(composeAdminOverview({ ...deps.adminOverview, db: deps.db })),
    );
  registerProcedureQueries(registry, deps.procedure);
  registerCompilerQueries(registry);
  if (deps.attestedRegisters !== undefined) {
    registry.register(listIssueSecurityAttestationsQuery({ registers: deps.attestedRegisters }));
  }
  if (deps.context !== undefined)
    registerContextQueries(registry, {
      ...deps.context,
      ...(deps.runtime === undefined ? {} : { runs: deps.runtime.reads }),
    });
  if (deps.work?.runtime !== undefined) {
    registerWorkQueries(registry, {
      ...deps.work,
      iam: deps.authz,
      capabilities: deps.capabilities,
      clock: deps.clock,
      ...(deps.runtime === undefined ? {} : { runs: deps.runtime.reads }),
    });
  }
  registerQualificationQueries(registry, {
    ...(deps.runtime === undefined ? {} : { runs: deps.runtime.reads }),
  });
  if (deps.evidence !== undefined) registerEvidenceQueries(registry, deps.evidence);
  if (deps.integration !== undefined) registerIntegrationQueries(registry, deps.integration);
  if (deps.auditQueries !== undefined) registerAuditQueries(registry, deps.auditQueries);
  if (deps.source !== undefined) {
    for (const query of sourceQueries(deps.source)) registry.register(query);
  }
  if (deps.extraction === true) {
    for (const query of extractionQueries()) registry.register(query);
  }
  if (deps.runtime !== undefined) {
    const runtime = {
      ...deps.runtime,
      authz: {
        getMyCapabilities: (...args: Parameters<CapabilitiesService['getMyCapabilities']>) =>
          deps.capabilities.getMyCapabilities(...args),
        authorize: (...args: Parameters<AuthorizationService['authorize']>) =>
          deps.authz.authorize(...args),
      },
    };
    for (const query of runtimeQueries(runtime)) registry.register(query);
  }
  if (deps.sampleWorkspace !== undefined) {
    registry
      .registerKernel(getSampleWorkspaceQuery())
      .registerKernel(getSampleTourProgressQuery(deps.sampleWorkspace.aiDrafted));
  }
  registry.seal();
  const bus = new QueryBus({
    registry,
    db: deps.db,
    flags: deps.flags,
    authz: deps.authz,
    cursors: new CursorCodec(deps.cursorKeys, deps.clock),
    audit: deps.audit,
    clock: deps.clock,
    onInvariant: deps.onInvariant,
    ...(deps.hooks === undefined ? {} : { hooks: deps.hooks }),
  });
  const dispatcher = queryDispatcher({
    registry,
    bus,
    maxBodyBytes: new Map([['getSystemStatus', GET_SYSTEM_STATUS_MAX_BODY_BYTES]]),
    ...(deps.onIdentityFieldsIgnored === undefined
      ? {}
      : { onIdentityFieldsIgnored: deps.onIdentityFieldsIgnored }),
  });
  return { dispatcher, registry };
}

/** The pino levels the query telemetry writes; messages are literal event names. */
export type QueryLogger = {
  debug(fields: object, event: string): void;
  info(fields: object, event: string): void;
};

/**
 * S02 query metrics and logs (S02 design §8.1, §8.2): outcomes by query, result and code, and
 * durations; `query.served` at debug when answered, at info when refused.
 */
export function queryTelemetry(metrics: MetricRecorder, logger: QueryLogger): QueryBusHooks {
  return {
    onCompleted: (summary) => {
      metrics.record((m) => {
        recordQuery(m, summary);
      });
      const fields = {
        query: summary.query,
        correlationId: summary.correlationId,
        durationMs: summary.durationMs,
        result: summary.result,
        ...(summary.code === undefined ? {} : { code: summary.code }),
      };
      if (summary.result === 'SUCCEEDED') logger.debug({ ...fields }, 'query.served');
      else logger.info({ ...fields }, 'query.served');
    },
  };
}
