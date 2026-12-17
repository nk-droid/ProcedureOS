import {
  CommandRejected,
  QUALIFICATION_EVENTS,
  buildEventRegistry,
  sha256Canonical,
} from '@procedureos/contracts';
import type {
  CommandEnvelope,
  ConditionHandoff,
  ControlledActionClearance,
  ControlledActionRequest,
  DispositionCheck,
  ErrorCode,
  ExecutionScopeDimension,
  Instant,
  ObligationLifecycle,
  ObligationStatus,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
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
} from '@procedureos/kernel';
import type { CommandOutcome } from '@procedureos/kernel';
import {
  FakeAuthorizationService,
  FakeFlagReader,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { manufacturingQualificationEngine } from '../../../src/composition/industry.js';
import { qualificationGateway } from '../../../src/composition/qualification.js';
import { registerQualificationCommands } from '../../../src/modules/qualification/index.js';
import type {
  ExecutionQualificationScope,
  QualificationModuleDeps,
  RecordedApproval,
} from '../../../src/modules/qualification/index.js';
import { migrationsThrough, provisionTenant } from './procedure-db.js';
import { ACCOUNTS, ids, plusDays, sha } from './qualification.js';
import { referenceIR } from './qualification-ir.js';

/*
 * `recordQualificationDecision` over the kernel command bus and a migrated database, with fakes of
 * the ports other subsystems own: S10's runtime control and prerequisite reader (the completion
 * asks the real `QualificationGateway`), S11 approvals, S12 evidence, the snapshot's scope, the
 * pinned IR and the role lookup. A test shapes one run (`DecisionWorld`) and dispatches decisions.
 */

export const NOW = '2027-01-11T09:00:00.000Z' as Instant;

type WorldObligation = {
  readonly obligationId: `obl_${string}`;
  readonly key: string;
  readonly lifecycle: ObligationLifecycle;
  status: ObligationStatus;
  /** A linked Jira issue's status: S13 never reads it. */
  readonly jiraStatus?: string;
};

/** One run at its qualification decision step, as S10, S11, S12 and S05 would report it. */
export type DecisionWorld = {
  readonly runId: `run_${string}`;
  readonly stepId: `stp_${string}`;
  readonly decisionId: `dec_${string}`;
  readonly checkpointId: `chk_${string}`;
  readonly snapshotId: `css_${string}`;
  readonly procedureVersionId: `pv_${string}`;
  decisionRevision: number;
  obligationRevision: number;
  route: string;
  matchedRuleIds: string[];
  obligations: WorldObligation[];
  approvals: RecordedApproval[];
  scope: ExecutionQualificationScope | null;
  /** What S10's clearance refuses with, if anything (NOT_FOUND, STEP_NOT_ACTIONABLE, ...). */
  runtimeRefusal: ErrorCode | null;
  evidenceExpiry: Instant | null;
};

const DIMENSIONS: readonly ExecutionScopeDimension[] = [
  { dimension: 'supplier', canonicalKind: 'SUPPLIER', canonicalId: 'supplier-1' },
  { dimension: 'supplierSite', canonicalKind: 'SUPPLIER_SITE', canonicalId: 'site-1' },
  { dimension: 'receivingPlant', canonicalKind: 'RECEIVING_PLANT', canonicalId: 'plant-1' },
  { dimension: 'component', canonicalKind: 'COMPONENT_REVISION', canonicalId: 'component-1/C' },
];

const obligation = (
  key: string,
  status: ObligationStatus = 'SATISFIED',
  lifecycle: ObligationLifecycle = 'EXECUTION_GATE',
): WorldObligation => ({ obligationId: ids.next('obl'), key, lifecycle, status });

const approval = (roleKey: string, approverAccountId: string): RecordedApproval => ({
  approvalId: ids.next('apr'),
  roleKey,
  approverAccountId,
  decidedAt: plusDays(NOW, -1),
});

function baseWorld(): Omit<
  DecisionWorld,
  'route' | 'matchedRuleIds' | 'obligations' | 'approvals' | 'evidenceExpiry'
> {
  return {
    runId: ids.next('run'),
    stepId: ids.next('stp'),
    decisionId: ids.next('dec'),
    checkpointId: ids.next('chk'),
    snapshotId: ids.next('css'),
    procedureVersionId: ids.next('pv'),
    decisionRevision: 1,
    obligationRevision: 1,
    scope: {
      scopeVersionId: ids.next('qsc'),
      scopeHash: sha(21),
      dimensions: DIMENSIONS,
      resolution: 'RESOLVED',
      contextState: 'COMPLETE',
      findingKeys: [],
    },
    runtimeRefusal: null,
  };
}

/** F-NORMAL: verified ordinary context, the STANDARD route, gates met. */
export function normalWorld(): DecisionWorld {
  return {
    ...baseWorld(),
    route: 'STANDARD',
    matchedRuleIds: ['verifiedOrdinaryContext'],
    obligations: [obligation('financeApproval'), obligation('supplierIdentity')],
    approvals: [approval('financeApprover', ACCOUNTS.financeApprover)],
    evidenceExpiry: plusDays(NOW, 365),
  };
}

/** F-ADVERSE: an open finding triggered ENHANCED inspection; every restricted-route gate met. */
export function adverseWorld(): DecisionWorld {
  const base = baseWorld();
  return {
    ...base,
    scope: base.scope === null ? null : { ...base.scope, findingKeys: ['finding-open-1'] },
    route: 'ENHANCED',
    matchedRuleIds: ['applicableQualityRisk'],
    obligations: [
      obligation('complianceReview'),
      { ...obligation('containment'), jiraStatus: 'Done' },
      obligation('effectivenessFollowUp', 'ACTIVE', 'QUALIFICATION_CONDITION'),
      obligation('financeApproval'),
      obligation('independentQuality'),
      obligation('restrictedDisposition'),
      obligation('supplierIdentity'),
    ],
    approvals: [
      approval('financeApprover', ACCOUNTS.financeApprover),
      approval('qualityReviewer', ACCOUNTS.qualityReviewer),
      approval('complianceReviewer', ACCOUNTS.complianceReviewer),
      approval('controlOwner', ACCOUNTS.decider),
    ],
    evidenceExpiry: null,
  };
}

export type RecordedCompletion = {
  readonly qualificationRecordId: string;
  readonly check: DispositionCheck;
};

export type QualificationHarness = {
  readonly tdb: TestDatabase;
  readonly authz: FakeAuthorizationService;
  readonly completions: RecordedCompletion[];
  /** Checkpoints the decision ran before its clearance (`QUALIFICATION_DECISION`). */
  readonly checkpointRuns: string[];
  readonly handoffs: { obligationId: string; handoff: ConditionHandoff }[];
  /** The scope each completion carried from S13 (`null` when it named none). */
  readonly scopes: ({ scopeVersionId: string; scopeHash: string } | null)[];
  /** The accounts holding the quality-owner role mapping. */
  readonly qualityOwners: Set<string>;
  world: DecisionWorld;
  provisionTenant(cloudId: string): Promise<TenantId>;
  context(tenantId: TenantId, accountId?: string): TrustedContext;
  decide(
    ctx: TrustedContext,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<CommandOutcome>;
  stop(): Promise<void>;
};

let keys = 0;

export async function startQualificationHarness(): Promise<QualificationHarness> {
  const tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  const clock = new FixedClock(NOW);
  const authz = new FakeAuthorizationService().allow('qualification.decide');
  const payloads = new AuditPayloadRegistry();
  const completions: RecordedCompletion[] = [];
  const checkpointRuns: string[] = [];
  const handoffs: { obligationId: string; handoff: ConditionHandoff }[] = [];
  /** The scope each completion carried from S13 (`null` when it named none). */
  const scopes: ({ scopeVersionId: string; scopeHash: string } | null)[] = [];
  const qualityOwners = new Set<string>([ACCOUNTS.qualityOwner]);
  const gateway = qualificationGateway();

  const harness = { world: normalWorld() };
  const w = () => harness.world;

  const clearanceFor = (req: ControlledActionRequest): ControlledActionClearance => {
    const world = w();
    return {
      clearanceId: `clr-${world.runId}`,
      runId: world.runId,
      stepId: world.stepId,
      action: req.action,
      executionRevision: 5,
      decisionId: world.decisionId,
      decisionRevision: world.decisionRevision,
      obligationRevision: world.obligationRevision,
      checkpointId: world.checkpointId,
      checkedAt: NOW,
      route: world.route,
      permittedDispositions: ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS'],
      obligations: world.obligations.map((o) => ({
        obligationId: o.obligationId,
        key: o.key,
        status: o.status,
        lifecycle: o.lifecycle,
        compatibleSinceDecisionRevision: 1,
      })),
      ...(world.scope?.scopeVersionId === null || world.scope?.scopeVersionId === undefined
        ? {}
        : {
            scope: { scopeVersionId: world.scope.scopeVersionId, scopeHash: world.scope.scopeHash },
          }),
      authorityMode: 'INTERNAL_RECORD',
      evaluatedAt: NOW,
    };
  };

  const deps: QualificationModuleDeps = {
    engine: manufacturingQualificationEngine,
    runtime: {
      control: {
        // The `qualification_decision` checkpoint: recorded, and reaffirms the world's decision.
        runCheckpoint(_ctx, req) {
          checkpointRuns.push(req.kind);
          const world = w();
          return Promise.resolve({
            checkpointId: 'chk_01HZZZZZZZZZZZZZZZZZZZZZZZ',
            outcome: 'REAFFIRMED',
            decisionRevision: world.decisionRevision,
            obligationRevision: world.obligationRevision,
            freshnessOk: true,
            coverageOk: true,
            blockCodes: [],
          });
        },
        assertControlledAction(_tx, _ctx, req) {
          const world = w();
          if (req.runId !== world.runId) {
            return Promise.reject(new DomainRejection('NOT_FOUND', { reason: 'RUN_NOT_FOUND' }));
          }
          if (world.runtimeRefusal !== null) {
            return Promise.reject(
              new DomainRejection(world.runtimeRefusal, { reason: 'FAKE_RUNTIME_REFUSAL' }),
            );
          }
          if (req.expected.decisionRevision !== world.decisionRevision) {
            return Promise.reject(
              new DomainRejection('DECISION_SUPERSEDED', { reason: 'DECISION_REVISION_CHANGED' }),
            );
          }
          return Promise.resolve(clearanceFor(req));
        },
        async completeControlledStep(tx, _ctx, req) {
          const world = w();
          if (req.outcome.kind !== 'QUALIFICATION_DECISION') throw new Error('unexpected outcome');
          const clearance = req.clearance;
          // As S10: the run's pinned scope, else the one S13 derived from the snapshot.
          const scope = clearance.scope ?? req.outcome.scope;
          scopes.push(req.outcome.scope ?? null);
          const check = await gateway.validateDispositionRequest(tx, {
            runId: clearance.runId,
            stepId: req.stepId,
            qualificationRecordId: req.outcome.qualificationRecordId,
            decisionId: clearance.decisionId,
            decisionRevision: clearance.decisionRevision,
            obligationRevision: clearance.obligationRevision,
            executionRevision: clearance.executionRevision,
            scopeVersionId: scope?.scopeVersionId ?? '',
            scopeHash: scope?.scopeHash ?? '',
            route: clearance.route,
            permittedDispositions: clearance.permittedDispositions,
            requestedDisposition: req.outcome.disposition,
            executionGateObligationIds: clearance.obligations
              .filter((o) => o.lifecycle === 'EXECUTION_GATE')
              .map((o) => o.obligationId),
            holdsChecked: { at: NOW, activeHoldIds: [] },
            principal: { type: 'USER', accountId: ACCOUNTS.decider },
            at: NOW,
          });
          completions.push({ qualificationRecordId: req.outcome.qualificationRecordId, check });
          if (!check.allowed) {
            throw new DomainRejection(check.code ?? 'DISPOSITION_NOT_PERMITTED', {
              reason: 'GATEWAY_DENIED',
            });
          }
          return {
            stepId: req.stepId,
            state: 'COMPLETED',
            runState: 'RUNNING',
            revisions: {
              execution: 6,
              context: 1,
              decision: world.decisionRevision,
              obligation: world.obligationRevision,
            },
          };
        },
      },
      conditions: {
        recordConditionHandoff(_tx, req) {
          handoffs.push({ obligationId: req.obligationId, handoff: req.handoff });
          return Promise.resolve();
        },
      },
    },
    prerequisites: {
      prerequisites() {
        const missing = w()
          .obligations.filter(
            (o) =>
              o.lifecycle === 'EXECUTION_GATE' && o.status !== 'SATISFIED' && o.status !== 'WAIVED',
          )
          .map((o) => o.key)
          .sort();
        return Promise.resolve({ satisfied: missing.length === 0, missingObligationKeys: missing });
      },
    },
    decisions: {
      pinnedVersion(_tx, runId) {
        return Promise.resolve(runId === w().runId ? w().procedureVersionId : null);
      },
      decision(_tx, decisionId) {
        const world = w();
        return Promise.resolve(
          decisionId !== world.decisionId
            ? null
            : {
                decisionId,
                decisionRevision: world.decisionRevision,
                obligationRevision: world.obligationRevision,
                procedureVersionId: world.procedureVersionId,
                snapshotId: world.snapshotId,
                matchedRuleIds: world.matchedRuleIds,
                evaluationTime: plusDays(NOW, -1),
                dataOrigin: 'SYNTHETIC' as const,
              },
        );
      },
    },
    scopes: {
      scopeOf: () => Promise.resolve(w().scope),
    },
    procedures: {
      canonicalIr: (_tx, procedureVersionId) =>
        Promise.resolve(procedureVersionId === w().procedureVersionId ? referenceIR() : null),
    },
    approvals: { approvalsOf: () => Promise.resolve(w().approvals) },
    roles: {
      hasRoleMapping: (_ctx, accountId) => Promise.resolve(qualityOwners.has(accountId)),
    },
    evidence: {
      bundleOf: () =>
        Promise.resolve({
          bundleHash: sha256Canonical({ evidence: w().runId }),
          assessmentIds: [],
          earliestExpiry: w().evidenceExpiry,
        }),
    },
  };

  const registry = registerQualificationCommands(new CommandRegistry(), {
    ...deps,
    payloads,
  }).seal();
  const events = buildEventRegistry([CommandRejected, ...QUALIFICATION_EVENTS]);
  const audit = new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true });
  const commands = new CommandBus({
    registry,
    // `tdb.reset()` replaces the pool; resolve it per transaction.
    db: { withTenantTx: (ctx, options, fn) => tdb.db.withTenantTx(ctx, options, fn) },
    flags: new FakeFlagReader(),
    authz,
    locks: new AggregateLockRegistry(),
    audit,
    outbox: new KernelOutboxWriter({ ids, events }),
    events,
    jobs: new KernelJobScheduler({ tasks: new TaskRegistry().seal(), ids }),
    clock,
    ids,
    pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
    hooks: {},
  });

  return Object.assign(harness, {
    tdb,
    authz,
    completions,
    checkpointRuns,
    handoffs,
    scopes,
    qualityOwners,
    provisionTenant: (cloudId: string) => provisionTenant(tdb.postgres, cloudId),
    context: (tenantId: TenantId, accountId: string = ACCOUNTS.decider) =>
      trustedContext({
        tenantId,
        principal: { type: 'USER', accountId },
        correlationId: ids.next('cor'),
        receivedAt: NOW,
      }),
    decide(ctx: TrustedContext, payload: Record<string, unknown>, idempotencyKey?: string) {
      keys += 1;
      const envelope: CommandEnvelope = {
        command: 'recordQualificationDecision',
        schemaVersion: '1',
        commandId: ids.next('cor').slice(4),
        idempotencyKey: idempotencyKey ?? `qualification-key-${String(keys).padStart(6, '0')}`,
        payload,
      };
      return commands.dispatch(ctx, envelope);
    },
    stop: () => tdb.stop(),
  });
}

/** The payload the control owner sends for the world's decision step. */
export function decisionPayload(
  world: DecisionWorld,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const restricted = world.route === 'ENHANCED';
  return {
    runId: world.runId,
    stepId: world.stepId,
    ...(world.scope?.scopeVersionId === null
      ? {}
      : { scopeVersionId: world.scope?.scopeVersionId ?? ids.next('qsc') }),
    expectedDecisionRevision: world.decisionRevision,
    expectedObligationRevision: world.obligationRevision,
    requestedDisposition: restricted ? 'QUALIFIED_WITH_RESTRICTIONS' : 'QUALIFIED',
    rationale: 'Synthetic rationale recorded by the control owner for the test run.',
    ...(restricted
      ? {
          restrictionInputs: {
            namedQualityOwnerAccountId: ACCOUNTS.qualityOwner,
            receivingInspectionPlanRef: 'inspection-plan:receiving-enhanced',
          },
          conditionFollowUps: [
            { obligationKey: 'effectivenessFollowUp', capaLinkId: ids.next('cap') },
          ],
        }
      : {}),
    ...overrides,
  };
}
