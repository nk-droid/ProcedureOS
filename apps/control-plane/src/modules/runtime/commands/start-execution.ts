import {
  RUNTIME_AGGREGATES,
  RUNTIME_COMMANDS,
  StartExecutionPayload,
  sha256Canonical,
  workspaceDataOrigin,
} from '@procedureos/contracts';
import type {
  Instant,
  ProcedureVersionSelector,
  StartExecutionResult,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { HandlerResult, ResolvedResource } from '@procedureos/kernel';
import { startExecution, typeRunInputs } from '@procedureos/runtime-core';
import { z } from 'zod';
import type { RunHeader } from '../repo/state-repository.js';
import type { CheckpointService } from '../services/checkpoint.js';
import type { RuntimeEngine } from '../services/engine.js';
import { rejection } from '../services/engine.js';
import type { RuntimeIrCache } from '../services/ir-cache.js';

export type StartExecutionDeps = {
  readonly selector: ProcedureVersionSelector;
  readonly irs: RuntimeIrCache;
  readonly engine: RuntimeEngine;
  readonly checkpoints: CheckpointService;
};

/** The audit keeps the key, the scope and the input names, never the values. */
const StartExecutionAudit = z.object({
  procedureKey: StartExecutionPayload.shape.procedureKey,
  qualificationScopeVersionId: StartExecutionPayload.shape.qualificationScopeVersionId,
  linkedIssueRef: StartExecutionPayload.shape.linkedIssueRef,
  namespace: StartExecutionPayload.shape.namespace,
  inputs: z.record(z.string(), z.unknown()).transform((inputs) => Object.keys(inputs).sort()),
});

/**
 * S8 for a start: the procedure to launch as a `PROCEDURE_VERSION` resource keyed by its key,
 * since the version is selected in the handler. `execution.start` grants are `ANY`, so only the
 * grant's scope reads these facts; procedure-scoped grants match once S09 resolves the key.
 */
const launchResource = (procedureKey: string, loadedAt: Instant): ResolvedResource => ({
  ref: { kind: 'PROCEDURE_VERSION', id: procedureKey },
  facts: {
    kind: 'PROCEDURE_VERSION',
    procedureId: procedureKey,
    versionId: procedureKey,
    ownerAccountIds: [],
    draftAuthorAccountIds: [],
    reviews: [],
    policies: {},
    loadedAt,
    loadedBy: 'runtime',
  },
});

/**
 * `startExecution` (T10-018, S10-DR-001, E1→E2/E3): select the eligible version (IF-25), pin its
 * hash-verified IR, type the inputs against it, create the run `READY` with `LOCKED` steps, then
 * run the `RUN_START` checkpoint as the invoking user. A clear checkpoint applies the first
 * decision and starts the graph; a failed or timed-out one leaves the run `BLOCKED`
 * (`CONTEXT_INCOMPLETE`) with `pendingCheckpoint: true` for a later refresh (S10-DR-007).
 * Users only; `execution.start`.
 */
export function startExecutionCommand(deps: StartExecutionDeps) {
  return defineCommand({
    name: 'startExecution',
    payload: StartExecutionPayload,
    result: RUNTIME_COMMANDS.startExecution.result,
    permission: RUNTIME_COMMANDS.startExecution.permission,
    auditPayload: StartExecutionAudit,
    resource: (_tx, payload, ctx) =>
      Promise.resolve(launchResource(payload.procedureKey, ctx.receivedAt)),
    auditRefs: (_payload, result) => ({
      executionId: result.runId,
      procedureVersionId: result.versionId,
    }),

    async handler(ctx, payload): Promise<HandlerResult<StartExecutionResult>> {
      const { trusted, tx, now } = ctx;
      if (trusted.principal.type !== 'USER') {
        throw new KernelInvariantError('runtime.not_a_user', 'startExecution ran for a non-user');
      }
      const selection = await deps.selector.selectEligibleVersion(tx, trusted, {
        procedureKey: payload.procedureKey,
        scope: {
          dimensions: {},
          ...(payload.qualificationScopeVersionId === undefined
            ? {}
            : { scopeVersionId: payload.qualificationScopeVersionId }),
        },
        at: now,
        purpose: 'NEW_EXECUTION',
      });
      if (selection.outcome === 'NO_ELIGIBLE_VERSION') {
        throw new DomainRejection('NO_ELIGIBLE_VERSION', {
          reason: selection.reasons.map((r) => r.code).join(',') || 'NO_PUBLISHED_VERSION',
        });
      }
      if (selection.outcome === 'BLOCKED') {
        throw new DomainRejection('HOLD_ACTIVE', { reason: selection.code });
      }

      const pinned = await deps.irs.load(tx, selection.versionId, selection.artifactHash);
      const typed = typeRunInputs(pinned.ir, payload.inputs);
      if (!typed.ok) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: typed.errors.map((e) =>
            fieldError(['payload', 'inputs', e.name], `CUSTOM:INPUT_${e.code}`),
          ),
        });
      }

      const initiatedBy = { type: 'USER', accountId: trusted.principal.accountId } as const;
      const runId = ctx.ids.nextAt('run', now);
      const started = startExecution(
        pinned.ir,
        {
          runId,
          procedureId: pinned.procedureId,
          procedureVersionId: selection.versionId,
          versionLabel: pinned.semver,
          // Demo namespaces and sample workspaces hold synthetic runs only.
          dataOrigin: payload.namespace === undefined ? workspaceDataOrigin(trusted) : 'SYNTHETIC',
          initiatedBy,
          scopeVersionId: payload.qualificationScopeVersionId ?? null,
          inputs: typed.values,
          guards: {
            authorized: true,
            inputsValid: true,
            eligibleVersion: true,
            startHoldActive: false,
          },
        },
        deps.engine.env(now),
      );
      if (!started.ok) throw rejection(started.rejection);

      const header: RunHeader = {
        tenantId: trusted.tenantId,
        initiatedBy,
        requesterAccountId: trusted.principal.accountId,
        initiatingSurface: trusted.surface,
        inputsHash: sha256Canonical(typed.values),
        namespace: payload.namespace ?? null,
        correlationId: trusted.correlationId,
        contextContractRef: pinned.ir.contextContractRef,
        rulesHash: pinned.ir.rules?.rulesHash ?? null,
        authorityMode: null,
        qualificationScopeVersionId: payload.qualificationScopeVersionId ?? null,
        scopeHash: null,
        ...(payload.linkedIssueRef === undefined
          ? {}
          : { linkedIssueId: payload.linkedIssueRef.issueId }),
      };
      const created = await deps.engine.persistNew(
        tx,
        { header, state: started.state },
        started,
        now,
      );

      const resolution = await deps.checkpoints.resolve(trusted, created, 'RUN_START');
      const { result: checkpoint, loaded } = await deps.checkpoints.commit(
        tx,
        trusted,
        created,
        pinned,
        { kind: 'RUN_START', causationId: trusted.causationId ?? trusted.correlationId },
        resolution,
      );
      const { run } = loaded.state;
      ctx.transition({
        aggregate: { type: RUNTIME_AGGREGATES.run, id: runId },
        before: null,
        after: { state: run.state, revision: run.revisions.execution },
        action: 'execution.started',
        refs: { executionId: runId, procedureVersionId: selection.versionId },
      });
      return {
        result: {
          runId,
          state: run.state,
          versionId: selection.versionId,
          artifactHash: run.artifactHash,
          revisions: run.revisions,
          pendingCheckpoint: checkpoint.outcome === 'RESOLUTION_FAILED',
        },
        revisions: { [`${RUNTIME_AGGREGATES.run}:${runId}`]: run.revisions.execution },
      };
    },
  });
}
