import { z } from 'zod';
import {
  DataOrigin,
  DecisionAuthorityMode,
  ExternalApplicationStatus,
  QualificationDisposition,
  QualificationSubjectKind,
} from '../enums.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import { ConditionBreachPolicy, QualificationRestrictionKind } from './enums.js';

/*
 * Qualification reads (S13 design §4.2). R1 thin: the record of one run with its scope, validity,
 * restrictions, conditions and authority label. Findings, holds, history and requalification cases
 * of the full `QualificationStatusView` are deferred (PRG-DEC-02).
 */

/** `getQualificationStatus` by run: `qualification.read` on the run's scope. */
export const GetQualificationStatusParams = z.strictObject({ runId: zId('run') });
export type GetQualificationStatusParams = z.output<typeof GetQualificationStatusParams>;

/** Who owns a restriction or condition, as the record stores it. */
const QualificationOwnerView = z.strictObject({
  type: z.enum(['USER', 'SYSTEM_JOB']),
  /** The account for a user, the job key for a system job. */
  id: z.string().min(1).max(128),
});

export const QualificationRestrictionView = z.strictObject({
  restrictionId: z.string().min(1).max(40),
  kind: QualificationRestrictionKind,
  /** The kind's parameters as recorded (permitted use, inspection plan, named owner, ...). */
  parameters: z.record(z.string().max(64), z.unknown()),
  status: z.string().min(1).max(32),
  validUntil: zInstant,
  owner: QualificationOwnerView,
});
export type QualificationRestrictionView = z.output<typeof QualificationRestrictionView>;

export const QualificationConditionView = z.strictObject({
  restrictionId: z.string().min(1).max(40),
  kind: QualificationRestrictionKind,
  obligationId: zId('obl').optional(),
  owner: QualificationOwnerView,
  dueAt: zInstant,
  breachPolicy: ConditionBreachPolicy,
  status: z.string().min(1).max(32),
});
export type QualificationConditionView = z.output<typeof QualificationConditionView>;

export const QualificationStatusView = z.strictObject({
  asOf: zInstant,
  dataOrigin: DataOrigin,
  scope: z.strictObject({
    scopeVersionId: z.string().min(1).max(40),
    scopeHash: z.string().max(71),
    /** Readable: supplier, site, plant and subject with its revision, as the scope records them. */
    label: zSafeText(500),
    supplier: z.string().max(200).nullable(),
    supplierSite: z.string().max(200).nullable(),
    receivingPlant: z.string().max(200).nullable(),
    subject: z.strictObject({
      kind: QualificationSubjectKind,
      id: z.string().max(200).nullable(),
      revision: z.string().max(100).nullable(),
    }),
  }),
  /** `null` until a decision is recorded for the scope. */
  current: z
    .strictObject({
      recordId: zId('qlr'),
      disposition: QualificationDisposition,
      /** `EXPIRED` once `validUntil` has passed. */
      effectiveDisposition: z.union([QualificationDisposition, z.literal('EXPIRED')]),
      /** Whether this is still the scope's current record (a later run may have superseded it). */
      isCurrent: z.boolean(),
      issuedAt: zInstant,
      effectiveFrom: zInstant,
      validUntil: zInstant.nullable(),
      effectiveUntil: zInstant.nullable(),
      daysRemaining: z.int().nullable(),
      restrictions: z.array(QualificationRestrictionView).max(32),
      conditions: z.array(QualificationConditionView).max(32),
      procedureVersionId: zId('pv'),
      runId: zId('run'),
      decisionId: zId('dec'),
      decidedBy: QualificationOwnerView,
    })
    .nullable(),
  pendingReason: z.enum(['NO_RECORD']).optional(),
  /** The authority label the record carries; `null` while there is no record (S13-DR-066). */
  authority: z
    .strictObject({
      mode: DecisionAuthorityMode,
      boundaryLabel: zSafeText(200),
      externalStatus: ExternalApplicationStatus,
      lastConfirmedAt: zInstant.nullable(),
    })
    .nullable(),
});
export type QualificationStatusView = z.output<typeof QualificationStatusView>;

export const QUALIFICATION_QUERIES = {
  getQualificationStatus: {
    permission: 'qualification.read',
    params: GetQualificationStatusParams,
    result: QualificationStatusView,
  },
} as const;
