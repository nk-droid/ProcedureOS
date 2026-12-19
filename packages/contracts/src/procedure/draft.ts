import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';
import { DraftOrigin, DraftStatus, SaveKind } from './enums.js';
import { zAccountId, zHashString, zPdlDocument, zYamlText } from './shared.js';

/*
 * Draft commands (design §4.1). Documents are passthrough records: unknown fields are stored and
 * returned unchanged. Payloads are strict objects, so `tenantId`/`accountId` are rejected or
 * stripped at the boundary (S02-DR-008).
 */

export const CreateProcedureDraftPayload = z.strictObject({
  procedureId: zId('prc'),
  origin: DraftOrigin,
  originRef: z.string().min(1).max(64).optional(),
  baseVersionId: zId('pv').optional(),
  document: zPdlDocument.optional(),
  yamlText: zYamlText.optional(),
});
export type CreateProcedureDraftPayload = z.output<typeof CreateProcedureDraftPayload>;

export const CreateProcedureDraftResult = z.strictObject({
  draftId: zId('drf'),
  revision: z.number().int().min(1),
});
export type CreateProcedureDraftResult = z.output<typeof CreateProcedureDraftResult>;

export const SaveProcedureDraftPayload = z.strictObject({
  draftId: zId('drf'),
  /** Left out when an author saves edited `yamlText`: the server parses it into the document. */
  document: zPdlDocument.optional(),
  yamlText: zYamlText.optional(),
  /** `false`: the document must equal the stored one (S08-DR-025). */
  yamlValid: z.boolean().optional(),
  saveKind: SaveKind,
  editSessionId: z.string().min(1).max(64).optional(),
  sourceSnapshotIds: z.array(zId('snp')).max(100).optional(),
});
export type SaveProcedureDraftPayload = z.output<typeof SaveProcedureDraftPayload>;

export const SaveProcedureDraftResult = z.strictObject({
  draftId: zId('drf'),
  revision: z.number().int().min(1),
  documentHash: zHashString,
  savedAt: zInstant,
  revisionSnapshotId: zId('drv').optional(),
});
export type SaveProcedureDraftResult = z.output<typeof SaveProcedureDraftResult>;

export const AbandonProcedureDraftPayload = z.strictObject({ draftId: zId('drf') });
export type AbandonProcedureDraftPayload = z.output<typeof AbandonProcedureDraftPayload>;

export const AbandonProcedureDraftResult = z.strictObject({
  draftId: zId('drf'),
  status: z.literal('ABANDONED'),
});
export type AbandonProcedureDraftResult = z.output<typeof AbandonProcedureDraftResult>;

export const DraftContributor = z.strictObject({
  accountId: zAccountId,
  firstAt: zInstant,
  lastAt: zInstant,
  saves: z.number().int().min(1),
});
export type DraftContributor = z.output<typeof DraftContributor>;

export const GetProcedureDraftParams = z.strictObject({ draftId: zId('drf') });
export type GetProcedureDraftParams = z.output<typeof GetProcedureDraftParams>;

/**
 * The `getProcedureDraft` result. `yamlText` is the text as its author saved it, else the document
 * printed as text; `null` when that text would be over the size limit.
 */
export const ProcedureDraftView = z.strictObject({
  id: zId('drf'),
  procedureId: zId('prc'),
  status: DraftStatus,
  origin: DraftOrigin,
  baseVersionId: zId('pv').nullable(),
  document: zPdlDocument,
  documentHash: zHashString,
  yamlText: zYamlText.nullable(),
  yamlValid: z.boolean(),
  schemaVersion: z.string().min(1).max(32),
  nodeCount: z.number().int().min(0),
  lastCompilationErrorCount: z.number().int().min(0).nullable(),
  contributors: z.array(DraftContributor).max(200),
  revision: z.number().int().min(1),
  updatedAt: zInstant,
});
export type ProcedureDraftView = z.output<typeof ProcedureDraftView>;

export const ListProcedureDraftsParams = z.strictObject({ procedureId: zId('prc') });
export type ListProcedureDraftsParams = z.output<typeof ListProcedureDraftsParams>;

/** A draft that can still be edited, submitted or not. */
export const ProcedureDraftItem = z.strictObject({
  draftId: zId('drf'),
  origin: DraftOrigin,
  baseVersionId: zId('pv').nullable(),
  stepCount: z.number().int().min(0),
  lastEditedBy: zAccountId.nullable(),
  revision: z.number().int().min(1),
  updatedAt: zInstant,
});
export type ProcedureDraftItem = z.output<typeof ProcedureDraftItem>;

/** `listProcedureDrafts`: the open drafts of one procedure, last edited first. */
export const ListProcedureDraftsResult = z.strictObject({
  items: z.array(ProcedureDraftItem).max(50),
});
export type ListProcedureDraftsResult = z.output<typeof ListProcedureDraftsResult>;

export const JsonPatchOp = z.strictObject({
  op: z.enum(['add', 'remove', 'replace']),
  path: z.string().min(1).max(512),
  value: z.unknown().optional(),
});
export type JsonPatchOp = z.output<typeof JsonPatchOp>;
