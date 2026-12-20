import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import { confluenceFixtures } from '@procedureos/atlassian-gateway/testing';
import type {
  AtlassianTransport,
  GatewayCall,
  JiraClient,
  TransportResponse,
} from '@procedureos/atlassian-gateway';
import type { AiProvider, Environment, TenantId } from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  CursorCodec,
  FlagRegistry,
  KernelAuditReader,
  KernelAuditWriter,
  KernelJobScheduler,
  KernelOutboxWriter,
  Secret,
  TaskRegistry,
  UlidGenerator,
} from '@procedureos/kernel';
import type { AnyCommandDefinition } from '@procedureos/kernel';
import { FIT_TEST, FakeFlagReader, FitSigner, FixedClock } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import type { AdminOverviewDeps } from '../../../src/composition/admin-overview.js';
import type { AuditQueryDeps } from '../../../src/modules/audit/index.js';
import type {
  EvidenceModuleDeps,
  EvidenceVerifierRegistry,
} from '../../../src/modules/evidence/index.js';
import { gatewayIssueSecurityCheck } from '../../../src/modules/context/index.js';
import type {
  ContextQueryDeps,
  ContextResolver,
  ViewerAccess,
} from '../../../src/modules/context/index.js';
import { QUALITY_ATTESTED_REGISTERS, composeContext } from '../../../src/composition/context.js';
import type { ComposedContext } from '../../../src/composition/context.js';
import { composeAtlassianTokens } from '../../../src/composition/atlassian.js';
import {
  QUALITY_REGISTER_FIELDS,
  manufacturingCompileCatalog,
} from '../../../src/composition/industry.js';
import { composeSampleWorkspace } from '../../../src/composition/sample.js';
import type { ComposedSampleWorkspace } from '../../../src/composition/sample.js';
import {
  ExecutionIssueLinkRepository,
  gatewayIssueVisibility,
} from '../../../src/modules/integration/index.js';
import type { CompileCatalog } from '../../../src/modules/compiler/index.js';
import type { IssueLinkModuleDeps } from '../../../src/modules/integration/index.js';
import type { ProcedureModuleDeps } from '../../../src/modules/procedure/index.js';
import { registerProcessCommands } from '../../../src/composition/command-registry.js';
import { composeCompiler } from '../../../src/composition/compiler.js';
import {
  executionAuthzFacts,
  executionFactsLoader,
  snapshotScopes,
} from '../../../src/composition/decision-records.js';
import { composeExecution } from '../../../src/composition/execution.js';
import { composeRunParticipation } from '../../../src/composition/run-participation.js';
import { RuntimeQueryRepository } from '../../../src/modules/runtime/index.js';
import { hmacArtifactSigner } from '../../../src/composition/artifact-signer.js';
import { composeProcedurePorts } from '../../../src/composition/procedure.js';
import type {
  ComposedCompiler,
  CompilerCompositionDeps,
} from '../../../src/composition/compiler.js';
import { composeSource } from '../../../src/composition/source.js';
import { composeExtraction } from '../../../src/composition/extraction.js';
import type { ComposedExtraction, DrafterConfig } from '../../../src/composition/extraction.js';
import { manufacturingDraftingVocabulary } from '../../../src/composition/industry.js';
import {
  COMMAND_EVENTS,
  commandTelemetry,
  composeCommands,
} from '../../../src/composition/commands.js';
import { composeRuntime } from '../../../src/composition/runtime.js';
import type { ComposedRuntime, RuntimePorts } from '../../../src/composition/runtime.js';
import {
  checkRegistrationConformance,
  composeAuthorization,
} from '../../../src/composition/iam.js';
import type { ComposedAuthorization } from '../../../src/composition/iam.js';
import { composeQueries } from '../../../src/composition/queries.js';
import { composeTenantResolver, tenancyTelemetry } from '../../../src/composition/tenancy.js';
import { ContextBuilder } from '../../../src/kernel/fit/context-builder.js';
import { JwksCache } from '../../../src/kernel/fit/jwks-cache.js';
import {
  AGENT_SURFACES,
  S01_SURFACES,
  SurfaceRegistry,
} from '../../../src/kernel/fit/surface-registry.js';
import { createFitVerifier } from '../../../src/kernel/fit/verify-fit.js';
import { createAgentGateway } from '../../../src/modules/agent-gateway/index.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../../../src/kernel/http/server.js';
import type { KernelServer } from '../../../src/kernel/http/server.js';
import { accountPseudonymizer, createLogger } from '../../../src/kernel/logging.js';
import { registryRecorder } from '../../../src/kernel/metrics.js';

