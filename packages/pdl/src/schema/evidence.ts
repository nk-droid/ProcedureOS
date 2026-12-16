import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { VERSIONED_REF_KEY_PATTERN } from '../common/refs.js';
import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import {
  addPdlIssue,
  checkUnique,
  closedObject,
  DescriptionSchema,
  extensibleObject,
  IdSchema,
  LabelSchema,
  SemVerSchema,
} from './refine.js';
import { FieldsSchema } from './types.js';

/** Inline evidence contracts (design §4.1.16, T06-008); S12 owns their semantics. */

export const EVIDENCE_TYPES = [
  'structured_value',
  'attestation',
  'approval_record',
  'jira_reference',
  'confluence_reference',
  'document_reference',
] as const;

/** Verification methods a contract may accept (a subset of S00 `EvidenceVerificationMethod`). */
export const ACCEPTABLE_VERIFICATION_METHODS = CANONICAL_ENUMS.EvidenceVerificationMethod.filter(
  (method) => method !== 'NOT_VERIFIABLE_BY_CONFIGURED_METHOD',
);

/** The `key` of a `kind:key@version` reference. */
export const RefKeySchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    if (!VERSIONED_REF_KEY_PATTERN.test(value)) {
      addPdlIssue(ctx, 'INVALID_IDENTIFIER', `"${value}" is not a reference key.`, [], { value });
    }
  }),
);

function uniqueStrings(namespace: string) {
  return z.superRefine<string[]>((values, ctx) => {
    values.forEach((value, index) => {
      if (values.indexOf(value) !== index) {
        addPdlIssue(ctx, 'DUPLICATE_IDENTIFIER', `"${value}" is listed twice.`, [index], {
          id: value,
          namespace,
        });
      }
    });
  });
}

export const EvidenceContractDefSchema = extensibleObject({
  key: RefKeySchema,
  version: SemVerSchema,
  title: LabelSchema,
  description: DescriptionSchema.optional(),
  evidenceTypes: z
    .array(z.enum(EVIDENCE_TYPES))
    .min(1)
    .max(6)
    .check(uniqueStrings('evidenceTypes')),
  fields: FieldsSchema,
  acceptableVerificationMethods: z
    .array(z.enum(ACCEPTABLE_VERIFICATION_METHODS as [string, ...string[]]))
    .min(1)
    .max(3)
    .check(uniqueStrings('acceptableVerificationMethods')),
  reviewerRole: IdSchema.optional(),
  verifiers: z.array(z.string().min(1).max(200)).max(20).optional(),
  applicability: closedObject({
    scopeDimensions: z.array(z.string().min(1).max(64)).max(20),
    subjectRevisionRequired: z.boolean(),
  }),
  freshness: closedObject({
    maxAgeDays: z.int().min(1).max(3650).optional(),
    expiryField: IdSchema.optional(),
  }).optional(),
  integrity: closedObject({ hashRequired: z.boolean() }).optional(),
});
export type EvidenceContractDef = z.output<typeof EvidenceContractDefSchema>;

export const EvidenceContractsSchema = z
  .array(EvidenceContractDefSchema)
  .max(DOCUMENT_LIMITS.inlineEvidenceContracts)
  .check(
    z.superRefine((contracts, ctx) => {
      checkUnique(ctx, contracts, (c) => `${c.key}@${c.version}`, 'key', 'evidenceContracts');
    }),
  );
