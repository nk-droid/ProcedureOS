import { contextResolutionFor, parseCanonicalKey, sha256Canonical } from '@procedureos/contracts';
import type {
  AggregateLock,
  AuditWriter,
  CanonicalKey,
  Clock,
  ContextSnapshot,
  Environment,
  EvidenceGate,
  HoldQuery,
  HumanTaskGateway,
  IdGenerator,
  JobScheduler,
  OutboxWriter,
  ProcedureVersionSelector,
  QualificationGateway,
  RuntimeObligationReader,
  ScopeDimension,
  Sha256,
  TrustedContext,
} from '@procedureos/contracts';
import type {
  AnyCommandDefinition,
  AnyTaskDefinition,
  CronDefinition,
  Database,
} from '@procedureos/kernel';
import type { ContextResolver } from '../modules/context/index.js';
import {
  CheckpointService,
  GraphileOrchestrator,
  RuntimeConditionHandoffs,
  RuntimeControl,
  RuntimeDecisionRepository,
  RuntimeEngine,
  RuntimeIrCache,
  RuntimeObligationReport,
  RuntimeQueryRepository,
  RuntimeStateRepository,
  RuntimeTimerRepository,
  completeStepCommand,
  engineAdvancer,
  runtimeTasks,
  startExecutionCommand,
  startStepCommand,
} from '../modules/runtime/index.js';
import type {
  IrSource,
  RunContextRequest,
  RunParticipation,
  RuntimeAdvancer,
  RuntimeContextPort,
  TenantLister,
} from '../modules/runtime/index.js';

/** The ports S10 consumes; each is optional until its owner delivers it. */
export type RuntimePorts = {
  /** S09 IF-25 `getArtifact`, in the caller's tenant transaction. */
  readonly artifacts?: IrSource;
  /** S09 IF-25 `selectEligibleVersion`. */
  readonly selector?: ProcedureVersionSelector;
  /** S05 IF-15, adapted by {@link runtimeContextPort}. */
  readonly context?: RuntimeContextPort;
  /** S11 IF-31. */
  readonly human?: HumanTaskGateway;
  /** S14/S16 IF-55. */
  readonly holds?: HoldQuery;
  /** S12 IF-32. */
  readonly evidence?: EvidenceGate;
  /** S13 IF-35. */
  readonly qualification?: QualificationGateway;
  /** S11/S12 assignees, pool members and evidence reviewers, as run participants (S03 §4.4). */
  readonly participation?: RunParticipation;
};

export type RuntimeCompositionDeps = {
  readonly db: Database;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly environment: Environment;
  readonly audit: AuditWriter;
  /** Validates against `COMMAND_EVENTS`, which carries the runtime events. */
  readonly outbox: OutboxWriter;
  /** Over the process task registry, before it is sealed. */
  readonly scheduler: JobScheduler;
  /** Active tenants for the recovery sweep; until S03 provides one the sweep visits none. */
  readonly tenants?: TenantLister;
  readonly ports: RuntimePorts;
};

export type ComposedRuntime = {
  readonly repo: RuntimeStateRepository;
  /** Decision records, for S13's decision facts (IF-18). */
  readonly decisions: RuntimeDecisionRepository;
  /** Read-side lookups for the runtime queries and S12's run reader. */
  readonly reads: RuntimeQueryRepository;
  /** The pinned procedures, hash-verified; `null` until the IR source is composed. */
  readonly irs: RuntimeIrCache | null;
  /** For the process task registry and cron registry (T10-017). */
  readonly tasks: readonly AnyTaskDefinition[];
  readonly crons: readonly CronDefinition[];
  /** The commands whose ports are composed, and the aggregate locks they name. */
  readonly commands: readonly AnyCommandDefinition[];
  readonly locks: readonly AggregateLock[];
  /** IF-29 for S11 and S13; `null` until the IR source and holds are composed. */
  readonly control: RuntimeControl | null;
  /** S13's condition hand-offs onto `QUALIFICATION_CONDITION` obligations (S10-DR-049). */
  readonly conditions: RuntimeConditionHandoffs;
  /** The obligation read port for S13 (SEQ-07); `null` until the IR source is composed. */
  readonly obligations: RuntimeObligationReader | null;
};

/**
 * No operational holds until S14's hold query lands (a stretch item of the R1 cut, PRG-DEC-02):
 * every controlled action sees none.
 */
export const NO_RUNTIME_HOLDS: HoldQuery = { activeHolds: () => Promise.resolve([]) };

const NO_TENANTS: TenantLister = { listActiveTenantIds: () => Promise.resolve([]) };

/**
 * The execution runtime of a process (S10, T10-017–021): repositories, the reducer shell over the
 * orchestrator, the checkpoint service, the control service and the commands, each composed only
 * when the ports it needs are. Without the IR source no run can start or advance: the advancer
 * fails closed and the job retries.
 */
