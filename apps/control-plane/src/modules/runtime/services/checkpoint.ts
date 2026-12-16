import type {
  BlockReasonCode,
  CheckpointResult,
  Clock,
  ContextSnapshot,
  IdGenerator,
  PrefixedId,
  RuntimeCheckpointKind,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelError } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import {
  CONTEXT_BLOCK_CODES,
  PDL_EVALUATOR,
  assessFreshness,
  blockReason,
  decisionApplication,
  decisionRecord,
  evaluateDecision,
  isTerminalExecutionState,
} from '@procedureos/runtime-core';
import { plainOf } from '@procedureos/runtime-core';
import type { DecisionSnapshot, ExecState, RunInputValues } from '@procedureos/runtime-core';
import type { RuntimeDecisionRepository } from '../repo/decision-repository.js';
import type { LoadedRun, RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeEngine } from './engine.js';
import type { PinnedIr, RuntimeIrCache } from './ir-cache.js';

/** What the run asks S05 to resolve (IF-15); composition maps it onto the context resolver. */
export type RunContextRequest = {
  readonly runId: PrefixedId<'run'>;
  /** The pinned version, whose qualification scope bindings name the inputs below. */
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly contractRef: string;
  readonly kind: RuntimeCheckpointKind;
  readonly linkedIssueId: string | null;
  readonly qualificationScopeVersionId: string | null;
  readonly scopeHash: string | null;
  readonly dataOrigin: 'LIVE' | 'SYNTHETIC';
  /** The run's inputs as plain JSON, by declared name: the scope dimensions are bound to them. */
  readonly inputs: Readonly<Record<string, unknown>>;
};

/** The run's inputs as plain JSON, by name. */
function plainInputs(state: ExecState): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(runInputs(state)).map(([name, value]) => [
      name,
      value === null ? null : plainOf(value),
    ]),
  );
}

/** S05 context resolution as the invoking principal (IF-15); opens its own transactions. */
export type RuntimeContextPort = {
  resolveForRun(ctx: TrustedContext, req: RunContextRequest): Promise<ContextSnapshot>;
};

export type Resolution =
  | { readonly ok: true; readonly snapshot: ContextSnapshot | null }
  | { readonly ok: false; readonly reason: 'TIMEOUT' | 'FAILED' | 'UNAVAILABLE' };

export type CheckpointRequest = {
  readonly kind: RuntimeCheckpointKind;
  readonly stepId?: PrefixedId<'stp'>;
  readonly causationId: string;
};

export type CheckpointServiceDeps = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly repo: RuntimeStateRepository;
  readonly decisions: RuntimeDecisionRepository;
  readonly irs: RuntimeIrCache;
  readonly engine: RuntimeEngine;
  /** `null` until S05 is composed: a run with a context contract then blocks (fail closed). */
  readonly context: RuntimeContextPort | null;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  /** Resolution budget per checkpoint (S10-DR-007); default 8 s. */
  readonly timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 8000;

function runInputs(state: ExecState): RunInputValues {
  const values: Record<string, ExecState['variables'][string]['value']> = {};
  for (const variable of Object.values(state.variables)) {
    if (variable.source === 'INPUT' && variable.key.startsWith('inputs.')) {
      values[variable.key.slice('inputs.'.length)] = variable.value;
    }
  }
  return values;
}

const evaluationPrincipal = (ctx: TrustedContext) => ({
  type: ctx.principal.type,
  ...('accountId' in ctx.principal ? { accountId: ctx.principal.accountId } : {}),
  accessContext:
    ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER'
      ? ('INVOKING_USER' as const)
      : ('APP_SERVICE_PRINCIPAL' as const),
  policyVersionId: null,
});

/**
 * Checkpoints (T10-019, design §5.5.5): resolve context as the invoking principal, then, with the
 * run locked, record the checkpoint and either reaffirm the current decision (same material
 * inputs) or record and apply a new one (`DecisionSuperseded` when it replaces one). A failed or
 * timed-out resolution records `RESOLUTION_FAILED` and blocks a run that has no decision yet
 * (`CONTEXT_INCOMPLETE`, S10-DR-007). Rows record sources, tolerance and `externalLock: NONE`.
 */
export class CheckpointService {
  readonly #deps: CheckpointServiceDeps;

  constructor(deps: CheckpointServiceDeps) {
    this.#deps = deps;
  }

