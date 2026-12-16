import { z } from 'zod';
import { CANONICAL_ENUMS } from '@procedureos/contracts';

/**
 * Evidence contract definitions of the package (`package/evidence/*.yaml`, design §3.4.4,
 * S19-DR-040–042). The shape follows S12 `EvidenceContractDefinitionV1` (S12 design §3, IF-32),
 * which is not in `@procedureos/contracts` yet, so this is a local content schema. `constraints`
 * is a package addition for the cross-field rules of §3.4.4 that V1 has no block for.
 */

/** Evidence types (S06 `EVIDENCE_TYPES`; S12 `EvidenceType`). */
export const EVIDENCE_TYPES = [
  'structured_value',
  'attestation',
  'approval_record',
  'jira_reference',
  'confluence_reference',
  'document_reference',
] as const;

/** Methods that never satisfy a contract of this package (S19-DR-041, BND-005). */
export const NON_SATISFYING_METHODS = [
  'SUBMITTED_UNVERIFIED',
  'NOT_VERIFIABLE_BY_CONFIGURED_METHOD',
];

export const EVIDENCE_FIELD_TYPES = [
  'string',
  'text',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'enum',
  'document_ref',
  'evidence_ref',
  'account_ref',
  'issue_ref',
  'object',
  'array',
] as const;

const FIELD_KEY = /^[a-z][a-zA-Z0-9]{0,63}$/;
const VERSIONED_REF = /^(schema|evidence|adapter):[a-z][a-zA-Z0-9._-]{0,127}@\d+\.\d+\.\d+$/;

export type EvidenceFieldSpec = {
  type: (typeof EVIDENCE_FIELD_TYPES)[number];
  required?: boolean | undefined;
  values?: string[] | undefined;
  const?: string | number | boolean | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  minItems?: number | undefined;
  maxItems?: number | undefined;
  pattern?: string | undefined;
  schemaRef?: string | undefined;
  items?: EvidenceFieldSpec | undefined;
  fields?: Record<string, EvidenceFieldSpec> | undefined;
};

export const EvidenceFieldSpec: z.ZodType<EvidenceFieldSpec> = z.lazy(() =>
  z.strictObject({
    type: z.enum(EVIDENCE_FIELD_TYPES),
    required: z.boolean().optional(),
    values: z
      .array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/))
      .min(1)
      .max(64)
      .optional(),
    const: z.union([z.string(), z.number(), z.boolean()]).optional(),
    minLength: z.int().min(0).optional(),
    maxLength: z.int().min(1).max(100_000).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    minItems: z.int().min(0).optional(),
    maxItems: z.int().min(1).max(1000).optional(),
    pattern: z.string().max(200).optional(),
    schemaRef: z.string().regex(VERSIONED_REF).optional(),
    items: EvidenceFieldSpec.optional(),
    fields: z.record(z.string().regex(FIELD_KEY), EvidenceFieldSpec).optional(),
  }),
);

/** `fields.<key>[.<key>…]` (optionally through `[]` for array items) or `reference.<key>`. */
const CLAIM_PATH =
  /^(fields|reference)\.[a-z][a-zA-Z0-9]*(?:\[\])?(?:\.[a-z][a-zA-Z0-9]*(?:\[\])?)*$/;
const SCOPE_DIMENSIONS = ['supplier', 'supplierSite', 'receivingPlant', 'component', 'revision'];

/** Cross-field rules of design §3.4.4; `ref` names a field, a context value or a role. */
export const EvidenceConstraint = z.strictObject({
  id: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/),
  kind: z.enum([
    'SUPERSET_OF',
    'EACH_EQUALS',
    'NOT_AFTER',
    'MEMBER_OF_ROLE',
    'DIFFERENT_FROM',
    'ACCEPTED_EVIDENCE',
    'REQUIRES_ITEMS_WITH',
  ]),
  field: z.string().regex(CLAIM_PATH),
  ref: z.string().min(1).max(200).optional(),
  plusDaysField: z.string().regex(CLAIM_PATH).optional(),
  values: z.array(z.string()).min(1).max(20).optional(),
  description: z.string().max(500),
});
export type EvidenceConstraint = z.output<typeof EvidenceConstraint>;

const CHECKPOINTS = [
  'controlled_approval',
  'qualification_decision',
  'external_application_if_configured',
];

