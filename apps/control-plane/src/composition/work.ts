import type {
  AuthorizationService,
  Clock,
  Environment,
  IdGenerator,
  ProcedureVersionReader,
} from '@procedureos/contracts';
import type { EvidenceLookup } from '@procedureos/contracts/work';
import { KernelOutboxWriter } from '@procedureos/kernel';
import {
  WorkHumanTaskGateway,
  createWorkRepos,
  procedureIrContextSource,
  resolverRoleMappingLookup,
  workSystemContexts,
} from '../modules/work/index.js';
import type {
  ApprovalRuntime,
  RoleMappingResolverPort,
  WorkCommandDeps,
  WorkQueryDeps,
} from '../modules/work/index.js';
import { COMMAND_EVENTS } from './commands.js';

/** The ports S11 consumes; each is optional until its owner delivers it. */
export type WorkCompositionDeps = {
  readonly environment: Environment;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  /** S03 `RoleMappingResolver` (`ComposedAuthorization.roleMappings`). */
  readonly roleMappings: RoleMappingResolverPort;
  /** S09 IF-25: the pinned IR of a step's procedure version. */
  readonly versions?: Pick<ProcedureVersionReader, 'getArtifact'> | undefined;
  /** S10 IF-28/29: step views, checkpoints, the controlled-action assertion and outcomes. */
  readonly runtime?: ApprovalRuntime | undefined;
  /** S12 IF-32: evidence refs and the submitters of covered evidence. */
  readonly evidence?: EvidenceLookup | undefined;
  /** S10's run facts, so `decideApproval` judges its read permission on the run's participants. */
  readonly runs?: WorkCommandDeps['runs'];
};

export type ComposedWork = {
  /** S11's `HumanTaskGateway` (IF-31) for S10; absent until the IR source is bound. */
  readonly gateway: WorkHumanTaskGateway | undefined;
  /** `decideApproval`'s ports; absent until S10's runtime is bound (it fails closed without). */
  readonly commands: WorkCommandDeps | undefined;
  /** `getTaskDetail`/`getApprovalHistory`'s own ports; absent until S10's runtime is bound. */
  readonly queries: Pick<WorkQueryDeps, 'runtime' | 'ir' | 'evidence' | 'roles'> | undefined;
  /** Which consumed ports are bound, for the start-up report. */
  readonly ports: { readonly bound: readonly string[]; readonly missing: readonly string[] };
};

/**
 * The work module (S11, T11-012): the human-task gateway S10 calls in its transaction, over the
 * pinned IR (S09) and S03's cached role mappings, and the ports of `decideApproval`. The gateway's
 * `TaskAssigned`/`ApprovalDecided` go through an outbox writer over the command event registry.
 */
export function composeWork(deps: WorkCompositionDeps): ComposedWork {
  const contexts = workSystemContexts(deps);
  const ir =
    deps.versions === undefined
      ? undefined
      : procedureIrContextSource({ versions: deps.versions, contexts });
  const roles = resolverRoleMappingLookup({ resolver: deps.roleMappings, contexts });
  const repos = createWorkRepos(deps.clock);
  const gateway =
    ir === undefined
      ? undefined
      : new WorkHumanTaskGateway(
          {
            clock: deps.clock,
            ids: deps.ids,
            outbox: new KernelOutboxWriter({ ids: deps.ids, events: COMMAND_EVENTS }),
            iam: deps.authz,
            ir,
            roles,
          },
          repos,
        );
  const commands: WorkCommandDeps | undefined =
    deps.runtime === undefined
      ? undefined
      : {
          clock: deps.clock,
          iam: deps.authz,
          runtime: deps.runtime,
          ir,
          evidence: deps.evidence,
          runs: deps.runs,
        };
  const queries =
    deps.runtime === undefined
      ? undefined
      : { runtime: deps.runtime, ir, evidence: deps.evidence, roles };
  const ports = {
    versions: deps.versions !== undefined,
    runtime: deps.runtime !== undefined,
    evidence: deps.evidence !== undefined,
  };
  const names = Object.keys(ports) as (keyof typeof ports)[];
  return {
    gateway,
    commands,
    queries,
    ports: {
      bound: names.filter((name) => ports[name]),
      missing: names.filter((name) => !ports[name]),
    },
  };
}
