import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { isPointer } from '../common/pointer.js';
import { z } from '../common/zod.js';
import {
  addPdlIssue,
  closedObject,
  extensibleObject,
  IdSchema,
  keyRefSchema,
  prefixedIdSchema,
} from './refine.js';

/** Metadata and provenance (design §4.1.19, T06-005). */

export const PROCEDURE_ORIGINS = ['MANUAL', 'EXTRACTION', 'TEMPLATE', 'BPMN_IMPORT'] as const;

export const ProvenanceObjectSchema = closedObject({
  clause: keyRefSchema(['source-clause']),
  snapshot: prefixedIdSchema('snp').optional(),
  span: closedObject({ start: z.int().min(0), end: z.int().min(0) })
    .check(
      z.superRefine((span, ctx) => {
        if (span.end < span.start) {
          addPdlIssue(ctx, 'VALUE_OUT_OF_RANGE', 'A span ends at or after its start.', ['end']);
        }
      }),
    )
    .optional(),
  grounding: z.enum(CANONICAL_ENUMS.GroundingClass).optional(),
  extractionItem: prefixedIdSchema('exi').optional(),
  note: z.string().max(500).optional(),
});

/** `source-clause:<anchor>`, `config:<key>` or a clause reference with details. */
export const ProvenanceRefSchema = z.union([
  keyRefSchema(['source-clause', 'config']),
  ProvenanceObjectSchema,
]);
export type ProvenanceRef = z.output<typeof ProvenanceRefSchema>;

const PointerSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    if (!isPointer(value)) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        `"${value}" is not a JSON Pointer such as "/steps/0".`,
        [],
        { expected: 'a JSON Pointer such as "/steps/0"' },
      );
    }
  }),
);

export const MetadataSchema = extensibleObject({
  owner: closedObject({ role: IdSchema }).optional(),
  tags: z.array(z.string().min(1).max(50)).max(20).optional(),
  sourceRefs: z
    .array(
      closedObject({
        sourceId: prefixedIdSchema('src'),
        snapshotId: prefixedIdSchema('snp'),
        version: z.string().min(1).max(100),
      }),
    )
    .max(100)
    .optional(),
  sourceMap: closedObject({
    entries: z
      .array(
        closedObject({ pointer: PointerSchema, clauses: z.array(ProvenanceRefSchema).max(50) }),
      )
      .max(10_000),
  }).optional(),
  origin: z.enum(PROCEDURE_ORIGINS).optional(),
});
export type Metadata = z.output<typeof MetadataSchema>;
