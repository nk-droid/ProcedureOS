import type {
  ContextSnapshot,
  DecisionRecordReader,
  DispositionContextState,
  FactState,
  PrefixedId,
  QualificationGateway,
  QualificationPublicationDiagnostic,
  RuntimeControlService,
  RuntimeObligationReader,
  ScopeResolutionStatus,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { readContextSnapshot } from '../modules/context/index.js';
import { QualificationGatewayService } from '../modules/qualification/index.js';
import type {
  ExecutionQualificationScope,
  QualificationDecisionSource,
  QualificationEvidenceSource,
  QualificationModuleDeps,
  QualificationRunFacts,
} from '../modules/qualification/index.js';
import type { PublishedArtifact } from '../modules/procedure/index.js';
import type {
  RuntimeDecisionRepository,
  RuntimeStateRepository,
} from '../modules/runtime/index.js';
import type { RoleMappingResolverPort, WorkRepos } from '../modules/work/index.js';
import { manufacturingQualificationEngine } from './industry.js';

/**
 * Qualification wiring (S13). `qualificationGateway()` is the `QualificationGateway` S10's
 * runtime composition passes to the decision step (IF-35).
 */
export function qualificationGateway(): QualificationGateway {
  return new QualificationGatewayService(manufacturingQualificationEngine);
}

/** S13's decision reader over S10's `DecisionRecordReader` (IF-18), for when S10 is composed. */
export function qualificationDecisionSource(
  reader: Pick<DecisionRecordReader, 'getDecision' | 'listDecisions'>,
): QualificationDecisionSource {
  return {
    async pinnedVersion(tx, runId) {
      const decisions = await reader.listDecisions(tx, runId as `run_${string}`);
      return decisions[0]?.procedureVersionId ?? null;
    },
    async decision(tx, decisionId) {
      const record = await reader.getDecision(tx, decisionId as `dec_${string}`);
      if (record === null) return null;
      return {
        decisionId: record.decisionId,
        decisionRevision: record.decisionRevision,
        obligationRevision: record.obligationRevision,
        procedureVersionId: record.procedureVersionId,
        snapshotId: record.snapshotId,
        matchedRuleIds: record.matchedRuleIds,
        evaluationTime: record.evaluationTime,
        dataOrigin: record.dataOrigin,
      };
    },
  };
}

/**
 * BND-001 publication check (T13-023, S13-AC-034) for S06/S09 publication validation: a
 * qualification procedure without `decisionAuthority`, or with external authority while it is
 * disabled, is an `ERROR` that blocks publishing. S09's publish flow has no extension point for it
 * yet; its composition calls this once one lands.
 */
export function qualificationPublicationCheck(
  ir: unknown,
  options: { readonly externalAuthorityEnabled: boolean },
): readonly QualificationPublicationDiagnostic[] {
  return manufacturingQualificationEngine.publicationCheck(ir, options);
}

/** What S13's ports are built on (composeExecution's bind step). */
export type QualificationPortDeps = {
  readonly runtime: {
    readonly control: Pick<
      RuntimeControlService,
      'assertControlledAction' | 'completeControlledStep'
    >;
    readonly obligations: RuntimeObligationReader;
    readonly repo: Pick<RuntimeStateRepository, 'findState'>;
    readonly decisions: Pick<RuntimeDecisionRepository, 'decisionFacts'>;
  };
  /** S09 IF-25: the pinned artifact of a version, in the caller's tenant transaction. */
  readonly artifacts: {
    pinnedArtifact(tx: Tx, versionId: PrefixedId<'pv'>): Promise<PublishedArtifact>;
  };
  /** S11's approval records. */
  readonly approvals: Pick<WorkRepos['approvals'], 'forRun'>;
  /** S03's role mappings, with groups expanded. */
  readonly roleMappings: RoleMappingResolverPort;
  /** S12's accepted evidence bundle. */
  readonly evidence: QualificationEvidenceSource;
  /** S10's run facts, the resource `qualification.decide` is checked against. */
  readonly runs: QualificationRunFacts;
};

const CONTEXT_STATES: Record<FactState, DispositionContextState> = {
  known: 'COMPLETE',
  unknown: 'INCOMPLETE',
  stale: 'STALE',
  conflict: 'CONFLICT',
};

/** The snapshot's scope as S13 reads it (PRG-DEC-02): dimensions, resolution, findings. */
function scopeOfSnapshot(
  scopeVersionId: string | null,
  snapshot: ContextSnapshot,
): ExecutionQualificationScope {
  const kinds = new Map(
    snapshot.scope.ref.dimensions.map((d) => [d.dimension, d.canonicalKind] as const),
  );
  const dims = snapshot.scope.resolution.dimensions;
  const resolution: ScopeResolutionStatus = snapshot.scope.resolution.resolved
    ? 'RESOLVED'
    : dims.some((d) => d.state === 'AMBIGUOUS' || d.state === 'CONFLICT')
      ? 'AMBIGUOUS'
      : 'UNRESOLVED';
  const findingKeys = new Set<string>();
  for (const fact of Object.values(snapshot.facts)) {
    for (const field of Object.values(fact.fields)) {
      for (const inclusion of field.inclusion) {
        if (inclusion.outcome === 'APPLICABLE') findingKeys.add(inclusion.objectKey);
      }
    }
  }
  return {
    scopeVersionId,
    scopeHash: snapshot.scope.hash,
    dimensions: dims.flatMap((d) => {
      const canonicalKind = kinds.get(d.dimension);
      return d.canonicalId === null || canonicalKind === undefined
        ? []
        : [{ dimension: d.dimension, canonicalKind, canonicalId: d.canonicalId }];
    }),
    resolution,
    contextState: CONTEXT_STATES[snapshot.state],
    findingKeys: [...findingKeys].sort(),
  };
}

type IrApprovalNode = {
  readonly id?: unknown;
  readonly config?: { readonly approverRole?: unknown };
};

/** Approval node id → approver role key, from the pinned IR. */
function approverRoles(ir: unknown): Map<string, string> {
  const nodes = (ir as { nodes?: readonly IrApprovalNode[] } | null)?.nodes ?? [];
  const roles = new Map<string, string>();
  for (const node of nodes) {
    const role = node.config?.approverRole;
    if (typeof node.id === 'string' && typeof role === 'string') roles.set(node.id, role);
  }
  return roles;
}

/**
 * S13's ports over S10, S09, S11, S03 and S12 (T13-018, SEQ-07). Every read runs in the command's
 * transaction; the run's tenant comes from its header, so tx-only ports stay tenant-bound. The
 * qualification scope is its decision's context snapshot, under the run's scope version when it pins
 * one; otherwise S13 derives the version when it records the decision (PRG-DEC-02). Condition hand-offs have no S10 owner yet: a restriction that names a follow-up
 * case refuses with `DEPENDENCY_UNAVAILABLE` rather than dropping the condition.
 */
export function qualificationPorts(deps: QualificationPortDeps): QualificationModuleDeps {
  const tenantOf = async (tx: Tx, runId: string): Promise<TenantId | null> =>
    (await deps.runtime.repo.findState(tx, runId as PrefixedId<'run'>))?.header.tenantId ?? null;
  const decisions: QualificationDecisionSource = {
    async pinnedVersion(tx, runId) {
      const loaded = await deps.runtime.repo.findState(tx, runId as PrefixedId<'run'>);
      return loaded?.state.run.procedureVersionId ?? null;
    },
    async decision(tx, decisionId) {
      return deps.runtime.decisions.decisionFacts(tx, null, decisionId);
    },
  };
  return {
    engine: manufacturingQualificationEngine,
    runs: deps.runs,
    runtime: {
      control: deps.runtime.control,
      conditions: {
        recordConditionHandoff: () =>
          Promise.reject(
            new DomainRejection('DEPENDENCY_UNAVAILABLE', {
              reason: 'CONDITION_HANDOFF_UNAVAILABLE',
            }),
          ),
      },
    },
    prerequisites: {
      async prerequisites(tx, req) {
        const report = await deps.runtime.obligations.getRunObligations(
          tx,
          req.runId as PrefixedId<'run'>,
        );
        if (report === null) return { satisfied: false, missingObligationKeys: [] };
        const missing = report.missingForQualification.map((o) => o.key);
        return { satisfied: missing.length === 0, missingObligationKeys: missing };
      },
    },
    decisions,
    scopes: {
      async scopeOf(tx, req) {
        const loaded = await deps.runtime.repo.findState(tx, req.runId as PrefixedId<'run'>);
        if (loaded === null || req.snapshotId === null) return null;
        const stored = await readContextSnapshot(tx, loaded.header.tenantId, req.snapshotId);
        return stored === null
          ? null
          : scopeOfSnapshot(loaded.header.qualificationScopeVersionId, stored.snapshot);
      },
    },
    procedures: {
      async canonicalIr(tx, procedureVersionId) {
        try {
          return (await deps.artifacts.pinnedArtifact(tx, procedureVersionId as PrefixedId<'pv'>))
            .ir;
        } catch (error) {
          if (error instanceof DomainRejection && error.code === 'NOT_FOUND') return null;
          throw error;
        }
      },
    },
    approvals: {
      async approvalsOf(tx, runId) {
        const tenantId = await tenantOf(tx, runId);
        if (tenantId === null) return [];
        const records = await deps.approvals.forRun(tx, tenantId, runId);
        if (records.length === 0) return [];
        const version = await decisions.pinnedVersion(tx, runId);
        const roles =
          version === null
            ? new Map<string, string>()
            : approverRoles(
                (await deps.artifacts.pinnedArtifact(tx, version as PrefixedId<'pv'>)).ir,
              );
        const withdrawn = new Set(
          records.flatMap((r) => (r.recordKind === 'WITHDRAWAL' ? [r.withdrawsApprovalId] : [])),
        );
        return records.flatMap((r) => {
          const roleKey = roles.get(r.nodeId);
          return r.recordKind !== 'DECISION' ||
            r.outcome !== 'APPROVE' ||
            withdrawn.has(r.id) ||
            roleKey === undefined
            ? []
            : [
                {
                  approvalId: r.id,
                  roleKey,
                  approverAccountId: r.actorAccountId,
                  decidedAt: r.decidedAt,
                },
              ];
        });
      },
    },
    roles: {
      async hasRoleMapping(ctx, accountId, mappingKey, at) {
        const resolved = await deps.roleMappings.resolveRoleMapping(ctx, mappingKey, at);
        return resolved.users.some((u) => u.accountId === accountId && u.active);
      },
    },
    evidence: deps.evidence,
  };
}
