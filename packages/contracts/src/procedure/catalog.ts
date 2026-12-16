import { z } from 'zod';
import { ProcedureLifecycleState } from '../enums.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';
import { ProcedureCriticality, ProcedureStatus } from './enums.js';
import { ProcedurePolicyOverrides } from './policy.js';
import { zAccountId, zProcedureKey, zSemver } from './shared.js';

/*
 * Catalog commands and queries (S09-DR-001..006). Query params are the `params` of the S02 query
 * envelope; paging comes from the envelope (default 50, max 200).
 */

const zName = zSafeText(200, { min: 1 });
const zDescription = zSafeText(4_000);
const zLabel = zSafeText(100, { min: 1 });
const zDomain = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9-]*$/);
const zTemplateRef = z
  .string()
  .min(1)
  .max(200)
  .regex(/^template:[a-z][a-z0-9.-]*@\d+\.\d+\.\d+$/);

/** `createProcedure` — `procedure.create`. The owner defaults to the caller. */
export const CreateProcedurePayload = z.strictObject({
  key: zProcedureKey,
  name: zName,
  description: zDescription.optional(),
  domain: zDomain.optional(),
  processArea: zLabel.optional(),
  department: zLabel.optional(),
  criticality: ProcedureCriticality.optional(),
  ownerAccountId: zAccountId.optional(),
  templateRef: zTemplateRef.optional(),
  policyOverrides: ProcedurePolicyOverrides.optional(),
});
export type CreateProcedurePayload = z.output<typeof CreateProcedurePayload>;

export const CreateProcedureResult = z.strictObject({
  procedureId: zId('prc'),
  key: zProcedureKey,
  revision: z.number().int().min(1),
});
export type CreateProcedureResult = z.output<typeof CreateProcedureResult>;

/**
 * `updateProcedureMetadata` — `procedure.own`, `expected` names the procedure. Absent fields are
 * unchanged; a `null` clears an optional field. The key is immutable and not a field here.
 */
export const UpdateProcedureMetadataPayload = z.strictObject({
  procedureId: zId('prc'),
  name: zName.optional(),
  description: zDescription.nullable().optional(),
  domain: zDomain.nullable().optional(),
  processArea: zLabel.nullable().optional(),
  department: zLabel.nullable().optional(),
  criticality: ProcedureCriticality.optional(),
  ownerAccountId: zAccountId.optional(),
  policyOverrides: ProcedurePolicyOverrides.optional(),
});
export type UpdateProcedureMetadataPayload = z.output<typeof UpdateProcedureMetadataPayload>;

export const UpdateProcedureMetadataResult = z.strictObject({
  procedureId: zId('prc'),
  revision: z.number().int().min(2),
});
export type UpdateProcedureMetadataResult = z.output<typeof UpdateProcedureMetadataResult>;

/** `archiveProcedure` — `procedure.own`, `expected` names the procedure. */
export const ArchiveProcedurePayload = z.strictObject({ procedureId: zId('prc') });
export type ArchiveProcedurePayload = z.output<typeof ArchiveProcedurePayload>;

export const ArchiveProcedureResult = z.strictObject({
  procedureId: zId('prc'),
  revision: z.number().int().min(2),
  abandonedDraftCount: z.number().int().min(0).max(1_000),
});
export type ArchiveProcedureResult = z.output<typeof ArchiveProcedureResult>;

/** A procedure as `getProcedure` and `listProcedures` return it. */
export const ProcedureView = z.strictObject({
  id: zId('prc'),
  key: zProcedureKey,
  name: zName,
  description: z.string().max(4_000).nullable(),
  domain: z.string().max(64).nullable(),
  processArea: z.string().max(100).nullable(),
  department: z.string().max(100).nullable(),
  criticality: ProcedureCriticality,
  ownerAccountId: zAccountId,
  status: ProcedureStatus,
  templateRef: z.string().max(200).nullable(),
  policyOverrides: ProcedurePolicyOverrides,
  latestPublishedVersionId: zId('pv').nullable(),
  latestPublishedSemver: zSemver.nullable(),
  createdBy: z.string().max(400),
  createdAt: zInstant,
  updatedAt: zInstant,
  revision: z.number().int().min(1),
});
export type ProcedureView = z.output<typeof ProcedureView>;

/** Exactly one of the two names the procedure. */
export const GetProcedureParams = z
  .strictObject({
    procedureId: zId('prc').optional(),
    key: zProcedureKey.optional(),
  })
  .refine(
    (params) => (params.procedureId === undefined) !== (params.key === undefined),
    'Provide exactly one of procedureId or key',
  );
export type GetProcedureParams = z.output<typeof GetProcedureParams>;

/** Filters AND together; `text` is a trigram match on the name. */
export const ListProceduresParams = z.strictObject({
  status: ProcedureStatus.optional(),
  domain: zDomain.optional(),
  ownerAccountId: zAccountId.optional(),
  text: zSafeText(200, { min: 2 }).optional(),
});
export type ListProceduresParams = z.output<typeof ListProceduresParams>;

export const ListProcedureTemplatesParams = z.strictObject({
  domain: zDomain.optional(),
});
export type ListProcedureTemplatesParams = z.output<typeof ListProcedureTemplatesParams>;

export const ProcedureTemplateView = z.strictObject({
  templateRef: zTemplateRef,
  name: zName,
  domain: z.string().max(64).nullable(),
  origin: z.enum(['PACKAGE', 'TENANT']),
});
export type ProcedureTemplateView = z.output<typeof ProcedureTemplateView>;

/** Re-exported for the lifecycle state of a version in catalog views. */
export const CatalogVersionState = ProcedureLifecycleState;
