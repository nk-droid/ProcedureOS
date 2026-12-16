import { z } from 'zod';
import {
  DecisionAuthorityMode,
  ExternalApplicationStatus,
  QualificationDisposition,
} from '../enums.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import { QualificationRestrictionKind } from './enums.js';
import { QualificationPrincipalRef, zQualificationAccountId } from './policy.js';

/*
 * S13 commands (design §4.1). R1 publishes `recordQualificationDecision` only (PRG-DEC-02); the
 * other commands of §4.1 are deferred with the tasks that implement them. Request schemas are
 * strict: an unknown field such as a model score is rejected (S13-AC-017, S13-DR-044).
 */

const zHash = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);
const zObligationKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/);
/** A Jira issue's numeric ID, never its key or title. */
const zJiraIssueId = z.string().min(1).max(20).regex(/^\d+$/);

/** A linked follow-up case for one ongoing condition (S13-DR-048). */
export const ConditionFollowUpInput = z
  .strictObject({
    /** The `QUALIFICATION_CONDITION` obligation it follows up, e.g. `effectivenessFollowUp`. */
    obligationKey: zObligationKey,
    capaLinkId: zId('cap').optional(),
    jiraIssueId: zJiraIssueId.optional(),
    /** Optional earlier due date; never after the record's validity. */
    dueAt: zInstant.optional(),
  })
  .refine((f) => f.capaLinkId !== undefined || f.jiraIssueId !== undefined, {
    error: 'A follow-up names a CAPA link or a Jira issue',
    path: ['capaLinkId'],
  });
export type ConditionFollowUpInput = z.output<typeof ConditionFollowUpInput>;

export const RecordQualificationDecisionPayload = z.strictObject({
  runId: zId('run'),
  /** The decision step S10 completes with the record (IF-29 `completeControlledStep`). */
  stepId: zId('stp'),
  /**
   * The run's scope version, when the client holds one. Omitted, S13 derives it from the run's
   * pinned context snapshot when it records the decision (PRG-DEC-02).
   */
  scopeVersionId: zId('qsc').optional(),
  expectedDecisionRevision: z.int().min(0),
  expectedObligationRevision: z.int().min(0),
  /** Only `QUALIFIED` and `QUALIFIED_WITH_RESTRICTIONS` are decidable (S13-DR-034). */
  requestedDisposition: QualificationDisposition,
  /** Must not exceed the policy maximum (S13-DR-037). */
  requestedValidUntil: zInstant.optional(),
  restrictionInputs: z
    .strictObject({
      namedQualityOwnerAccountId: zQualificationAccountId.optional(),
      receivingInspectionPlanRef: z.string().min(1).max(200).optional(),
    })
    .optional(),
  conditionFollowUps: z.array(ConditionFollowUpInput).max(32).optional(),
  /** Explicit supersession of the scope's current record (S13-DR-039 precedence). */
  supersedesRecordId: zId('qlr').optional(),
  rationale: zSafeText(4000, { min: 10 }),
});
export type RecordQualificationDecisionPayload = z.output<
  typeof RecordQualificationDecisionPayload
>;

export const RecordedRestrictionView = z.strictObject({
  id: zId('qrs'),
  kind: QualificationRestrictionKind,
  isCondition: z.boolean(),
  owner: QualificationPrincipalRef,
  validUntil: zInstant,
  dueAt: zInstant.optional(),
  conditionObligationId: zId('obl').optional(),
});
export type RecordedRestrictionView = z.output<typeof RecordedRestrictionView>;

export const RecordQualificationDecisionResult = z.strictObject({
  recordId: zId('qlr'),
  disposition: QualificationDisposition,
  effectiveFrom: zInstant,
  validUntil: zInstant.nullable(),
  restrictions: z.array(RecordedRestrictionView).max(32),
  authorityMode: DecisionAuthorityMode,
  externalStatus: ExternalApplicationStatus,
  boundaryLabel: z.string().min(1).max(200),
  decisionBasisHash: zHash,
  supersededRecordId: zId('qlr').optional(),
});
export type RecordQualificationDecisionResult = z.output<typeof RecordQualificationDecisionResult>;

/** The S13 command catalog of R1: name → permission and schemas. */
export const QUALIFICATION_COMMANDS = {
  recordQualificationDecision: {
    permission: 'qualification.decide',
    payload: RecordQualificationDecisionPayload,
    result: RecordQualificationDecisionResult,
  },
} as const;
export type QualificationCommandName = keyof typeof QUALIFICATION_COMMANDS;

/** Aggregates S13 commands lock and audit. */
export const QUALIFICATION_RECORD_AGGREGATE = 'qualification_record';
