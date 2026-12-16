/**
 * Work ports (S11 design §4.6–4.7). Pure types only.
 *
 * `EvidenceLookup` is consumer-defined: S11 defines it, S12 implements it (IF-32). `HumanRecordReader`
 * is provided by S11 for S12 dossiers. Both are DB-only: they run inside a caller's transaction
 * and make no network call.
 */
import type { ApprovalOutcome, EvidenceAcceptance, EvidenceVerificationMethod } from '../enums.js';
import type { PrincipalType } from '../context.js';
import type { PrefixedId } from '../ids.js';
import type { Tx } from '../ports.js';
import type { Instant } from '../time.js';
import type { ApprovalRecordKind } from './enums.js';
import type { AggregateState, EvidenceRef } from './types.js';

export type EvidenceViewer = { readonly type: PrincipalType; readonly accountId?: string };

export type EvidenceLookup = {
  /**
   * Refs that exist, belong to `runId` and the viewer may see. `invalidIndexes` lists the rest by
   * index with no reason (uniform invalid semantics, IAM-009).
   */
  resolveRefs(
    tx: Tx,
    req: {
      readonly runId: PrefixedId<'run'>;
      readonly viewer: EvidenceViewer;
      readonly refs: readonly EvidenceRef[];
    },
  ): Promise<{
    readonly valid: readonly (EvidenceRef & {
      readonly contractRef: string;
      readonly acceptance: EvidenceAcceptance;
      readonly verificationMethod: EvidenceVerificationMethod;
    })[];
    readonly invalidIndexes: readonly number[];
  }>;
  /** Who submitted the evidence linked to the obligations (SoD "performer" facts). */
  listSubmitters(
    tx: Tx,
    req: {
      readonly runId: PrefixedId<'run'>;
      readonly obligationIds: readonly PrefixedId<'obl'>[];
    },
  ): Promise<readonly { readonly obligationId: PrefixedId<'obl'>; readonly accountId: string }[]>;
};

/** An immutable approval record as readers see it (comment is INTERNAL; callers gate it). */
export type ApprovalRecordRecord = {
  readonly id: PrefixedId<'apr'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly nodeId: string;
  readonly attempt: number;
  readonly recordKind: ApprovalRecordKind;
  readonly withdrawsApprovalId?: PrefixedId<'apr'>;
  readonly decisionSeq: number;
  readonly slotKey: string;
  readonly stageIndex: number;
  readonly outcome?: ApprovalOutcome;
  readonly comment?: string;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly actorAccountId: string;
  readonly principalType: 'USER';
  readonly viaDelegationId?: string;
  readonly assignmentId?: PrefixedId<'asg'>;
  readonly approvalPolicyHash: string;
  readonly decisionId: PrefixedId<'dec'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly executionRevision: number;
  readonly stepRevision: number;
  readonly obligationKeys: readonly string[];
  readonly aggregateAfter: AggregateState;
  readonly decidedAt: Instant;
};

/** A recorded step input without restricted fields. */
export type StepInputRecord = {
  readonly id: PrefixedId<'sin'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly nodeId: string;
  readonly attempt: number;
  readonly assignmentId?: PrefixedId<'asg'>;
  readonly formId: PrefixedId<'frm'>;
  readonly formDefinitionHash: string;
  /** Non-restricted values only. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadHash: string;
  readonly submittedByAccountId: string;
  readonly aiAssisted: boolean;
  /** Attestations given with the submission (statement, actor's time), for dossiers (EVD-002). */
  readonly attestations: readonly {
    readonly fieldKey: string;
    readonly statementKey: string;
    readonly statementVersion: string;
    readonly attestedAt: Instant;
  }[];
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly createdAt: Instant;
};

/** For S12 dossiers (EVD-002) and S18 (R2): read-only, restricted values never returned. */
export type HumanRecordReader = {
  getApprovalRecord(tx: Tx, id: PrefixedId<'apr'>): Promise<ApprovalRecordRecord | null>;
  listApprovalRecords(tx: Tx, runId: PrefixedId<'run'>): Promise<readonly ApprovalRecordRecord[]>;
  getStepInput(
    tx: Tx,
    stepId: PrefixedId<'stp'>,
    opts: { readonly includeRestricted: false },
  ): Promise<StepInputRecord | null>;
};
