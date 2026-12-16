import { CommandRejected, buildEventRegistry, evaluatedPrincipalOf } from '@procedureos/contracts';
import type {
  ApprovalOutcome,
  AuthorizationScope,
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  AuthzReason,
  CheckpointResult,
  CommandEnvelope,
  ControlledActionClearance,
  ControlledActionRequest,
  HumanStepView,
  PrefixedId,
  ResourceRef,
  StepTransitionResult,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { WORK_EVENTS } from '@procedureos/contracts/work';
import type { EvidenceLookup, EvidenceRef } from '@procedureos/contracts/work';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandBus,
  CommandRegistry,
  DomainRejection,
  KernelAuditWriter,
  KernelJobScheduler,
  KernelOutboxWriter,
  Secret,
  TaskRegistry,
  UlidGenerator,
} from '@procedureos/kernel';
import type { CommandOutcome } from '@procedureos/kernel';
import { FakeFlagReader, FixedClock, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { sql } from 'kysely';
import { sodEngine } from '../../src/modules/iam/index.js';
import { registerWorkCommands } from '../../src/modules/work/index.js';
import { createWorkRepos } from '../../src/modules/work/gateway/repos.js';
import { WorkHumanTaskGateway } from '../../src/modules/work/gateway/human-task-gateway.js';
import type { ApprovalRuntime } from '../../src/modules/work/ports/index.js';
import { moduleDb } from '@procedureos/kernel';
import { TENANT_ID } from '../runtime/contract/harness.js';
import { approvalStep } from './approval-fixtures.js';
import { FakeIrContext, FakeRoleMappings } from './work-harness.js';

/*
 * `decideApproval` through the real command bus and database (T11-013). S10 is an in-memory
 * runtime whose `assertControlledAction` takes a transaction advisory lock on the run, as S10's
 * `SELECT … FOR UPDATE` does; S03 is `EngineIam`, which checks grants and mapping membership at
 * call time and runs S03's own SoD engine; S12 is `FakeEvidence`.
 */

export const NOW = '2026-12-16T09:00:00.000Z';

/** Who belongs to a role mapping and how (DIRECT, or through a group with or without a grant). */
export type Member = { readonly via: 'DIRECT' | 'GROUP'; readonly memberDecisionGrant: boolean };

/**
 * `authorize` as S03 decides `approval.decide` (S03 design §5.3): a grant, membership of the
 * facts' role binding evaluated now, then S03's SoD engine with the tenant defaults. Reads
 * (`execution.read`) are allowed so denials are shaped, not concealed.
 */
export class EngineIam implements Pick<AuthorizationService, 'authorize'> {
  /** Accounts holding `approval.decide`. */
  readonly grants = new Set<string>();
  /** Mapping key → account → membership. */
  readonly mappings = new Map<string, Map<string, Member>>();
  readonly calls: { permission: string; facts: AuthzFacts | undefined }[] = [];

  member(mappingKey: string, accountId: string, member: Member = DIRECT): void {
    const members = this.mappings.get(mappingKey) ?? new Map<string, Member>();
    members.set(accountId, member);
    this.mappings.set(mappingKey, members);
  }

  remove(mappingKey: string, accountId: string): void {
    this.mappings.get(mappingKey)?.delete(accountId);
  }

  authorize(
    ctx: TrustedContext,
    permission: string,
    _resource: ResourceRef,
    facts?: AuthzFacts,
    _scope?: AuthorizationScope,
  ): Promise<AuthzDecision> {
    this.calls.push({ permission, facts });
    const evaluatedPrincipal = evaluatedPrincipalOf(ctx.principal);
    const decide = (allowed: boolean, reasons: AuthzReason[], code?: AuthzDecision['code']) =>
      Promise.resolve<AuthzDecision>({
        allowed,
        ...(code === undefined ? {} : { code }),
        policyVersionId: 'policy-v7',
        evaluatedPrincipal,
        reasons,
      });
    if (ctx.principal.type !== 'USER')
      return decide(false, ['AGENT_CONTROLLED_ACTION'], 'FORBIDDEN');
    if (permission === 'execution.read') return decide(true, ['GRANT_VIA_ROLE']);
    const actor = ctx.principal.accountId;
    if (permission !== 'approval.decide' || facts?.kind !== 'APPROVAL') {
      return decide(false, ['NO_GRANT'], 'FORBIDDEN');
    }
    if (!this.grants.has(actor)) return decide(false, ['NO_GRANT'], 'FORBIDDEN');
    const mappingKey = facts.approvalRoleBinding.replace(/^role-mapping:/, '');
    const member = this.mappings.get(mappingKey)?.get(actor);
    if (member === undefined) return decide(false, ['NOT_IN_ROLE_MAPPING'], 'FORBIDDEN');
    const violation = sodEngine({
      permission: 'approval.decide',
      subjects: [actor],
      facts,
      policies: [],
      membership: { mappingKey, ...member },
    }).find((o) => o.mode === 'ENFORCE' && o.result === 'VIOLATION');
    if (violation !== undefined) return decide(false, [`SOD_${violation.rule}`], 'SOD_VIOLATION');
    return decide(true, ['GRANT_VIA_ROLE']);
  }
}

export const DIRECT: Member = { via: 'DIRECT', memberDecisionGrant: true };

/** S12's lookup: refs by run and viewer, submitters by obligation. */
export class FakeEvidence implements EvidenceLookup {
  /** evidenceRecordId → run and who may see it. */
  readonly records = new Map<string, { runId: string; visibleTo: readonly string[] }>();
  readonly submitters: { obligationId: PrefixedId<'obl'>; accountId: string }[] = [];

  resolveRefs(
    _tx: Tx,
    req: Parameters<EvidenceLookup['resolveRefs']>[1],
  ): ReturnType<EvidenceLookup['resolveRefs']> {
    const valid: (EvidenceRef & {
      contractRef: string;
      acceptance: 'ACCEPTED';
      verificationMethod: 'HUMAN_ATTESTED';
    })[] = [];
    const invalidIndexes: number[] = [];
    req.refs.forEach((ref, i) => {
      const record = this.records.get(ref.evidenceRecordId);
      const visible =
        record?.runId === req.runId && record.visibleTo.includes(req.viewer.accountId ?? '');
      if (visible) {
        valid.push({
          ...ref,
          contractRef: 'evidence:quality-review@1.0.0',
          acceptance: 'ACCEPTED',
          verificationMethod: 'HUMAN_ATTESTED',
        });
      } else {
        invalidIndexes.push(i);
      }
    });
    return Promise.resolve({ valid, invalidIndexes });
  }

  listSubmitters(
    _tx: Tx,
    req: { readonly obligationIds: readonly PrefixedId<'obl'>[] },
  ): ReturnType<EvidenceLookup['listSubmitters']> {
    return Promise.resolve(
      this.submitters.filter((s) => req.obligationIds.includes(s.obligationId)),
    );
  }
}

/**
 * S10 in memory: step views by ID, the run's revisions and holds. The run lock is a transaction
 * advisory lock; a resolved approval closes the step through the real gateway (A7/A8).
 */
export class FakeRuntime implements ApprovalRuntime {
  readonly steps = new Map<string, HumanStepView>();
  readonly checkpoints: { kind: string; stepId: string | undefined }[] = [];
  readonly applied: { stepId: string; outcome: ApprovalOutcome; ids: readonly string[] }[] = [];
  holdActive = false;
  /** The next checkpoint produces a new decision (CPR-05). */
  newDecisionOnCheckpoint = false;
  #seq = 0;

  constructor(
    private readonly gateway: WorkHumanTaskGateway,
    private readonly ids: UlidGenerator,
  ) {}

  #step(stepId: string): HumanStepView {
    const step = this.steps.get(stepId);
    if (step === undefined) throw new DomainRejection('NOT_FOUND');
    return step;
  }

  getStepView(_tx: Tx, _ctx: TrustedContext, stepId: PrefixedId<'stp'>): Promise<HumanStepView> {
    return Promise.resolve(this.#step(stepId));
  }

  runCheckpoint(
    _ctx: TrustedContext,
    req: {
      readonly runId: PrefixedId<'run'>;
      readonly kind: string;
      readonly stepId?: PrefixedId<'stp'>;
    },
  ): Promise<CheckpointResult> {
    this.checkpoints.push({ kind: req.kind, stepId: req.stepId });
    const step = req.stepId === undefined ? undefined : this.steps.get(req.stepId);
    if (step !== undefined && this.newDecisionOnCheckpoint) {
      this.newDecisionOnCheckpoint = false;
      this.update(step.stepId, (s) => ({
        run: { ...s.run, decisionRevision: s.run.decisionRevision + 1 },
      }));
    }
    const run = (step ?? [...this.steps.values()][0])?.run;
    return Promise.resolve({
      checkpointId: this.ids.next('chk'),
      outcome: 'REAFFIRMED',
      decisionRevision: run?.decisionRevision ?? 1,
      obligationRevision: run?.obligationRevision ?? 1,
      freshnessOk: true,
      coverageOk: true,
      blockCodes: [],
    } as CheckpointResult);
  }

  async assertControlledAction(
    tx: Tx,
    _ctx: TrustedContext,
    req: ControlledActionRequest,
  ): Promise<ControlledActionClearance> {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${req.runId}))`.execute(moduleDb(tx));
    const step = this.#step(req.stepId ?? '');
    const { run } = step;
    if (req.expected.decisionRevision < run.decisionRevision) {
      throw new DomainRejection('DECISION_SUPERSEDED');
    }
    if (
      req.expected.stepRevision !== undefined &&
      req.expected.stepRevision !== step.stepRevision
    ) {
      throw new DomainRejection('CONFLICT_STALE_REVISION');
    }
    if (this.holdActive) throw new DomainRejection('HOLD_ACTIVE');
    this.#seq += 1;
    return {
      clearanceId: `clr-${String(this.#seq)}`,
      runId: step.runId,
      stepId: step.stepId,
      action: req.action,
      executionRevision: run.executionRevision,
      stepRevision: step.stepRevision,
      decisionId: 'dec_01JF0000000000000000000001',
      decisionRevision: run.decisionRevision,
      obligationRevision: run.obligationRevision,
      checkpointId: 'chk_01JF0000000000000000000001',
      checkedAt: NOW as ControlledActionClearance['checkedAt'],
      route: 'ENHANCED',
      permittedDispositions: [],
      obligations: step.obligations.map((o) => ({
        obligationId: o.obligationId,
        key: o.key,
        status: o.status,
        lifecycle: o.lifecycle,
        compatibleSinceDecisionRevision: o.compatibleSinceDecisionRevision,
      })),
      evaluatedAt: NOW as ControlledActionClearance['evaluatedAt'],
    };
  }

  async applyApprovalOutcome(
    tx: Tx,
    _ctx: TrustedContext,
    req: {
      readonly clearance: ControlledActionClearance;
      readonly stepId: PrefixedId<'stp'>;
      readonly outcome: ApprovalOutcome;
      readonly approvalRecordIds: readonly string[];
    },
  ): Promise<StepTransitionResult> {
    this.applied.push({ stepId: req.stepId, outcome: req.outcome, ids: req.approvalRecordIds });
    const step = this.update(req.stepId, (s) => ({
      state: 'COMPLETED',
      stepRevision: s.stepRevision + 1,
      run: { ...s.run, executionRevision: s.run.executionRevision + 1 },
    }));
    await this.gateway.onStepClosed(tx, step, {
      reason: 'OUTCOME_RESOLVED',
      at: NOW as ControlledActionClearance['checkedAt'],
    });
    return {
      stepId: req.stepId,
      state: 'COMPLETED',
      outcome: req.outcome,
      runState: 'RUNNING',
      revisions: {
        execution: step.run.executionRevision,
        context: 1,
        decision: step.run.decisionRevision,
        obligation: step.run.obligationRevision,
      },
    };
  }

  update(stepId: string, change: (s: HumanStepView) => Partial<HumanStepView>): HumanStepView {
    const step = this.#step(stepId);
    const next = { ...step, ...change(step) };
    this.steps.set(stepId, next);
    return next;
  }
}

