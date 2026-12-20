import { z } from 'zod';
import {
  EvidenceAcceptance,
  EvidenceCheckResult,
  EvidenceVerificationMethod,
  ObligationLifecycle,
} from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { zEvidenceContractRef } from './contract.js';
import { EvidenceAssessmentKind, EvidenceRecordKind, EvidenceType } from './enums.js';
import { zEvidenceReasonCode } from './reason-codes.js';

/*
 * Evidence read models (S12 design §4.2, T12-019). Each evidence version exposes its four checks,
 * its verification method and its acceptance separately (EVD-003). Only `getEvidence` by
 * `evidenceId` carries the submitted values; every other answer has only the checks about them.
 */

export const GetRequiredEvidenceParams = z.strictObject({
  runId: zId('run'),
  stepId: zId('stp').optional(),
});
export type GetRequiredEvidenceParams = z.output<typeof GetRequiredEvidenceParams>;

export const EvidenceCurrentItem = z.strictObject({
  evidenceId: zId('evd'),
  lineageId: zId('evd'),
  versionNo: z.number().int().min(1),
  type: EvidenceType,
  checks: z.strictObject({
    schema: EvidenceCheckResult,
    applicability: EvidenceCheckResult,
    freshness: EvidenceCheckResult,
    integrity: EvidenceCheckResult,
  }),
  method: EvidenceVerificationMethod,
  methodLabelKey: z.string().max(128),
  acceptance: EvidenceAcceptance,
  freshnessValidUntil: zInstant.optional(),
});
export type EvidenceCurrentItem = z.output<typeof EvidenceCurrentItem>;

export const EvidenceNextAction = z.strictObject({
  kind: z.enum(['SUBMIT', 'ASSESS', 'REPLACE', 'WAIT_FOR_REVIEW', 'NONE']),
  roleKey: z.string().max(128).optional(),
  permitted: z.boolean(),
});

/**
 * One field of the evidence contract, for a form that renders typed inputs. `default` is what the
 * server knows: a scope-bound field from the run's scope (`defaultSource: 'SCOPE'`) or the run's
 * source finding references (`'FINDINGS'`). Additive: older clients ignore it.
 */
export const EvidenceFormField = z.strictObject({
  name: z.string().min(1).max(64),
  valueType: z.enum([
    'string',
    'text',
    'integer',
    'decimal',
    'boolean',
    'datetime',
    'date',
    'enum',
    'list',
    'objectList',
    'object',
    'json',
  ]),
  required: z.boolean(),
  options: z.array(z.string().max(64)).max(200).optional(),
  maxLength: z.number().int().min(1).optional(),
  default: z.union([z.string().max(4000), z.array(z.string().max(500)).max(500)]).optional(),
  defaultSource: z.enum(['SCOPE', 'FINDINGS']).optional(),
  scopeDimension: z.string().max(64).optional(),
});
export type EvidenceFormField = z.output<typeof EvidenceFormField>;

export const RequiredEvidenceItem = z.strictObject({
  obligationId: zId('obl'),
  obligationKey: z.string().min(1).max(128),
  lifecycle: ObligationLifecycle,
  /** The steps that collect this obligation's evidence (`submitEvidence` names one of them). */
  stepIds: z.array(zId('stp')).max(200).optional(),
  status: z.enum(['ACTIVE', 'REQUIRES_REVIEW']),
  contract: z.strictObject({
    ref: zEvidenceContractRef,
    title: z.string().max(200),
    acceptedTypes: z.array(EvidenceType).max(8),
    acceptableMethods: z.array(EvidenceVerificationMethod).max(4),
    reviewerRole: z.strictObject({ roleKey: z.string().max(128) }).optional(),
    fields: z.array(EvidenceFormField).max(64).optional(),
  }),
  current: z.array(EvidenceCurrentItem).max(50),
  gate: z.strictObject({
    satisfied: z.boolean(),
    blockReason: z.enum(['EVIDENCE_MISSING', 'EVIDENCE_NOT_ACCEPTED']).optional(),
    reasonCodes: z.array(zEvidenceReasonCode).max(32),
  }),
  nextAction: EvidenceNextAction,
});
export type RequiredEvidenceItem = z.output<typeof RequiredEvidenceItem>;

export const ResolvedObligationItem = z.strictObject({
  obligationId: zId('obl'),
  obligationKey: z.string().min(1).max(128),
  status: z.string().max(32),
});

