import { z } from 'zod';
import { defineEvent } from '../events.js';
import { zId, zInstant } from '../validation/index.js';
import { zAccountId, zHashString, zSemver } from './shared.js';

/*
 * S09 events (design §4.5). Compact: IDs, hashes, enum values and timestamps only; never document
 * text, titles or release notes.
 */

const base = { procedureId: zId('prc') };
const versionBase = { ...base, versionId: zId('pv'), hash: zHashString };

export const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ ...base, key: z.string().min(1).max(128) }),
});

export const ProcedureSubmittedForReview = defineEvent({
  type: 'ProcedureSubmittedForReview',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({
    ...versionBase,
    effectiveFrom: zInstant.nullable(),
    reviewers: z.array(zAccountId).max(10),
  }),
});

export const ProcedureSubmissionWithdrawn = defineEvent({
  type: 'ProcedureSubmissionWithdrawn',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject(versionBase),
});

export const ProcedureReviewRecorded = defineEvent({
  type: 'ProcedureReviewRecorded',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({
    ...versionBase,
    outcome: z.enum(['APPROVE', 'REJECT', 'REQUEST_CHANGES']),
    counted: z.boolean(),
    versionState: z.string().min(1).max(32),
  }),
});

export const ProcedureVersionPublished = defineEvent({
  type: 'ProcedureVersionPublished',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({
    ...versionBase,
    semver: zSemver,
    effectiveFrom: zInstant,
    draftId: zId('drf'),
    applicabilityHash: zHashString,
  }),
});

export const ProcedureVersionSuspended = defineEvent({
  type: 'ProcedureVersionSuspended',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({
    ...versionBase,
    effectiveFrom: zInstant,
    severity: z.enum(['STANDARD', 'EMERGENCY']),
  }),
});

export const ProcedureVersionRetired = defineEvent({
  type: 'ProcedureVersionRetired',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ ...versionBase, effectiveFrom: zInstant }),
});

export const ProcedureVersionSuperseded = defineEvent({
  type: 'ProcedureVersionSuperseded',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({
    ...versionBase,
    effectiveFrom: zInstant,
    supersededByVersionId: zId('pv'),
  }),
});

export const PROCEDURE_EVENTS = [
  ProcedureCreated,
  ProcedureSubmittedForReview,
  ProcedureSubmissionWithdrawn,
  ProcedureReviewRecorded,
  ProcedureVersionPublished,
  ProcedureVersionSuspended,
  ProcedureVersionRetired,
  ProcedureVersionSuperseded,
] as const;