export const EvidenceContractDefinition = z
  .strictObject({
    schemaVersion: z.literal('1'),
    ref: z.string().regex(/^evidence:[a-z][a-zA-Z0-9._-]{0,127}@\d+\.\d+\.\d+$/),
    title: z.strictObject({ en: z.string().min(1).max(200) }),
    description: z.strictObject({ en: z.string().min(1).max(2000) }).optional(),
    assurance: z.enum(['LOW', 'STANDARD', 'HIGH']),
    acceptedTypes: z.array(z.enum(EVIDENCE_TYPES)).min(1),
    upload: z.strictObject({ allowed: z.boolean() }).optional(),
    fields: z.record(z.string().regex(FIELD_KEY), EvidenceFieldSpec),
    scopeBinding: z.strictObject({
      dimensions: z
        .array(
          z.strictObject({
            dimension: z.enum(SCOPE_DIMENSIONS),
            claimFrom: z.string().regex(CLAIM_PATH),
          }),
        )
        .min(1),
      match: z.literal('EXACT'),
    }),
    verification: z.strictObject({
      acceptableMethods: z.array(z.enum(CANONICAL_ENUMS.EvidenceVerificationMethod)).min(1),
      verifiers: z.array(z.string().regex(VERSIONED_REF)).optional(),
      autoAcceptOnSourceConfirmed: z.literal(false).optional(),
      reviewerAuthority: z.strictObject({
        roleBinding: z.string().regex(/^role-mapping:[a-z][a-z0-9-]{1,63}$/),
        permission: z.literal('evidence.assess'),
        independence: z.enum(['NOT_SUBMITTER', 'NOT_SUBMITTER_NOT_REQUESTER']),
      }),
    }),
    freshness: z
      .strictObject({
        expiresAtField: z.string().regex(CLAIM_PATH).optional(),
        observedAtField: z.string().regex(CLAIM_PATH).optional(),
        maxAgeSeconds: z.int().min(1).optional(),
        reverifyAtCheckpoints: z.array(z.enum(CHECKPOINTS)).optional(),
      })
      .optional(),
    invalidation: z
      .partialRecord(
        z.enum(['REPLACED', 'WITHDRAWN', 'SOURCE_REVOKED', 'APPLICABILITY_CHANGED', 'EXPIRED']),
        z.enum(['INVALIDATE', 'REQUIRE_RENEWED_REVIEW']),
      )
      .optional(),
    constraints: z.array(EvidenceConstraint).max(20).optional(),
    minAccepted: z.int().min(1).optional(),
  })
  .superRefine((contract, ctx) => {
    const issue = (path: PropertyKey[], message: string) => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    contract.verification.acceptableMethods.forEach((method, i) => {
      if (NON_SATISFYING_METHODS.includes(method)) {
        issue(['verification', 'acceptableMethods', i], `${method} never satisfies a contract`);
      }
    });
    if (
      contract.verification.acceptableMethods.includes('SOURCE_CONFIRMED') &&
      (contract.verification.verifiers ?? []).length === 0
    ) {
      issue(['verification', 'verifiers'], 'SOURCE_CONFIRMED needs a declared verifier');
    }
    const declared = (path: string): boolean => {
      const [root, ...rest] = path.split('.');
      if (root !== 'fields') return true;
      let spec: EvidenceFieldSpec | undefined;
      let fields: Record<string, EvidenceFieldSpec> | undefined = contract.fields;
      for (const segment of rest) {
        const key = segment.replace('[]', '');
        spec = fields?.[key];
        if (spec === undefined) return false;
        const inner: EvidenceFieldSpec = segment.endsWith('[]') ? (spec.items ?? spec) : spec;
        // Paths into a referenced schema (e.g. supplier-document) are checked by that schema.
        if (inner.fields === undefined && inner.schemaRef !== undefined) return true;
        fields = inner.fields;
      }
      return spec !== undefined;
    };
    contract.scopeBinding.dimensions.forEach((d, i) => {
      if (!declared(d.claimFrom)) {
        issue(['scopeBinding', 'dimensions', i, 'claimFrom'], `${d.claimFrom} is not a field`);
      }
    });
    const seen = new Set<string>();
    contract.scopeBinding.dimensions.forEach((d, i) => {
      if (seen.has(d.dimension)) issue(['scopeBinding', 'dimensions', i], 'duplicate dimension');
      seen.add(d.dimension);
    });
    (contract.constraints ?? []).forEach((c, i) => {
      for (const path of [c.field, c.plusDaysField]) {
        if (path !== undefined && !declared(path)) {
          issue(['constraints', i], `${path} is not a field`);
        }
      }
    });
    for (const path of [contract.freshness?.expiresAtField, contract.freshness?.observedAtField]) {
      if (path !== undefined && !declared(path)) issue(['freshness'], `${path} is not a field`);
    }
  });
export type EvidenceContractDefinition = z.output<typeof EvidenceContractDefinition>;