export const GetRequiredEvidenceResult = z.strictObject({
  runRevision: z.number().int().min(0),
  obligationRevision: z.number().int().min(0),
  required: z.array(RequiredEvidenceItem).max(500),
  resolved: z.array(ResolvedObligationItem).max(500),
});
export type GetRequiredEvidenceResult = z.output<typeof GetRequiredEvidenceResult>;

export const EvidenceVersionView = z.strictObject({
  evidenceId: zId('evd'),
  lineageId: zId('evd'),
  versionNo: z.number().int().min(1),
  recordKind: EvidenceRecordKind,
  obligationId: zId('obl'),
  obligationKey: z.string().max(128),
  type: EvidenceType,
  contractRef: zEvidenceContractRef,
  submittedAt: zInstant,
  submittedByAccountId: z.string().max(128).optional(),
  latestAssessmentId: zId('eva').optional(),
  checks: EvidenceCurrentItem.shape.checks,
  method: EvidenceVerificationMethod,
  acceptance: EvidenceAcceptance,
});
export type EvidenceVersionView = z.output<typeof EvidenceVersionView>;

export const AssessmentView = z.strictObject({
  assessmentId: zId('eva'),
  evidenceId: zId('evd'),
  kind: EvidenceAssessmentKind,
  checks: EvidenceCurrentItem.shape.checks,
  method: EvidenceVerificationMethod,
  acceptance: EvidenceAcceptance,
  reasonCodes: z.array(zEvidenceReasonCode).max(32),
  assessedAt: zInstant,
  verifierAccountId: z.string().max(128).optional(),
});
export type AssessmentView = z.output<typeof AssessmentView>;

export const GetEvidenceParams = z
  .strictObject({ evidenceId: zId('evd').optional(), lineageId: zId('evd').optional() })
  .refine((p) => (p.evidenceId === undefined) !== (p.lineageId === undefined), {
    error: 'Give evidenceId or lineageId',
  });
export type GetEvidenceParams = z.output<typeof GetEvidenceParams>;

/**
 * What one evidence version says, for whoever may read its run: a reviewer cannot judge values
 * they do not see, and a submitter needs the reason a reviewer gave.
 */
export const EvidenceContent = z.strictObject({
  evidenceId: zId('evd'),
  fields: z.record(z.string().max(64), z.unknown()).optional(),
  statement: z.string().max(4000).optional(),
  /** The latest assessment a person made. */
  review: z
    .strictObject({
      acceptance: EvidenceAcceptance,
      statement: z.string().max(4000).optional(),
      reason: z.string().max(2000).optional(),
      reviewerAccountId: z.string().max(128).optional(),
      assessedAt: zInstant,
    })
    .optional(),
});
export type EvidenceContent = z.output<typeof EvidenceContent>;

export const GetEvidenceResult = z.strictObject({
  versions: z.array(EvidenceVersionView).max(200),
  assessments: z.array(AssessmentView).max(500),
  /** The version asked for by `evidenceId`; absent for a lineage. */
  content: EvidenceContent.optional(),
});
export type GetEvidenceResult = z.output<typeof GetEvidenceResult>;

export const ListEvidenceParams = z.strictObject({
  runId: zId('run'),
  obligationKey: z.string().min(1).max(128).optional(),
  type: EvidenceType.optional(),
  acceptance: EvidenceAcceptance.optional(),
  method: EvidenceVerificationMethod.optional(),
});
export type ListEvidenceParams = z.output<typeof ListEvidenceParams>;

export const GetEvidenceContractParams = z.strictObject({ ref: zEvidenceContractRef });
export const GetEvidenceContractResult = z.strictObject({
  definition: z.unknown(),
  definitionHash: z
    .string()
    .max(80)
    .regex(/^sha256:[0-9a-f]{64}$/),
});

export const EVIDENCE_QUERIES = {
  getRequiredEvidence: {
    permission: 'execution.read',
    params: GetRequiredEvidenceParams,
    result: GetRequiredEvidenceResult,
  },
  getEvidence: {
    permission: 'execution.read',
    params: GetEvidenceParams,
    result: GetEvidenceResult,
  },
  listEvidence: {
    permission: 'execution.read',
    params: ListEvidenceParams,
    result: EvidenceVersionView,
  },
  getEvidenceContract: {
    permission: 'execution.read',
    params: GetEvidenceContractParams,
    result: GetEvidenceContractResult,
  },
} as const;
export type EvidenceQueryName = keyof typeof EVIDENCE_QUERIES;