/**
 * The command surface as `main-api.ts` composes it (T03-013, T03-016), over a migrated database:
 * every command the process serves (`registerProcessCommands`), real tenant provisioning on first
 * request, the IAM authorization service, the command and query buses behind the HTTP server, and
 * the S15 gateway's Jira client over a scripted transport standing in for each Atlassian site.
 * Every test takes a fresh site, so each gets its own tenant in the one database.
 */

/** One Atlassian site as the scripted transport answers for it. */
export type ScriptedSite = {
  readonly cloudId: string;
  readonly installationId: string;
  /** Accounts Jira knows, with display names. */
  readonly accounts: Map<string, string>;
  /** Accounts Jira says administer the site or Jira (`/mypermissions`). */
  readonly admins: Set<string>;
  /** Groups the group picker finds, by stable ID. */
  readonly groups: Map<string, string>;
  /** Every call to this site fails with 503. */
  down: boolean;
  /** How long the administrator check takes to answer. */
  adminCheckMs: number;
  /** The body Confluence serves for the fixture page; default: the coverage suite's ADF. */
  page?: {
    readonly format: 'atlas_doc_format' | 'storage';
    readonly value: string;
    /** The page's version number; default: the fixture's. A higher one is a newer edit. */
    readonly version?: number;
  };
  /**
   * Issue-security schemes on the quality register project (`NSQ`, ID 10234): Jira lists them to
   * administrators only and refuses anyone else (403). Default 0.
   */
  issueSecuritySchemes: number;
};

export type GatewayCallSeen = {
  readonly cloudId: string;
  readonly path: string;
  readonly as: 'USER' | 'APP';
};

/** Who calls, and whether Forge forwarded their user token (`appUserToken`). */
export type Caller = {
  readonly site: ScriptedSite;
  readonly accountId: string;
  readonly userToken?: boolean;
  /** Extra request headers, as the Custom UI sends them (`x-pos-workspace`, `x-pos-persona`). */
  readonly headers?: Readonly<Record<string, string>>;
  /** The Forge module the call arrives through (default: the global page). */
  readonly moduleKey?: string;
};

export type ApiResponse = {
  readonly status: number;
  readonly body: {
    readonly ok: boolean;
    readonly result?: Record<string, unknown>;
    readonly revisions?: Record<string, number>;
    readonly error?: {
      readonly code: string;
      readonly messageKey?: string;
      readonly fieldErrors?: readonly { path: string; code: string }[];
    };
  };
  readonly correlationId: string;
};

