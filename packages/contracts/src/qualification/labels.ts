/*
 * Authority boundary labels (S13-DR-066, BND-001). Server-generated: every surface and export shows
 * the label the record carries, never a label of its own.
 */

/** The label of every `INTERNAL_RECORD` record (S13-DR-066). */
export const INTERNAL_RECORD_BOUNDARY_LABEL =
  'Internal ProcedureOS decision record — no external system was changed';

/** The label of an `EXTERNAL_SYSTEM` record until its application is confirmed (R2, T13-024). */
export const EXTERNAL_PENDING_BOUNDARY_LABEL =
  'Decision recorded in ProcedureOS — external application not yet confirmed';

/** Message keys of the labels, for localized surfaces. */
export const BOUNDARY_LABEL_MESSAGE_KEYS = {
  INTERNAL_RECORD: 'pos.qualification.boundary.internalRecord',
  EXTERNAL_SYSTEM: 'pos.qualification.boundary.externalPending',
} as const;
