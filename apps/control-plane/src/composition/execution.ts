import type { Clock, Environment, IdGenerator } from '@procedureos/contracts';
import type { Database, KernelAuditReader } from '@procedureos/kernel';
import type { AuditQueryDeps } from '../modules/audit/index.js';
import {
  ExplanationService,
  REGISTRY_ACTOR,
  readContextSnapshot,
} from '../modules/context/index.js';
import type {
  ContextQueryDeps,
  ContextRegistry,
  ContextResolver,
  ViewerAccess,
} from '../modules/context/index.js';
import { EvidenceGateAdapter, EvidenceRepository } from '../modules/evidence/index.js';
import type { EvidenceModuleDeps } from '../modules/evidence/index.js';
import type { CompileCatalog } from '../modules/compiler/index.js';
import type { CompilerPort } from '../modules/procedure/index.js';
import {
  createVersionReader,
  createVersionSelector,
  readPdlDocument,
} from '../modules/procedure/index.js';
import { deciderIndependence } from '../modules/qualification/index.js';
import type { QualificationModuleDeps } from '../modules/qualification/index.js';
import { RuntimeQueryRepository } from '../modules/runtime/index.js';
import type { RuntimeControl, RuntimeQueryDeps } from '../modules/runtime/index.js';
import { createWorkRepos } from '../modules/work/index.js';
import type { ApprovalRuntime, RoleMappingResolverPort } from '../modules/work/index.js';
import {
  composeEvidenceRunReader,
  evidenceContractSource,
  evidenceLookup,
  qualificationEvidenceBundle,
} from './evidence.js';
import type { LoadedRun, StepAssignees } from './evidence.js';
import { decisionRecordReader } from './decision-records.js';
import { scopeDimensionsOf } from './industry.js';
import { qualificationGateway, qualificationPorts } from './qualification.js';
import { NO_RUNTIME_HOLDS, runtimeContextPort } from './runtime.js';
import type {
  ComposedRuntime,
  RunContextContracts,
  RunContextLogger,
  RunScopeDimensions,
  RuntimePorts,
} from './runtime.js';
import { composeRunParticipation } from './run-participation.js';
import { composeWork } from './work.js';
import type { ComposedWork } from './work.js';

export type ExecutionCompositionDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly environment: Environment;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** S03 (`composeAuthorization`): IF-09 and the cached role mappings. */
  readonly authorization: {
    readonly authz: Parameters<typeof composeWork>[0]['authz'];
    readonly roleMappings: RoleMappingResolverPort;
  };
  /** S06's stored compilations, for IF-25's IR hash check. */
  readonly compiler: Pick<CompilerPort, 'getCompiledIr'>;
  /** S05 IF-15; without it a run with a context contract blocks (fail closed). */
  readonly context?: Pick<ContextResolver, 'resolve'>;
  /**
   * S05 IF-14: registers the contract a run's pinned version declares on first need. Without it
   * only contracts registered some other way resolve.
   */
  readonly contextContracts?: Pick<ContextRegistry, 'ensureDeclaredContract'>;
  /** Reports run checkpoints whose context resolution failed (the run blocks either way). */
  readonly logger?: RunContextLogger;
  /**
   * The viewer's own Jira access for decision explanations (S05-DR-123). With `null` every source
   * and object reads as `UNAVAILABLE`, so explanations disclose no fact values (fail closed). It is
   * required because leaving it out looks the same as a viewer without access.
   */
  readonly viewer: ViewerAccess | null;
  /**
   * The installed packages (the compile catalog): S12 reads the evidence contracts a version
   * imports from here. Without it only contracts a version declares inline are served.
   */
  readonly catalog?: CompileCatalog;
};

/** No viewer re-check is composed: every source and object is `UNAVAILABLE`. */
const UNAVAILABLE_VIEWER: ViewerAccess = {
  sources: (_ctx, sources) =>
    Promise.resolve(Object.fromEntries(sources.map((s) => [s.sourceKey, 'UNAVAILABLE' as const]))),
  objects: (_ctx, keys) =>
    Promise.resolve(
      Object.fromEntries(keys.map((key) => [key, { visibility: 'UNAVAILABLE' as const }])),
    ),
};

/** What the runtime's commands, tasks and controlled actions hand to the other modules. */
export type BoundExecution = {
  /** `decideApproval`'s ports (S11); absent while S10's control service is not composed. */
  readonly work: ComposedWork['commands'];
  /** The work queries' ports (`getTaskDetail`, `getApprovalHistory`, S11). */
  readonly workQueries: ComposedWork['queries'];
  /** The evidence commands and queries (S12), over S10's run view and S11's assignees. */
  readonly evidence: EvidenceModuleDeps;
  /** The run audit queries (T12-0xx), over the same run facts. */
  readonly auditQueries: AuditQueryDeps;
  /** `recordQualificationDecision`'s ports (S13); absent while S10's control is not composed. */
  readonly qualification: QualificationModuleDeps | undefined;
  /** Whether the viewer may still be the run's decider, for `getExecution` (S13-DR-030). */
  readonly deciderIndependent?: RuntimeQueryDeps['deciderIndependent'];
  /** `getDecisionExplanation` (S05) over S10's decision records; absent without the IR source. */
  readonly context: ContextQueryDeps | undefined;
};