export type AdministrationApi = {
  readonly clock: FixedClock;
  readonly ids: UlidGenerator;
  readonly metrics: Registry;
  readonly authorization: ComposedAuthorization;
  /** The real compiler (T06-036), composed as `main-api.ts` composes it. */
  readonly compiler: ComposedCompiler;
  /** The runtime, when the test gave its ports. */
  readonly runtime: ComposedRuntime | null;
  /** The AI drafter, when the test asked for it: its job runs through `extraction.task`. */
  readonly extraction: ComposedExtraction | null;
  readonly calls: GatewayCallSeen[];
  /** The sample workspace, when the test asked for it (`sample: true`). */
  readonly sample: ComposedSampleWorkspace | null;
  /** Loads that failed, by step and code (`SampleWorkspaceTelemetry.onLoadFailed`). */
  readonly sampleFailures: readonly {
    readonly step: string;
    readonly code: string;
    readonly reason?: string;
  }[];
  /** The context services over the sample-aware Jira clients, when `sample: true`. */
  readonly context: ComposedContext | null;
  /** Sealed: every command the process serves, and the extra commands the test registered. */
  readonly commands: CommandRegistry;
  /** The audit writer's payload registry, with every registered command's payload schemas. */
  readonly payloads: AuditPayloadRegistry;
  /** The S6 flag snapshots of both buses: every flag off unless a test sets it. */
  readonly flags: FakeFlagReader;
  /** A site no other test uses: its first request provisions a tenant. */
  site(): ScriptedSite;
  /** The tenant the site's first request provisioned. */
  tenantOf(site: ScriptedSite): Promise<TenantId>;
  command(
    caller: Caller,
    name: string,
    payload: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ): Promise<ApiResponse>;
  query(
    caller: Caller,
    name: string,
    params: Record<string, unknown>,
    page?: { cursor?: string; limit?: number },
  ): Promise<ApiResponse>;
  /** `POST /v1/agent/{toolKey}`: the caller's `moduleKey` decides the agent surface. */
  agent(
    caller: Caller,
    toolKey: string,
    body?: Record<string, unknown>,
  ): Promise<{ status: number; body: Record<string, unknown> }>;
  /** Lets the policy cache's 5 s TTL lapse, so the next check reads the latest version. */
  expirePolicyCache(): void;
  stop(): Promise<void>;
};

function reply(status: number, body?: unknown): Promise<TransportResponse> {
  const bytes = body === undefined ? null : new TextEncoder().encode(JSON.stringify(body));
  return Promise.resolve({
    status,
    headers: { get: () => null },
    body:
      bytes === null
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
  });
}

const COVERAGE_PAGE_ADF = JSON.stringify({
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'QS-7.1 Calibrate torque wrenches monthly.' }],
    },
  ],
});

function scriptedTransport(
  sites: Map<string, ScriptedSite>,
  calls: GatewayCallSeen[],
): AtlassianTransport {
  return {
    kind: 'FORGE_REMOTE',
    send(request, { ctx, as }) {
      calls.push({ cloudId: ctx.cloudId, path: request.path, as });
      const site = sites.get(ctx.cloudId);
      if (site === undefined) return reply(404);
      if (site.down) return reply(503);
      const query = request.query ?? {};
      switch (request.path) {
        case '/rest/api/3/user': {
          const accountId = query['accountId'] ?? '';
          const displayName = site.accounts.get(accountId);
          return displayName === undefined
            ? reply(404)
            : reply(200, { accountId, accountType: 'atlassian', active: true, displayName });
        }
        case '/rest/api/3/user/groups':
          return reply(200, []);
        case '/rest/api/3/mypermissions': {
          const caller = ctx.principal.type === 'USER' ? ctx.principal.accountId : '';
          const admin = site.admins.has(caller);
          return delay(site.adminCheckMs).then(() =>
            reply(200, {
              permissions: {
                ADMINISTER: { havePermission: admin },
                SYSTEM_ADMIN: { havePermission: false },
              },
            }),
          );
        }
        case '/rest/api/3/project/NSQ':
          return reply(200, { id: '10234', key: 'NSQ', name: 'Northstar Quality' });
        case '/rest/api/3/project/10234/issuesecuritylevelscheme': {
          const caller = ctx.principal.type === 'USER' ? ctx.principal.accountId : '';
          if (!site.admins.has(caller)) return reply(403);
          if (site.issueSecuritySchemes === 0) {
            return reply(404, {
              errorMessages: ['Security level for project 10234 does not exist.'],
            });
          }
          return reply(200, { id: '10000', name: 'Restricted', levels: [] });
        }
        case '/rest/api/3/groups/picker': {
          const text = (query['query'] ?? '').toLowerCase();
          const groups = [...site.groups]
            .filter(([, name]) => name.toLowerCase().includes(text))
            .map(([groupId, name]) => ({ groupId, name }));
          return reply(200, { groups });
        }
        case `/wiki/api/v2/pages/${confluenceFixtures.PAGE_ID}`:
          // The page `importSource` reads in the coverage suite (T04-008).
          return reply(200, {
            ...confluenceFixtures.v2Page(),
            ...(site.page?.version === undefined
              ? {}
              : {
                  version: {
                    ...(confluenceFixtures.v2Page() as { version: object }).version,
                    number: site.page.version,
                  },
                }),
            ...(site.page === undefined
              ? confluenceFixtures.withBody('atlas_doc_format', COVERAGE_PAGE_ADF)
              : confluenceFixtures.withBody(site.page.format, site.page.value)),
          });
        default:
          return reply(404);
      }
    },
  };
}