export type DecideHarness = ReturnType<typeof createDecideHarness>;

/** The bus with `decideApproval`, a gateway for activation, and the fakes. */
export function createDecideHarness(
  tdb: TestDatabase,
  wired: { readonly evidence?: boolean; readonly runtime?: boolean } = {},
) {
  const ids = new UlidGenerator();
  const clock = new FixedClock(NOW);
  const iam = new EngineIam();
  const evidence = new FakeEvidence();
  const ir = new FakeIrContext();
  ir.roles = [{ key: 'qualityReviewer', mappingKey: 'role-mapping:supplier-quality' }];
  ir.obligations = [
    { id: 'independentQuality', satisfiedBy: { node: 'qualityReview' } },
    { id: 'containment', satisfiedBy: { node: 'collectContainment' } },
  ];
  ir.checkpoints = [{ kind: 'CONTROLLED_APPROVAL', nodes: ['qualityReview'] }];
  const roles = new FakeRoleMappings();
  const events = buildEventRegistry([CommandRejected, ...WORK_EVENTS]);
  const outbox = new KernelOutboxWriter({ ids, events });
  const repos = createWorkRepos(clock);
  const gateway = new WorkHumanTaskGateway({ clock, ids, outbox, iam, ir, roles }, repos);
  const runtime = new FakeRuntime(gateway, ids);
  const registry = registerWorkCommands(new CommandRegistry(), {
    clock,
    iam,
    ir,
    ...(wired.runtime === false ? {} : { runtime }),
    ...(wired.evidence === false ? {} : { evidence }),
  }).seal();
  const payloads = new AuditPayloadRegistry();
  const bus = new CommandBus({
    registry,
    db: tdb.db,
    flags: new FakeFlagReader(),
    authz: iam,
    locks: new AggregateLockRegistry(),
    audit: new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true }),
    outbox,
    events,
    jobs: new KernelJobScheduler({ tasks: new TaskRegistry().seal(), ids }),
    clock,
    ids,
    pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
    hooks: {},
  });
  let keys = 0;

  const ctxOf = (accountId: string, principal?: TrustedContext['principal']) =>
    trustedContext({
      tenantId: TENANT_ID,
      principal: principal ?? { type: 'USER', accountId },
      correlationId: ids.next('cor'),
      receivedAt: NOW as TrustedContext['receivedAt'],
    });

  return {
    ids,
    iam,
    evidence,
    ir,
    roles,
    repos,
    gateway,
    runtime,
    ctxOf,
    /** A new approval step on `qualityReview`, activated through the gateway. */
    async openStep(overrides: Partial<HumanStepView> = {}): Promise<HumanStepView> {
      const step = approvalStep({
        tenantId: TENANT_ID,
        runId: ids.next('run'),
        stepId: ids.next('stp'),
        ...overrides,
      });
      runtime.steps.set(step.stepId, step);
      await tdb.db.withTenantTx(ctxOf('activation'), {}, (tx) => gateway.onStepActivated(tx, step));
      return step;
    },
    /** Dispatches `decideApproval`; `key` reuses an idempotency key. */
    decide(
      actor: string,
      payload: Record<string, unknown>,
      opts: { readonly key?: string; readonly principal?: TrustedContext['principal'] } = {},
    ): Promise<CommandOutcome> {
      keys += 1;
      const envelope: CommandEnvelope = {
        command: 'decideApproval',
        schemaVersion: '1',
        commandId: ids.next('cor').slice(4),
        idempotencyKey: opts.key ?? `decide-key-${String(keys).padStart(6, '0')}`,
        payload,
      };
      return bus.dispatch(ctxOf(actor, opts.principal), envelope);
    },
  };
}

/** The payload of a decision against `step`'s current revisions. */
export function decisionPayload(
  step: HumanStepView,
  outcome: ApprovalOutcome = 'APPROVE',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    stepId: step.stepId,
    outcome,
    expected: {
      stepRevision: step.stepRevision,
      decisionRevision: step.run.decisionRevision,
      obligationRevision: step.run.obligationRevision,
    },
    ...extra,
  };
}