export type ComposedExecution = {
  /** S09 IF-25 over the stored compilations. */
  readonly versions: ReturnType<typeof createVersionReader>;
  readonly work: ComposedWork;
  /** The ports `composeTasks` gives the runtime (S10). */
  readonly runtimePorts: RuntimePorts;
  /** Binds the modules that call back into the composed runtime. */
  bind(runtime: ComposedRuntime, audit: { readonly reader: KernelAuditReader }): BoundExecution;
};

/** The values a version's qualification scope binds (`dimension: inputs.<name>`) from the inputs. */
function boundScopeValues(
  ir: unknown,
  inputs: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const bindings =
    (ir as { qualificationScope?: { bindings?: Record<string, { src?: unknown }> } } | null)
      ?.qualificationScope?.bindings ?? {};
  const values: Record<string, unknown> = {};
  for (const [dimension, binding] of Object.entries(bindings)) {
    const match = typeof binding.src === 'string' ? /^inputs\.(\w+)$/.exec(binding.src) : null;
    if (match?.[1] !== undefined) values[dimension] = inputs[match[1]];
  }
  return values;
}

/** A run's inputs by name (`inputs.<name>` variables), as plain strings where they are strings. */
function inputValues(loaded: LoadedRun): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const variable of Object.values(loaded.state.variables)) {
    const value = variable.value;
    if (!variable.key.startsWith('inputs.') || value === null) continue;
    if (value.t === 'string' || value.t === 'enum')
      out[variable.key.slice('inputs.'.length)] = value.v;
  }
  return out;
}

const stringValues = (values: Readonly<Record<string, unknown>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(values).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '',
    ),
  );

/**
 * The execution path of a process (SEQ-04–SEQ-08): S09's version reader feeds S10's IR source,
 * S11's work and S13's IR reader; S11's gateway, S12's evidence gate and S13's qualification
 * gateway are S10's ports; once the runtime is composed, `bind` gives S11 the control service
 * (`decideApproval`), S12 its run view and S13 its prerequisite, decision, scope, approval and
 * evidence readers. `api` serves the commands; `worker` composes the same ports, so the runtime
 * tasks it runs activate the same human work.
 */
