import { z } from 'zod';
import {
  BlockReasonCode,
  ExecutionState,
  ExternalApplicationStatus,
  NodeType,
  ObligationLifecycle,
  ObligationStatus,
  StepState,
} from '../enums.js';
import { defineEvent } from '../events.js';
import { zId, zKey } from '../validation/index.js';
import {
  ExecutionTerminalOutcome,
  RuntimeCheckpointKind,
  RuntimeDataOrigin,
  StepActivationKind,
} from './enums.js';
import {
  ExecutionPrincipalRef,
  zRuntimeHash,
  zRuntimeNodeId,
  zRuntimeRouteValue,
} from './views.js';

/*
 * Events S10 produces (design §4.3, S00 §11 catalog). The S00 envelope comes from `defineEvent`;
 * the fields below are its `data`, including the additive fields of design §12 P9. Payloads hold
 * IDs, codes, revisions and hashes only, never fact values or restricted variables.
 */

const zRevision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const zObligationRef = z.strictObject({ obligationId: zId('obl'), key: zKey });

/** A run was created and pinned (S10-AC-001). */
export const ExecutionStarted = defineEvent({
  type: 'ExecutionStarted',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    runId: zId('run'),
    procedureId: zId('prc'),
    versionId: zId('pv'),
    artifactHash: zRuntimeHash,
    scopeVersionId: zId('qsc').optional(),
    initiatedBy: ExecutionPrincipalRef,
    dataOrigin: RuntimeDataOrigin,
  }),
});

/** The derived execution state changed (S10-DR-012); `blockReasonCodes` is additive (P9). */
export const ExecutionStateChanged = defineEvent({
  type: 'ExecutionStateChanged',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    runId: zId('run'),
    from: ExecutionState,
    to: ExecutionState,
    blockReasonCodes: z.array(BlockReasonCode).max(BlockReasonCode.options.length),
  }),
});

/** The run reached a terminal success, exception or failure state. */
export const ExecutionCompleted = defineEvent({
  type: 'ExecutionCompleted',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    runId: zId('run'),
    state: ExecutionState,
    terminalOutcome: ExecutionTerminalOutcome,
    finalDecisionAck: z
      .strictObject({
        qualificationRecordId: zId('qlr'),
        status: z.union([ExternalApplicationStatus, z.literal('INTERNAL_RECORDED')]),
      })
      .optional(),
  }),
});

/** Any step transition; `outcome`, `attempt`, `activationKind`, `exceptionPath` are additive (P9). */
export const StepStateChanged = defineEvent({
  type: 'StepStateChanged',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    stepId: zId('stp'),
    runId: zId('run'),
    nodeId: zRuntimeNodeId,
    nodeType: NodeType,
    from: StepState,
    to: StepState,
    reasonCode: z.string().min(1).max(64).optional(),
    outcome: zRuntimeRouteValue.optional(),
    attempt: z.number().int().min(1),
    activationKind: StepActivationKind,
    exceptionPath: z.boolean(),
  }),
});

/** A new decision was applied to the run's obligations (CDR-012). */
export const ObligationsEvaluated = defineEvent({
  type: 'ObligationsEvaluated',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    runId: zId('run'),
    decisionId: zId('dec'),
    decisionRevision: zRevision,
    obligationRevision: zRevision,
    activated: z.array(zObligationRef).max(200),
    notReactivated: z.array(zObligationRef).max(200),
    requiresReview: z.array(zObligationRef).max(200),
  }),
});

/** A checkpoint replaced the current decision (ACC-019). */
export const DecisionSuperseded = defineEvent({
  type: 'DecisionSuperseded',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    runId: zId('run'),
    oldDecisionId: zId('dec'),
    newDecisionId: zId('dec'),
    oldRevision: zRevision,
    newRevision: zRevision,
    checkpointKind: RuntimeCheckpointKind,
  }),
});

/** Any obligation status change; `from` is null when the instance is created. */
export const ObligationStatusChanged = defineEvent({
  type: 'ObligationStatusChanged',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({
    obligationId: zId('obl'),
    runId: zId('run'),
    key: zKey,
    lifecycle: ObligationLifecycle,
    from: ObligationStatus.nullable(),
    to: ObligationStatus,
    reason: z.string().min(1).max(64),
  }),
});

/** Every S10 event definition, for the composition root's event registry. */
export const RUNTIME_EVENTS = [
  ExecutionStarted,
  ExecutionStateChanged,
  ExecutionCompleted,
  StepStateChanged,
  ObligationsEvaluated,
  DecisionSuperseded,
  ObligationStatusChanged,
] as const;
