import type {
  AuthorizationService,
  Clock,
  ExecutionFacts,
  IdGenerator,
  Instant,
  OutboxWriter,
  ResolvedPrincipals,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import type { HumanStepView, RuntimeControlService } from '@procedureos/contracts';
import type { EvidenceLookup } from '@procedureos/contracts/work';
import type { HumanIrContext } from '../domain/ir-types.js';

/**
 * Ports S11 defines for what it consumes. They are DB-only: the gateway runs inside S10's
 * transaction, so no implementation may make a network call (the contract suite checks it).
 */

/** The slice of the step's pinned IR that S11 adapts (T11-003). Fails when the IR is unavailable. */
export type IrContextSource = {
  load(tx: Tx, step: HumanStepView): Promise<HumanIrContext>;
};

/** Resolves a role mapping from the cached directory (S03 `resolveRoleMapping`, no group expansion). */
export type RoleMappingLookup = {
  resolve(tx: Tx, tenantId: TenantId, mappingKey: string, at: Instant): Promise<ResolvedPrincipals>;
};

export type WorkGatewayDeps = {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly outbox: OutboxWriter;
  readonly iam: Pick<AuthorizationService, 'authorize'>;
  readonly ir: IrContextSource;
  readonly roles: RoleMappingLookup;
};

/**
 * The S10 operations `decideApproval` calls (IF-28/IF-29). `getStepView` must take no lock: the
 * command reads the step before `runCheckpoint`, whose own transaction locks the run.
 */
export type ApprovalRuntime = Pick<
  RuntimeControlService,
  'getStepView' | 'runCheckpoint' | 'assertControlledAction' | 'applyApprovalOutcome'
>;

/**
 * What `decideApproval` needs. The S10, S12 and IR ports are optional until their owners deliver
 * them; without one the command fails closed with `DEPENDENCY_UNAVAILABLE`.
 */
export type DecideApprovalDeps = {
  /** For the decision-time re-authorization inside the transaction (S11-DR-024). */
  readonly iam: Pick<AuthorizationService, 'authorize'>;
  readonly runtime?: ApprovalRuntime | undefined;
  readonly ir?: IrContextSource | undefined;
  /** S12 (IF-32): evidence refs and the submitters of covered evidence. */
  readonly evidence?: EvidenceLookup | undefined;
  /**
   * S10's run facts (owners, participants), so participant-scoped grants are judged on the run.
   * Without it a run's participants are unknown and only tenant-wide reads see the run.
   */
  readonly runs?: RunFactsReader | undefined;
};

/** S10's `EXECUTION` facts of a run (IF-28); `null` when the tenant has no such run. */
export type RunFactsReader = {
  executionFacts(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionFacts | null>;
};
