import { EXECUTION_TERMINAL_STATES, contextResolutionFor } from '@procedureos/contracts';
import type {
  AuthzFacts,
  CanonicalKind,
  CheckpointKind,
  ExecutionScopeDimensions,
  RuntimeObligationReader,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { readContextSnapshot } from '../modules/context/index.js';
import type { DecisionRecordReader } from '../modules/context/index.js';
import type { AuthzFactsLoader } from '../modules/iam/index.js';
import type {
  RunScopeSource,
  RuntimeDecisionRepository,
  RuntimeQueryRepository,
  RuntimeStateRepository,
} from '../modules/runtime/index.js';

type Trace = Awaited<ReturnType<RuntimeDecisionRepository['traces']>>[number];

const checkpointOf = (trace: Trace): CheckpointKind => {
  if (trace.checkpointKind === null) return 'RUN_START';
  const resolution = contextResolutionFor(trace.checkpointKind);
  return resolution.purpose === 'CHECKPOINT' ? resolution.checkpoint : 'RUN_START';
};

/**
 * S10's decision records as S05's explanations read them (IF-18): each obligation a decision
 * activated, with the rule that activated it and the context fact paths that rule read (the
 * `<fact>.<field>` inputs; run inputs are not context facts). Reads run in the caller's tenant
 * transaction; a decision without a context snapshot has nothing to explain and reads as `null`.
 */
export function decisionRecordReader(deps: {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly decisions: Pick<RuntimeDecisionRepository, 'traces'>;
  readonly obligations: RuntimeObligationReader;
  readonly repo: Pick<RuntimeStateRepository, 'findState'>;
}): DecisionRecordReader {
  const inTenant = <T>(ctx: TrustedContext, fn: (tx: Tx) => Promise<T>, tx?: Tx) =>
    tx === undefined ? deps.db.withTenantTx(ctx, {}, fn) : fn(tx);
  return {
    getDecision: (ctx, decisionId, open) =>
      inTenant(
        ctx,
        async (tx) => {
          const [trace] = await deps.decisions.traces(tx, { decisionId });
          if (trace?.snapshotId === undefined || trace.snapshotId === null) return null;
          const report = await deps.obligations.getRunObligations(tx, trace.runId);
          const byKey = new Map((report?.obligations ?? []).map((o) => [o.key, o]));
          return {
            decisionId,
            runId: trace.runId,
            subject: { kind: 'EXECUTION' as const, id: trace.runId },
            snapshotId: trace.snapshotId,
            chains: trace.activatedObligations.map((activated) => {
              const current = byKey.get(activated.key);
              const ruleId = activated.ruleId ?? activated.key;
              return {
                obligation: {
                  obligationId: current?.obligationId ?? activated.key,
                  revision: trace.obligationRevision,
                  requiredActionKey: activated.key,
                  responsibleRole: current?.approvalRoleKey ?? current?.nodeId ?? '',
                  status: current?.status ?? 'ACTIVE',
                },
                rule: { ruleId, ruleVersion: trace.ruleVersions[ruleId] ?? '1' },
                factPaths: activated.supportingFacts.inputNames.filter(
                  (name) => !name.startsWith('inputs.'),
                ),
              };
            }),
          };
        },
        open,
      ),
    getRunContextStatus: (ctx, runIds) =>
      inTenant(ctx, async (tx) => {
        const statuses = [];
        for (const runId of runIds) {
          const loaded = await deps.repo.findState(tx, runId);
          if (loaded === null) continue;
          const traces = await deps.decisions.traces(tx, { runId });
          const latest = traces.at(-1);
          const { run } = loaded.state;
          statuses.push({
            runId,
            terminal: (EXECUTION_TERMINAL_STATES as readonly string[]).includes(run.state),
            currentSnapshotIds:
              latest?.snapshotId === undefined || latest.snapshotId === null
                ? []
                : [latest.snapshotId],
            ...(latest === undefined ? {} : { lastCheckpointAt: latest.evaluationTime }),
            dataOrigin: run.dataOrigin,
          });
        }
        return statuses;
      }),
    listRunDecisions: (ctx, runId) =>
      inTenant(ctx, async (tx) =>
        (await deps.decisions.traces(tx, { runId })).flatMap((trace) =>
          trace.snapshotId === null
            ? []
            : [
                {
                  decisionId: trace.decisionId,
                  checkpoint: checkpointOf(trace),
                  snapshotId: trace.snapshotId,
                },
              ],
        ),
      ),
  };
}

/**
 * S10's EXECUTION facts for S03's evaluator (IF-28): the run's requester, initiator and owners,
 * so a PARTICIPATING grant can be judged when a caller passes no facts (explanations, IF-09).
 */
export function executionFactsLoader(
  reads: Pick<RuntimeQueryRepository, 'executionFacts'>,
): AuthzFactsLoader {
  const runs = executionAuthzFacts(reads);
  return {
    module: 'runtime',
    kinds: ['EXECUTION'],
    async load(tx, ctx, refs) {
      const facts = new Map<string, AuthzFacts>();
      for (const ref of refs) {
        const loaded = await runs.authzFacts(tx, ctx, ref.id);
        if (loaded !== null) facts.set(ref.id, loaded);
      }
      return facts;
    },
  };
}

/** A run's EXECUTION facts as S10 loads them (S10-DR-101), e.g. for S15's issue links. */
export function executionAuthzFacts(reads: Pick<RuntimeQueryRepository, 'executionFacts'>): {
  authzFacts(tx: Tx, ctx: TrustedContext, runId: string): Promise<AuthzFacts | null>;
} {
  return {
    async authzFacts(tx, ctx, runId) {
      const execution = await reads.executionFacts(tx, ctx.tenantId, runId);
      return execution === null
        ? null
        : { kind: 'EXECUTION', execution, loadedAt: ctx.receivedAt, loadedBy: 'runtime' };
    },
  };
}

const SCOPE_FIELDS: Partial<Record<CanonicalKind, keyof ExecutionScopeDimensions>> = {
  SUPPLIER: 'supplierId',
  SUPPLIER_SITE: 'supplierSiteId',
  RECEIVING_PLANT: 'receivingPlantId',
  COMPONENT: 'componentId',
  COMPONENT_REVISION: 'componentRevision',
};

/**
 * The run's scope for `getExecution` (the issue panel's scope chip): the dimensions the decision's
 * context snapshot was resolved for (S05). A revision reads `<component>/<rev>` there; the view
 * shows the revision alone. A dimension the snapshot does not carry stays absent.
 */
export function snapshotScopes(): RunScopeSource {
  return {
    async scopeOf(tx, tenantId, snapshotId) {
      const stored = await readContextSnapshot(tx, tenantId, snapshotId);
      if (stored === null) return null;
      const out: Record<string, string> = {};
      for (const { canonicalKind, canonicalId } of stored.snapshot.scope.ref.dimensions) {
        const field = SCOPE_FIELDS[canonicalKind];
        if (field === undefined || out[field] !== undefined) continue;
        out[field] =
          field === 'componentRevision'
            ? canonicalId.slice(canonicalId.lastIndexOf('/') + 1)
            : canonicalId;
      }
      return Object.keys(out).length === 0 ? null : out;
    },
  };
}