export function composeRuntime(deps: RuntimeCompositionDeps): ComposedRuntime {
  const { db, clock, ids, ports } = deps;
  const repo = new RuntimeStateRepository(clock);
  const timers = new RuntimeTimerRepository(clock);
  const decisions = new RuntimeDecisionRepository();
  const orchestrator = new GraphileOrchestrator(deps.scheduler);
  const engine = new RuntimeEngine({
    repo,
    audit: deps.audit,
    outbox: deps.outbox,
    orchestrator,
    ids,
    human: ports.human ?? null,
  });
  const irs = ports.artifacts === undefined ? null : new RuntimeIrCache(ports.artifacts);
  const advancer: RuntimeAdvancer =
    irs === null
      ? { advance: () => Promise.reject(new Error('runtime IR source not composed')) }
      : engineAdvancer(irs, engine);
  const jobs = runtimeTasks({
    repo,
    timers,
    orchestrator,
    advancer,
    db,
    environment: deps.environment,
    tenants: deps.tenants ?? NO_TENANTS,
  });

  const reads = new RuntimeQueryRepository(
    ports.participation === undefined ? {} : { participation: ports.participation },
  );
  const commands: AnyCommandDefinition[] = [];
  let control: RuntimeControl | null = null;
  if (irs !== null) {
    const checkpoints = new CheckpointService({
      db,
      repo,
      decisions,
      irs,
      engine,
      context: ports.context ?? null,
      ids,
      clock,
    });
    if (ports.selector !== undefined) {
      commands.push(startExecutionCommand({ selector: ports.selector, irs, engine, checkpoints }));
    }
    const { human, holds, evidence } = ports;
    if (human !== undefined && holds !== undefined && evidence !== undefined) {
      const stepDeps = { repo, irs, engine, human, holds, evidence, reads };
      commands.push(startStepCommand(stepDeps), completeStepCommand(stepDeps));
    }
    if (holds !== undefined) {
      control = new RuntimeControl({
        repo,
        decisions,
        irs,
        engine,
        checkpoints,
        holds,
        qualification: ports.qualification ?? null,
        ids,
        clock,
      });
    }
  }
  return {
    repo,
    decisions,
    reads,
    irs,
    tasks: jobs.tasks,
    crons: jobs.crons,
    commands,
    locks: commands.length === 0 ? [] : repo.aggregateLocks,
    control,
    conditions: new RuntimeConditionHandoffs(clock),
    obligations: irs === null ? null : new RuntimeObligationReport(repo, irs),
  };
}

/** Registers the contract a run's pinned version declares before its first resolution (IF-14). */
export type RunContextContracts = {
  ensure(ctx: TrustedContext, req: RunContextRequest): Promise<void>;
};

/** The scope dimensions of a run, from its pinned version's scope bindings over its inputs. */
export type RunScopeDimensions = {
  dimensionsOf(ctx: TrustedContext, req: RunContextRequest): Promise<readonly ScopeDimension[]>;
};

/**
 * S10's context port over the S05 resolver (IF-15): a run with a qualification scope version
 * resolves that scope over its bound dimensions (the scope hash, until S13's resolver records
 * one, is the hash of those dimensions); otherwise a generic scope over the same dimensions,
 * anchored on the linked Jira issue, lets discovery find the findings that apply. Manual and
 * background refreshes re-resolve as of run start, forcing fresh reads on a manual refresh. With
 * `contracts`, the contract the pinned version declares is registered on first need.
 */
/** Where a failed run checkpoint resolution is reported; the checkpoint itself fails closed. */
export type RunContextLogger = {
  warn(fields: Readonly<Record<string, unknown>>, message: string): void;
};

/** The error's class and code, never its message (it may carry source data). */
function failureFields(error: unknown): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    errorName: error instanceof Error ? error.name : typeof error,
  };
  if (typeof error === 'object' && error !== null) {
    const { code, reason } = error as { code?: unknown; reason?: unknown };
    if (typeof code === 'string') fields['code'] = code;
    if (typeof reason === 'string') fields['reason'] = reason;
  }
  return fields;
}

export function runtimeContextPort(
  resolver: Pick<ContextResolver, 'resolve'>,
  scopes?: RunScopeDimensions,
  contracts?: RunContextContracts,
  log?: RunContextLogger,
): RuntimeContextPort {
  return {
    async resolveForRun(ctx: TrustedContext, req: RunContextRequest): Promise<ContextSnapshot> {
      try {
        return await resolveRunContext(resolver, ctx, req, scopes, contracts);
      } catch (error) {
        log?.warn(
          { runId: req.runId, checkpoint: req.kind, ...failureFields(error) },
          'runtime.context_resolution_failed',
        );
        throw error;
      }
    },
  };
}

async function resolveRunContext(
  resolver: Pick<ContextResolver, 'resolve'>,
  ctx: TrustedContext,
  req: RunContextRequest,
  scopes: RunScopeDimensions | undefined,
  contracts: RunContextContracts | undefined,
): Promise<ContextSnapshot> {
  await contracts?.ensure(ctx, req);
  const anchor =
    req.linkedIssueId === null ? null : parseCanonicalKey(`jira:issue:${req.linkedIssueId}`);
  const anchors: CanonicalKey[] = anchor?.ok === true ? [anchor.value] : [];
  const dimensions = scopes === undefined ? [] : [...(await scopes.dimensionsOf(ctx, req))];
  const scope =
    req.qualificationScopeVersionId !== null
      ? {
          kind: 'QUALIFICATION_SCOPE' as const,
          scopeVersionId: req.qualificationScopeVersionId as `qsc_${string}`,
          scopeHash: (req.scopeHash ??
            sha256Canonical({ schema: 'run-scope-dimensions@1', dimensions })) as Sha256,
          dimensions,
          discoveryAnchors: anchors,
        }
      : { kind: 'GENERIC' as const, dimensions, discoveryAnchors: anchors };
  const resolution = contextResolutionFor(req.kind);
  return resolver.resolve(ctx, {
    contractRef: req.contractRef,
    scope,
    checkpoint: resolution.purpose === 'CHECKPOINT' ? resolution.checkpoint : 'RUN_START',
    runId: req.runId,
    dataOrigin: req.dataOrigin,
    ...(req.kind === 'MANUAL_REFRESH' ? { forceRefresh: true } : {}),
  });
}
