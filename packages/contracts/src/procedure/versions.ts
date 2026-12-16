import { z } from 'zod';
import { DiffClass, NodeMappingClass, ProcedureLifecycleState } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { zHashString, zSemver } from './shared.js';

/*
 * Version reads (S09 design §4.3): `listProcedureVersions` and the semantic diff of two versions
 * (`getProcedureVersionDiff`, IF-22 through S09).
 */

export const ListProcedureVersionsParams = z.strictObject({ procedureId: zId('prc') });
export type ListProcedureVersionsParams = z.output<typeof ListProcedureVersionsParams>;

/** One version of a procedure. */
export const ProcedureVersionItem = z.strictObject({
  versionId: zId('pv'),
  semver: zSemver,
  state: ProcedureLifecycleState,
  candidateHash: zHashString,
  /** Present once published. */
  artifactHash: zHashString.optional(),
  irHash: zHashString,
  /** The submitter's account ID (the `user:` principal prefix removed). */
  authorAccountId: z.string().min(1).max(400),
  releaseNotes: z.string().max(4_000).optional(),
  createdAt: zInstant,
  effectiveFrom: zInstant.optional(),
  publishedAt: zInstant.optional(),
  publishedBy: z.string().max(400).optional(),
  /** The draft and its revision, while the version is a `DRAFT` that can be checked or resubmitted. */
  draftId: zId('drf').optional(),
  draftRevision: z.number().int().min(0).optional(),
  /** The compilation of the version's draft revision, for diagnostics and clause provenance. */
  compilationId: zId('cmp').optional(),
  approvals: z
    .strictObject({
      counted: z.number().int().min(0),
      required: z.number().int().min(1),
    })
    .optional(),
});
export type ProcedureVersionItem = z.output<typeof ProcedureVersionItem>;

export const ListProcedureVersionsResult = z.strictObject({
  items: z.array(ProcedureVersionItem).max(500),
});
export type ListProcedureVersionsResult = z.output<typeof ListProcedureVersionsResult>;

/** `getProcedureVersionDiff`: two versions of one procedure, both published. */
export const GetProcedureVersionDiffParams = z.strictObject({
  procedureId: zId('prc'),
  fromVersionId: zId('pv'),
  toVersionId: zId('pv'),
});
export type GetProcedureVersionDiffParams = z.output<typeof GetProcedureVersionDiffParams>;

const zDiffSide = z.object({
  key: z.string().max(512),
  releaseVersion: z.string().max(512),
  irHash: z.string().max(512),
  semanticHash: z.string().max(512),
});

export const ProcedureVersionDiffChange = z.object({
  id: z.string().max(512),
  class: DiffClass,
  material: z.boolean(),
  detail: z.string().max(512),
  subject: z.object({ kind: z.string().max(512), id: z.string().max(512) }),
  path: z.string().max(512),
  before: z.unknown(),
  after: z.unknown(),
  materialityReason: z.string().max(512),
  /** Source clause anchors of the subject on each side. */
  provenance: z.object({
    from: z.array(z.string().max(512)).max(100),
    to: z.array(z.string().max(512)).max(100),
  }),
});
export type ProcedureVersionDiffChange = z.output<typeof ProcedureVersionDiffChange>;

export const ProcedureVersionDiffView = z.object({
  from: zDiffSide,
  to: zDiffSide,
  identical: z.boolean(),
  material: z.boolean(),
  changes: z.array(ProcedureVersionDiffChange).max(2_000),
  nodeMapping: z
    .array(
      z.object({
        from: z.string().max(512).nullable(),
        to: z.string().max(512).nullable(),
        class: NodeMappingClass,
      }),
    )
    .max(2_000),
  counts: z.record(z.string().max(64), z.number().int().min(0)),
});
export type ProcedureVersionDiffView = z.output<typeof ProcedureVersionDiffView>;
