import { z } from 'zod';
import { ApprovalOutcome } from '../enums.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import {
  AGGREGATE_REASON_CODES,
  ApprovalCountState,
  ApprovalMode,
  FieldSensitivity,
  FormFieldType,
} from './enums.js';

/*
 * JSON shapes of the work module (S11 design §3.7). Policies are built by the IR adapter, never
 * accepted from a client; form definitions are stored hashed and immutable.
 */

/** Longest approval comment (S11-DR-066; the comment never appears in events or audit). */
export const MAX_APPROVAL_COMMENT_LENGTH = 4000;
/** Largest recorded step-input payload in R1 (design §3.3). */
export const MAX_STEP_INPUT_BYTES = 64 * 1024;

const zKeyText = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);
export const zSha256 = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);

export const FormField = z.strictObject({
  key: zKeyText,
  type: FormFieldType,
  labelKey: z.string().min(1).max(128),
  labelDefault: z.string().min(1).max(200),
  helpKey: z.string().min(1).max(128).optional(),
  helpDefault: z.string().max(2000).optional(),
  required: z.boolean(),
  visibleWhen: z.string().max(2000).optional(),
  sensitivity: FieldSensitivity,
  constraints: z
    .strictObject({
      min: z.string().max(64).optional(),
      max: z.string().max(64).optional(),
      minLength: z.int().min(0).max(100_000).optional(),
      maxLength: z.int().min(0).max(100_000).optional(),
      pattern: z.string().max(500).optional(),
      values: z.array(z.string().max(128)).max(200).optional(),
      maxItems: z.int().min(0).max(1000).optional(),
      evidenceContractRef: z.string().max(200).optional(),
    })
    .optional(),
  attestation: z
    .strictObject({ statementKey: z.string().max(128), statementVersion: z.string().max(32) })
    .optional(),
  defaultFrom: z.strictObject({ variable: z.string().min(1).max(64) }).optional(),
});
export type FormField = z.output<typeof FormField>;

export const FormDefinition = z.strictObject({
  schemaVersion: z.literal('1'),
  titleKey: z.string().max(128).optional(),
  fields: z.array(FormField).max(200),
  asserts: z
    .array(
      z.strictObject({
        key: zKeyText,
        expr: z.string().max(2000),
        messageKey: z.string().max(128),
      }),
    )
    .max(50)
    .optional(),
  sections: z
    .array(
      z.strictObject({
        key: zKeyText,
        labelKey: z.string().max(128),
        fieldKeys: z.array(zKeyText).max(200),
        visibleWhen: z.string().max(2000).optional(),
      }),
    )
    .max(50)
    .optional(),
});
export type FormDefinition = z.output<typeof FormDefinition>;

/** Who is assigned an ordinary human task (design §3.7). R2 kinds are not published yet. */
export type AssignmentPolicy =
  | {
      readonly kind: 'ROLE';
      readonly roleKey: string;
      readonly mappingKey: string;
      readonly autoAssignSingleMember?: boolean;
    }
  | { readonly kind: 'REQUESTER' }
  | { readonly kind: 'VARIABLE'; readonly variable: string };

export const ApprovalSlot = z.strictObject({
  slotKey: zKeyText,
  roleKey: zKeyText,
  mappingKey: z.string().min(1).max(64),
  required: z.int().min(1).max(50),
});
export type ApprovalSlot = z.output<typeof ApprovalSlot>;

export const ApprovalSodPolicy = z.strictObject({
  requesterSelfApproval: z.enum(['forbidden', 'allowed']),
  evidencePerformerSoleApproval: z.enum(['forbidden', 'allowed']),
});
export type ApprovalSodPolicy = z.output<typeof ApprovalSodPolicy>;

/** SINGLE has exactly one slot; PARALLEL needs at least two (design §3.7). */
export const ApprovalPolicy = z.strictObject({
  mode: ApprovalMode,
  outcomes: z.array(ApprovalOutcome).min(1).max(3),
  commentRequiredFor: z.array(ApprovalOutcome).max(3),
  slots: z.array(ApprovalSlot).min(1).max(20),
  distinctApprovers: z.boolean(),
  vetoOnReject: z.boolean(),
  requestChangesResolves: z.boolean(),
  coversObligationKeys: z.array(z.string().max(128)).max(100),
  /** Nodes whose performers may not approve (IR `sod.forbidPerformersOf`). */
  forbidPerformersOf: z.array(z.string().min(1).max(64)).max(50),
  sod: ApprovalSodPolicy,
  policyHash: zSha256,
});
export type ApprovalPolicy = z.output<typeof ApprovalPolicy>;

export const EvidenceRef = z.strictObject({
  evidenceRecordId: zId('evd'),
  version: z.int().min(1),
  assessmentId: z.string().min(1).max(32).optional(),
});
export type EvidenceRef = z.output<typeof EvidenceRef>;

export const AggregateSlotState = z.strictObject({
  slotKey: zKeyText,
  stageIndex: z.int().min(0),
  required: z.int().min(1),
  approvals: z.int().min(0),
  open: z.boolean(),
});

export const AggregateState = z.strictObject({
  mode: ApprovalMode,
  resolved: z.boolean(),
  outcome: ApprovalOutcome.optional(),
  reasonCode: z.enum(AGGREGATE_REASON_CODES).optional(),
  slots: z.array(AggregateSlotState).max(50),
  countedApprovalRecordIds: z.array(zId('apr')).max(100),
  notCounted: z
    .array(z.strictObject({ approvalRecordId: zId('apr'), state: ApprovalCountState }))
    .max(100),
});
export type AggregateState = z.output<typeof AggregateState>;

/** What `decideApproval` and the approval views show of one record (comment gated by viewer). */
export const ApprovalRecordView = z.strictObject({
  approvalRecordId: zId('apr'),
  slotKey: zKeyText,
  outcome: ApprovalOutcome.optional(),
  actorDisplay: z.string().max(200),
  decidedAt: zInstant,
  countState: ApprovalCountState,
  decisionRevision: z.int().min(0),
  commentVisible: z.boolean(),
  comment: zSafeText(MAX_APPROVAL_COMMENT_LENGTH).optional(),
  evidenceRefs: z.array(EvidenceRef).max(50),
});
export type ApprovalRecordView = z.output<typeof ApprovalRecordView>;