  /** Phase 2: S05 resolution, outside any runtime lock, within the time budget. */
  async resolve(
    ctx: TrustedContext,
    loaded: LoadedRun,
    kind: RuntimeCheckpointKind,
  ): Promise<Resolution> {
    const { header, state } = loaded;
    if (header.contextContractRef === null) return { ok: true, snapshot: null };
    const port = this.#deps.context;
    if (port === null) return { ok: false, reason: 'UNAVAILABLE' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'TIMEOUT'>((resolve) => {
      timer = setTimeout(() => {
        resolve('TIMEOUT');
      }, this.#deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([
        port.resolveForRun(ctx, {
          runId: state.run.runId,
          procedureVersionId: state.run.procedureVersionId,
          contractRef: header.contextContractRef,
          kind,
          linkedIssueId: header.linkedIssueId ?? null,
          qualificationScopeVersionId: header.qualificationScopeVersionId,
          scopeHash: header.scopeHash,
          dataOrigin: state.run.dataOrigin,
          inputs: plainInputs(state),
        }),
        timeout,
      ]);
      return outcome === 'TIMEOUT'
        ? { ok: false, reason: 'TIMEOUT' }
        : { ok: true, snapshot: outcome };
    } catch {
      return { ok: false, reason: 'FAILED' };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Phase 3: with the run locked in `tx`, record the checkpoint and apply its outcome. */
  async commit(
    tx: Tx,
    ctx: TrustedContext,
    loaded: LoadedRun,
    pinned: PinnedIr,
    req: CheckpointRequest,
    resolution: Resolution,
  ): Promise<{ readonly result: CheckpointResult; readonly loaded: LoadedRun }> {
    const { decisions, engine, ids, clock } = this.#deps;
    const { header, state } = loaded;
    const { run } = state;
    const now = clock.now();
    const checkpointId = ids.next('chk');
    const base = {
      checkpointId,
      runId: run.runId,
      kind: req.kind,
      stepId: req.stepId ?? null,
      controlledAction: null,
      causationId: req.causationId,
      contractRef: header.contextContractRef,
      principal: evaluationPrincipal(ctx),
      dataOrigin: run.dataOrigin,
      priorDecisionId: run.currentDecisionId,
    };
    const result = (
      outcome: CheckpointResult['outcome'],
      after: LoadedRun,
      blockCodes: readonly BlockReasonCode[],
      fresh: boolean,
      covered: boolean,
    ): { result: CheckpointResult; loaded: LoadedRun } => ({
      result: {
        checkpointId,
        outcome,
        ...(after.state.run.currentDecisionId === null
          ? {}
          : { decisionId: after.state.run.currentDecisionId }),
        decisionRevision: after.state.run.revisions.decision,
        obligationRevision: after.state.run.revisions.obligation,
        freshnessOk: fresh,
        coverageOk: covered,
        blockCodes: [...blockCodes],
      },
      loaded: after,
    });

    if (isTerminalExecutionState(run.state) || !resolution.ok) {
      const outcome = resolution.ok ? 'NOT_APPLICABLE' : 'RESOLUTION_FAILED';
      const blockCodes: BlockReasonCode[] = resolution.ok ? [] : ['CONTEXT_INCOMPLETE'];
      await decisions.insertCheckpoint(tx, header.tenantId, {
        ...base,
        snapshotId: null,
        snapshotHash: null,
        sources: [],
        checkedAt: now,
        toleranceSeconds: pinned.ir.contextMaxAgeSeconds,
        oldestSourceCheckedAt: null,
        freshnessOk: false,
        coverageOk: false,
        blockCodes,
        outcome,
        resultingDecisionId: run.currentDecisionId,
        resultingDecisionRevision: run.revisions.decision,
        resultingObligationRevision: run.revisions.obligation,
      });
      let after = loaded;
      if (
        !resolution.ok &&
        run.currentDecisionId === null &&
        !isTerminalExecutionState(run.state)
      ) {
        after = await engine.apply(
          tx,
          loaded,
          pinned,
          {
            kind: 'RUN_BLOCKED',
            reasons: [blockReason('CONTEXT_INCOMPLETE')],
          },
          now,
        );
      }
      return result(outcome, after, blockCodes, false, false);
    }

    const snapshot = resolution.snapshot as DecisionSnapshot | null;
    const freshness = assessFreshness(snapshot, pinned.ir, now);
    const sources = (resolution.snapshot?.sources ?? []).map((s) => ({
      sourceKey: s.sourceKey,
      adapterKey: s.adapterRef,
      checkedAt: s.checkedAt,
      coverage: s.coverage,
      accessContext: s.accessContext,
    }));
    const evaluation = evaluateDecision(
      pinned.ir,
      { snapshot, runInputs: runInputs(state), evaluationTime: now },
      PDL_EVALUATOR,
    );
    const current =
      run.currentDecisionId === null
        ? null
        : await decisions.findDecision(tx, header.tenantId, run.currentDecisionId);
    // S10-DR-025: a new decision only when the material inputs, the rules or the artifact differ.
    const reaffirmed =
      evaluation === null ||
      (current !== null &&
        current.materialInputsHash === evaluation.materialInputsHash &&
        current.rulesHash === evaluation.rulesHash &&
        current.artifactHash === run.artifactHash);
    const row = {
      ...base,
      snapshotId: resolution.snapshot?.id ?? null,
      snapshotHash: resolution.snapshot?.hash ?? null,
      sources,
      checkedAt: now,
      toleranceSeconds: freshness.toleranceSeconds,
      oldestSourceCheckedAt: freshness.oldestSourceCheckedAt,
      freshnessOk: freshness.freshnessOk,
      coverageOk: freshness.coverageOk,
      blockCodes: freshness.blockCodes,
    };

    if (reaffirmed) {
      await decisions.insertCheckpoint(tx, header.tenantId, {
        ...row,
        outcome: evaluation === null ? 'NOT_APPLICABLE' : 'REAFFIRMED',
        resultingDecisionId: run.currentDecisionId,
        resultingDecisionRevision: run.revisions.decision,
        resultingObligationRevision: run.revisions.obligation,
      });
      const after = await engine.apply(
        tx,
        loaded,
        pinned,
        { kind: 'RUN_BLOCK_CLEARED', codes: CONTEXT_BLOCK_CODES },
        now,
      );
      return result(
        evaluation === null ? 'NOT_APPLICABLE' : 'REAFFIRMED',
        after,
        freshness.blockCodes,
        freshness.freshnessOk,
        freshness.coverageOk,
      );
    }

    const decisionId = ids.next('dec');
    const after = await engine.apply(
      tx,
      loaded,
      pinned,
      {
        kind: 'APPLY_DECISION',
        decision: decisionApplication(evaluation, decisionId, header.qualificationScopeVersionId),
        checkpointKind: req.kind,
      },
      now,
    );
    const revisions = after.state.run.revisions;
    await decisions.insertDecision(
      tx,
      header.tenantId,
      decisionRecord(evaluation, pinned.ir.rules?.provenance ?? 'ir', {
        decisionId,
        runId: run.runId,
        evaluationKind: 'CONTEXT_RULES',
        checkpointId,
        checkpointAttemptKey: `${req.kind}:${checkpointId}`,
        nodeId: null,
        executionRevision: revisions.execution,
        decisionRevision: revisions.decision,
        obligationRevision: revisions.obligation,
        supersedesDecisionId: run.currentDecisionId,
        procedureVersionId: run.procedureVersionId,
        artifactHash: run.artifactHash,
        contextContractRef: header.contextContractRef,
        snapshotHash: resolution.snapshot?.hash ?? null,
        principal: evaluationPrincipal(ctx),
        dataOrigin: run.dataOrigin,
        createdAt: now,
      }),
    );
    await decisions.insertCheckpoint(tx, header.tenantId, {
      ...row,
      outcome: 'NEW_DECISION',
      resultingDecisionId: decisionId,
      resultingDecisionRevision: revisions.decision,
      resultingObligationRevision: revisions.obligation,
    });
    return result(
      'NEW_DECISION',
      after,
      freshness.blockCodes,
      freshness.freshnessOk,
      freshness.coverageOk,
    );
  }

  /** The two-phase checkpoint with its own transactions (`RuntimeControlService.runCheckpoint`). */
  async run(
    ctx: TrustedContext,
    runId: PrefixedId<'run'>,
    req: CheckpointRequest,
  ): Promise<CheckpointResult> {
    const { db, repo, irs } = this.#deps;
    const first = await db.withTenantTx(ctx, {}, (tx) => repo.findState(tx, runId));
    if (first === null) throw new KernelError('NOT_FOUND', `run ${runId} not found`);
    const resolution = await this.resolve(ctx, first, req.kind);
    return db.withTenantTx(ctx, {}, async (tx) => {
      const loaded = await repo.lockState(tx, runId);
      if (loaded === null) throw new KernelError('NOT_FOUND', `run ${runId} not found`);
      const pinned = await irs.load(
        tx,
        loaded.state.run.procedureVersionId,
        loaded.state.run.artifactHash,
      );
      return (await this.commit(tx, ctx, loaded, pinned, req, resolution)).result;
    });
  }
}