export async function startAdministrationApi(
  tdb: TestDatabase,
  options: {
    readonly now: string;
    /**
     * The Forge environment the API is bound to. Default: development. In production a release
     * must be signed, so the procedure module gets a signer, as `main-api.ts` wires it.
     */
    readonly environment?: Environment;
    readonly extraCommands?: readonly AnyCommandDefinition[];
    /** Sealed; the tasks dead-letter items are replayed with. Default: none. */
    readonly tasks?: TaskRegistry;
    /** Sealed; the flags `setFeatureFlag` may override. Default: none, as in production. */
    readonly flagDefinitions?: FlagRegistry;
    /** The ADM-007 overview's extra providers and hooks. Default: as `main-api.ts` has them. */
    readonly adminOverview?: Omit<AdminOverviewDeps, 'db'>;
    /** Ports of the procedure module (compiler, ledger, signer, ...). */
    readonly procedure?: ProcedureModuleDeps;
    /** Ports of the execution runtime (S10); composed as `composeTasks` composes it. */
    readonly runtime?: RuntimePorts;
    /** Fact schemas the compiler resolves `schema:` refs against. Default: none. */
    readonly factSchemas?: CompilerCompositionDeps['factSchemas'];
    /** The context queries (S05): the explanation service and the decision reader. */
    readonly context?: ContextQueryDeps;
    /** The evidence module (S12), wired with its own run reader. */
    readonly evidence?: EvidenceModuleDeps;
    /**
     * The execution to Jira issue links (S15). Without `runs`, the runtime's own run facts (with
     * its participants) are used, as `main-api.ts` wires them.
     */
    readonly integration?: Omit<IssueLinkModuleDeps, 'authz' | 'runs'> &
      Partial<Pick<IssueLinkModuleDeps, 'runs'>>;
    /** The audit queries (S12); `reader` is built here from the harness's cursor keys. */
    readonly auditRuns?: AuditQueryDeps['runs'];
    /**
     * The execution path as `main-api.ts` composes it (`composeExecution`): the procedure ports
     * over the harness compiler, S10 over S09's version reader, S11–S13 bound to the runtime.
     * Replaces `runtime`, `evidence` and `auditRuns`.
     */
    readonly execution?: {
      /** Installed packages and action descriptors for the compiler. */
      readonly catalog?: CompileCatalog;
      /** S05 IF-15; without it a run with a context contract blocks. */
      readonly context?: Pick<ContextResolver, 'resolve'>;
      /** The viewer's Jira access for decision explanations; default: unavailable. */
      readonly viewer?: ViewerAccess;
      /** Evidence verifiers `requestEvidenceVerification` may run; none are wired in production. */
      readonly verifiers?: EvidenceVerifierRegistry;
      /** S05 IF-14: the contracts a run's pinned version declares, registered on first need. */
      readonly contextContracts?: ComposedContext['registry'];
    };
    /**
     * The AI drafter (`composeExtraction`): `startProcedureDrafting`, its job (registered in the
     * harness's tasks) and its run reads. Needs `execution.catalog`. Default: absent, so the
     * registry-wide suites see the commands they have fixtures for.
     */
    readonly extraction?: {
      readonly config: DrafterConfig | null;
      /** The model each run uses; default: from `config`. */
      readonly provider?: () => AiProvider | null;
    };
    /**
     * The sample workspace (judge path A1–A3) as `main-api.ts` composes it: the sample-aware Jira
     * and Confluence ports, the context builder's routing, the loader behind the command route,
     * the context services over the Jira register port (the gateway's, the fixture's in sample
     * contexts) and the execution path with the issue links. Replaces `execution`, `factSchemas`
     * and `integration`.
     */
    readonly sample?: true;
  },
): Promise<AdministrationApi> {
  const clock = new FixedClock(options.now);
  const ids = new UlidGenerator();
  const metrics = new Registry();
  const signer = await FitSigner.start({ clock });
  const sites = new Map<string, ScriptedSite>();
  const calls: GatewayCallSeen[] = [];
  const core = createGatewayCore({ transport: scriptedTransport(sites, calls), clock });
  const liveJira = (call: GatewayCall): JiraClient => createJiraClient({ core, clock }, call);
  const cursorKeys = new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(3) }]);
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const environment = options.environment ?? 'development';
  const tenancy = tenancyTelemetry(metrics, quiet, environment);

  const payloads = new AuditPayloadRegistry();
  const audit = new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true });
  // As `main-api.ts`: the request context in ALS, the sample workspace over the live clients.
  const sampleFailures: {
    readonly step: string;
    readonly code: string;
    readonly reason?: string;
  }[] = [];
  const tokens = composeAtlassianTokens({ clock, read: () => null });
  const sample =
    options.sample === true
      ? composeSampleWorkspace({
          db: tdb.db,
          clock,
          ids,
          audit,
          outbox: new KernelOutboxWriter({ ids, events: COMMAND_EVENTS }),
          jira: liveJira,
          registerFields: QUALITY_REGISTER_FIELDS,
          within: tokens.runWithin,
          policies: () => authorization.policies,
          telemetry: {
            onLoadFailed: (failure) => {
              sampleFailures.push(failure);
            },
          },
        })
      : null;
  const jira = sample?.jira ?? liveJira;
  const context =
    sample === null
      ? null
      : composeContext({
          db: tdb.db,
          clock,
          ids,
          audit,
          jira: { clients: jira, context: tokens.currentContext },
        });
  const executionOptions =
    options.execution ??
    (context === null
      ? undefined
      : {
          catalog: manufacturingCompileCatalog(),
          context: context.resolver,
          contextContracts: context.registry,
        });
  const factSchemas = options.factSchemas ?? context?.registry;
  const commands = new CommandRegistry();
  for (const extra of options.extraCommands ?? []) commands.register(extra);
  const locks = new AggregateLockRegistry();
  const source = composeSource({
    core,
    metrics: { record: () => undefined },
    ...(sample === null ? {} : { confluence: sample.confluence }),
  });
  const extractionCatalog = options.execution?.catalog;
  if (options.extraction !== undefined && extractionCatalog === undefined) {
    throw new Error('the drafter needs execution.catalog');
  }
  const extraction =
    options.extraction === undefined || extractionCatalog === undefined
      ? null
      : composeExtraction({
          catalog: extractionCatalog,
          vocabulary: manufacturingDraftingVocabulary,
          ids,
          config: options.extraction.config,
          viewer: source.queries.viewer,
          ...(options.extraction.provider === undefined
            ? {}
            : { provider: options.extraction.provider }),
        });
  const tasks =
    options.tasks ??
    (extraction === null
      ? new TaskRegistry().seal()
      : new TaskRegistry().register(extraction.task).seal());
  const flagDefinitions = options.flagDefinitions ?? new FlagRegistry().seal();
  // As `main-api.ts`: the run's assignees and reviewers through S03's role mappings, once composed.
  const participation = composeRunParticipation({
    environment,
    clock,
    ids,
    roleMappings: {
      resolveRoleMapping: (...args) => authorization.roleMappings.resolveRoleMapping(...args),
    },
  });
  const authorization = composeAuthorization({
    db: tdb.db,
    clock,
    jira,
    ...(executionOptions === undefined
      ? {}
      : {
          factsLoaders: [executionFactsLoader(new RuntimeQueryRepository({ participation }))],
        }),
    continuations: {
      audit: new KernelAuditReader({ cursors: new CursorCodec(cursorKeys, clock) }),
      commands,
    },
  });
  const compiler = composeCompiler({
    db: tdb.db,
    clock,
    ids,
    ...(factSchemas === undefined ? {} : { factSchemas }),
    ...(executionOptions?.catalog === undefined ? {} : { catalog: executionOptions.catalog }),
  });
  const execution =
    executionOptions === undefined
      ? null
      : composeExecution({
          db: tdb.db,
          environment,
          clock,
          ids,
          authorization,
          compiler: compiler.service,
          ...(executionOptions.catalog === undefined ? {} : { catalog: executionOptions.catalog }),
          ...(executionOptions.context === undefined ? {} : { context: executionOptions.context }),
          viewer: executionOptions.viewer ?? context?.viewer ?? null,
          ...(executionOptions.contextContracts === undefined
            ? {}
            : { contextContracts: executionOptions.contextContracts }),
        });
  const procedure =
    options.procedure ??
    (execution === null
      ? undefined
      : composeProcedurePorts({
          compiler: compiler.service,
          authorization,
          versions: execution.versions,
          diff: compiler.service,
          ...(environment === 'development'
            ? {}
            : {
                signer: hmacArtifactSigner(
                  new Secret({ kid: 'test-release', key: new Uint8Array(32).fill(5) }),
                ),
              }),
        }));
  // The runtime over its own scheduler and tasks, as `composeTasks` composes it.
  const runtimeTasks = new TaskRegistry();
  const runtimePorts = execution?.runtimePorts ?? options.runtime;
  const runtime: ComposedRuntime | null =
    runtimePorts === undefined
      ? null
      : composeRuntime({
          db: tdb.db,
          clock,
          ids,
          environment,
          audit,
          outbox: new KernelOutboxWriter({ ids, events: COMMAND_EVENTS }),
          scheduler: new KernelJobScheduler({ tasks: runtimeTasks, ids }),
          ports: runtimePorts,
        });
  for (const task of runtime?.tasks ?? []) runtimeTasks.register(task);
  runtimeTasks.seal();
  const bound =
    execution === null || runtime === null
      ? null
      : execution.bind(runtime, {
          reader: new KernelAuditReader({ cursors: new CursorCodec(cursorKeys, clock) }),
        });
  const evidence =
    bound?.evidence === undefined
      ? options.evidence
      : {
          ...bound.evidence,
          ...(executionOptions?.verifiers === undefined
            ? {}
            : { verifiers: executionOptions.verifiers }),
        };
  const contextQueries = options.context ?? bound?.context;
  const issueRuns =
    options.integration?.runs ??
    (runtime === null ? undefined : executionAuthzFacts(runtime.reads));
  const integrationOptions =
    options.integration ??
    (sample === null
      ? undefined
      : { links: new ExecutionIssueLinkRepository(clock), issues: gatewayIssueVisibility(jira) });
  const integration =
    integrationOptions === undefined || issueRuns === undefined
      ? undefined
      : { ...integrationOptions, runs: issueRuns, authz: authorization.authz };
  const auditQueries =
    bound?.auditQueries ??
    (options.auditRuns === undefined
      ? undefined
      : {
          runs: options.auditRuns,
          reader: new KernelAuditReader({ cursors: new CursorCodec(cursorKeys, clock) }),
        });
  registerProcessCommands(commands, locks, {
    flags: flagDefinitions,
    scheduler: new KernelJobScheduler({ tasks, ids }),
    directory: authorization.directory,
    jira,
    clock,
    payloads,
    source: source.commands,
    ...(procedure === undefined ? {} : { procedure }),
    compiler: compiler.module,
    ...(evidence === undefined ? {} : { evidence }),
    ...(bound === null
      ? {}
      : {
          work: bound.work,
          ...(bound.qualification === undefined ? {} : { qualification: bound.qualification }),
        }),
    ...(integration === undefined ? {} : { integration }),
    ...(auditQueries === undefined ? {} : { auditQueries }),
    ...(runtime === null ? {} : { runtime }),
    ...(extraction === null ? {} : { extraction: extraction.commands }),
    contextCommands: {
      attestations: {
        registers: QUALITY_ATTESTED_REGISTERS,
        issueSecurity: gatewayIssueSecurityCheck({ jira, clock }),
      },
    },
    ...(sample === null ? {} : { sampleWorkspace: true }),
  });
  const flags = new FakeFlagReader();
  const commandBus = composeCommands({
    registry: commands,
    tasks,
    locks,
    db: tdb.db,
    flags,
    authz: authorization.authz,
    audit,
    clock,
    ids,
    pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
    hooks: commandTelemetry(registryRecorder(metrics), quiet, () => undefined),
    onIdentityFieldsIgnored: tenancy.onIdentityFieldsIgnored,
  });
  const build = { version: '0.0.0-test', buildSha: 'abc1234'.padEnd(40, '0') };
  const queries = composeQueries({
    info: { ...build, environment },
    db: tdb.db,
    flags,
    flagDefinitions,
    authz: authorization.authz,
    capabilities: authorization.capabilities,
    roleMappings: authorization.roleMappings,
    ...(authorization.principalSearch === undefined
      ? {}
      : { principalSearch: authorization.principalSearch }),
    audit,
    cursorKeys,
    clock,
    onInvariant: () => undefined,
    onIdentityFieldsIgnored: tenancy.onIdentityFieldsIgnored,
    ...(options.adminOverview === undefined ? {} : { adminOverview: options.adminOverview }),
    ...(runtime === null
      ? {}
      : {
          runtime: {
            state: runtime.repo,
            reads: runtime.reads,
            ...(runtime.irs === null ? {} : { irs: runtime.irs }),
            scopes: snapshotScopes(),
            ...(bound?.deciderIndependent === undefined
              ? {}
              : { deciderIndependent: bound.deciderIndependent }),
          },
        }),
    ...(procedure === undefined ? {} : { procedure }),
    ...(contextQueries === undefined ? {} : { context: contextQueries }),
    attestedRegisters: QUALITY_ATTESTED_REGISTERS,
    ...(evidence === undefined ? {} : { evidence }),
    ...(integration === undefined ? {} : { integration }),
    ...(auditQueries === undefined ? {} : { auditQueries }),
    ...(bound?.workQueries === undefined ? {} : { work: bound.workQueries }),
    ...(extraction === null ? {} : { extraction: true }),
    // The source reads (T04-009): the sample tour's first step and the agent tools use them.
    source: source.queries,
    ...(sample === null ? {} : { sampleWorkspace: {} }),
  });
  extraction?.bind(commandBus.bus);
  sample?.bindBus(commandBus.bus);
  checkRegistrationConformance({ commands, queries: queries.registry });

  const server: KernelServer = buildServer({
    build,
    fitVerifier: createFitVerifier({
      keys: new JwksCache({ url: signer.jwksUrl, clock, allowInsecureHttp: true, timeoutMs: 500 }),
      clock,
      issuer: FIT_TEST.issuer,
      appId: FIT_TEST.appId,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [FIT_TEST.environmentId],
      environmentType: environment,
      clockSkewSeconds: 60,
      maxLifetimeSeconds: 3_600,
    }),
    contextBuilder: new ContextBuilder({
      surfaces: new SurfaceRegistry([...S01_SURFACES, ...AGENT_SURFACES]),
      tenants: composeTenantResolver({
        db: tdb.db,
        clock,
        posEnv: 'local',
        appId: FIT_TEST.appId,
        environment,
        dataRegion: 'aws:us-west-2',
        onResolverEvent: () => undefined,
      }),
      clock,
      positiveTtlMs: 0,
      negativeTtlMs: 0,
      ...(sample === null ? {} : { sample: sample.routing }),
    }),
    commands:
      sample === null
        ? commandBus.dispatcher
        : tokens.scoped(sample.commands(commandBus.dispatcher)),
    queries:
      sample === null ? queries.dispatcher : tokens.scoped(sample.queries(queries.dispatcher)),
    pseudonymize: accountPseudonymizer(new Secret(new Uint8Array(32).fill(7))),
    lag: { lagMs: () => 0 },
    agent: createAgentGateway(),
    logger: createLogger({ level: 'fatal' }),
    limits: DEFAULT_HTTP_LIMITS,
  });
  await server.ready();

  let keys = 0;
  const post = async (caller: Caller, url: string, body: Record<string, unknown>) => {
    const token = await signer.sign({
      principal: caller.accountId,
      app: {
        installationId: caller.site.installationId,
        environment: { type: environment.toUpperCase(), id: FIT_TEST.environmentId },
        ...(caller.moduleKey === undefined
          ? {}
          : { module: { type: 'rovo:action', key: caller.moduleKey } }),
      },
      context: {
        cloudId: caller.site.cloudId,
        ...(caller.moduleKey === undefined ? {} : { moduleKey: caller.moduleKey }),
      },
    });
    const res = await server.inject({
      method: 'POST',
      url,
      headers: {
        authorization: `Bearer ${token}`,
        'x-forge-oauth-system': 'app-token',
        ...(caller.userToken === true ? { 'x-forge-oauth-user': 'user-token' } : {}),
        ...caller.headers,
      },
      payload: body,
    });
    return {
      status: res.statusCode,
      body: res.json<ApiResponse['body']>(),
      correlationId: String(res.headers['x-pos-correlation-id']),
    };
  };

  return {
    clock,
    ids,
    metrics,
    authorization,
    compiler,
    runtime,
    extraction,
    calls,
    sample,
    sampleFailures,
    context,
    commands,
    payloads,
    flags,
    site() {
      const id = randomUUID();
      const site: ScriptedSite = {
        cloudId: `cloud-${id.slice(0, 8)}`,
        installationId: `ari:cloud:ecosystem::installation/${id}`,
        accounts: new Map(),
        admins: new Set(),
        groups: new Map(),
        down: false,
        adminCheckMs: 0,
        issueSecuritySchemes: 0,
      };
      sites.set(site.cloudId, site);
      return site;
    },
    async tenantOf(site) {
      const [row] = await tdb.postgres.sql<{ id: TenantId }>(
        'SELECT id FROM public.tenants WHERE cloud_id = $1',
        [site.cloudId],
      );
      if (row === undefined) throw new Error(`site ${site.cloudId} has no tenant yet`);
      return row.id;
    },
    command(caller, name, payload, extra = {}) {
      keys += 1;
      return post(caller, `/v1/cmd/${name}`, {
        command: name,
        schemaVersion: '1',
        commandId: ids.next('cor').slice(4),
        idempotencyKey: `administration-key-${String(keys)}`,
        payload,
        ...extra,
      });
    },
    query(caller, name, params, page) {
      return post(caller, `/v1/query/${name}`, {
        query: name,
        schemaVersion: '1',
        params,
        ...(page === undefined ? {} : { page }),
      });
    },
    agent: (caller, toolKey, body = {}) => post(caller, `/v1/agent/${toolKey}`, body),
    expirePolicyCache() {
      clock.advance(6_000);
    },
    async stop() {
      await server.close();
      await signer.stop();
    },
  };
}