export function composeExecution(deps: ExecutionCompositionDeps): ComposedExecution {
  const versions = createVersionReader({ compiler: deps.compiler });
  const evidenceRepo = new EvidenceRepository();
  // Who takes part in a run (S03 PARTICIPATING): the runtime's reads judge every run read by it,
  // and `decideApproval` judges its read permission on the same participants.
  const participation = composeRunParticipation({
    environment: deps.environment,
    clock: deps.clock,
    ids: deps.ids,
    roleMappings: deps.authorization.roleMappings,
  });
  let control: RuntimeControl | null = null;
  const bound = (): RuntimeControl => {
    if (control === null) throw new Error('runtime control service not composed');
    return control;
  };
  // `decideApproval` calls S10 through this until `bind` supplies the control service.
  const approvalRuntime: ApprovalRuntime = {
    getStepView: (...args) => bound().getStepView(...args),
    runCheckpoint: (...args) => bound().runCheckpoint(...args),
    assertControlledAction: (...args) => bound().assertControlledAction(...args),
    applyApprovalOutcome: (...args) => bound().applyApprovalOutcome(...args),
  };
  const work = composeWork({
    environment: deps.environment,
    clock: deps.clock,
    ids: deps.ids,
    authz: deps.authorization.authz,
    roleMappings: deps.authorization.roleMappings,
    versions,
    runtime: approvalRuntime,
    evidence: evidenceLookup(evidenceRepo),
    runs: new RuntimeQueryRepository({ participation }),
  });
  // A run's scope: its pinned version's bindings over its inputs, as manufacturing dimensions.
  const scopes: RunScopeDimensions = {
    async dimensionsOf(ctx, req) {
      const { ir } = await deps.db.withTenantTx(ctx, {}, (tx) =>
        versions.pinnedArtifact(tx, req.procedureVersionId),
      );
      return scopeDimensionsOf(boundScopeValues(ir, req.inputs));
    },
  };
  // The contract a run's pinned version declares, registered before its first resolution.
  const registry = deps.contextContracts;
  const declaredContracts: RunContextContracts | undefined =
    registry === undefined
      ? undefined
      : {
          async ensure(ctx, req) {
            await deps.db.withTenantTx(ctx, {}, async (tx) => {
              const document = await readPdlDocument(tx, ctx.tenantId, req.procedureVersionId);
              if (document === null) return;
              await registry.ensureDeclaredContract(tx, ctx.tenantId, {
                ref: req.contractRef,
                document,
                dataOrigin: req.dataOrigin,
                createdBy: REGISTRY_ACTOR,
              });
            });
          },
        };
  const runtimePorts: RuntimePorts = {
    artifacts: { getArtifact: (tx, versionId) => versions.pinnedArtifact(tx, versionId) },
    selector: createVersionSelector(),
    ...(deps.context === undefined
      ? {}
      : { context: runtimeContextPort(deps.context, scopes, declaredContracts, deps.logger) }),
    ...(work.gateway === undefined ? {} : { human: work.gateway }),
    holds: NO_RUNTIME_HOLDS,
    evidence: new EvidenceGateAdapter(evidenceRepo),
    qualification: qualificationGateway(),
    participation,
  };
  const repos = createWorkRepos(deps.clock);
  const assignees: StepAssignees = {
    async assigneesOf(tx, ctx, step) {
      const open = await repos.assignments.openForStep(tx, ctx.tenantId, step.stepId);
      const accounts = new Set<string>();
      for (const a of open) {
        const direct = a.claimedByAccountId ?? a.assigneeAccountId;
        if (direct !== null) {
          accounts.add(direct);
        } else if (a.poolMappingKey !== null) {
          const pool = await deps.authorization.roleMappings.resolveRoleMapping(
            ctx,
            a.poolMappingKey,
            ctx.receivedAt,
            { tx, expandGroups: true },
          );
          for (const user of pool.users) if (user.active) accounts.add(user.accountId);
        }
      }
      return [...accounts];
    },
  };

  const explanations = (runtime: ComposedRuntime): ContextQueryDeps | undefined => {
    if (runtime.obligations === null) return undefined;
    const decisions = decisionRecordReader({
      db: deps.db,
      decisions: runtime.decisions,
      obligations: runtime.obligations,
      repo: runtime.repo,
    });
    return {
      explanations: new ExplanationService({
        db: deps.db,
        clock: deps.clock,
        authz: deps.authorization.authz,
        decisions,
        viewer: deps.viewer ?? UNAVAILABLE_VIEWER,
        runs: runtime.reads,
      }),
      decisions,
      runs: runtime.reads,
    };
  };

  return {
    versions,
    work,
    runtimePorts,
    bind(runtime, audit) {
      control = runtime.control;
      const runs = composeEvidenceRunReader({
        state: runtime.repo,
        reads: runtime.reads,
        assignees,
        runScope: async (tx, loaded) => {
          const { ir } = await versions.pinnedArtifact(tx, loaded.state.run.procedureVersionId);
          return stringValues(boundScopeValues(ir, inputValues(loaded)));
        },
        sourceFindings: async (tx, loaded) => {
          const snapshotId = loaded.state.run.currentSnapshotId;
          if (snapshotId === null) return null;
          const stored = await readContextSnapshot(tx, loaded.header.tenantId, snapshotId);
          for (const fact of Object.values(stored?.snapshot.facts ?? {})) {
            const value = fact.fields['sourceFindingIds']?.value;
            if (Array.isArray(value))
              return value.filter((v): v is string => typeof v === 'string');
          }
          return null;
        },
      });
      const qualification =
        runtime.control === null || runtime.obligations === null
          ? undefined
          : qualificationPorts({
              runtime: {
                control: runtime.control,
                conditions: runtime.conditions,
                obligations: runtime.obligations,
                repo: runtime.repo,
                decisions: runtime.decisions,
              },
              artifacts: versions,
              approvals: repos.approvals,
              roleMappings: deps.authorization.roleMappings,
              evidence: qualificationEvidenceBundle(evidenceRepo),
              runs,
            });
      return {
        work: runtime.control === null ? undefined : work.commands,
        workQueries: work.queries,
        evidence: {
          repo: evidenceRepo,
          contracts: evidenceContractSource({
            artifacts: versions,
            ...(deps.catalog === undefined ? {} : { catalog: deps.catalog }),
          }),
          runs,
          holds: NO_RUNTIME_HOLDS,
          authorization: {
            hasRoleMapping: async (ctx, accountId, mappingKey, at, tx) =>
              (
                await deps.authorization.roleMappings.resolveRoleMapping(ctx, mappingKey, at, {
                  tx,
                })
              ).users.some((u) => u.accountId === accountId && u.active),
          },
          now: () => deps.clock.now(),
        },
        auditQueries: { reader: audit.reader, runs },
        qualification,
        ...(qualification === undefined
          ? {}
          : { deciderIndependent: deciderIndependence(qualification) }),
        context: explanations(runtime),
      };
    },
  };
}
