import { z } from 'zod';
import { EvidenceVerificationMethod } from '../enums.js';
import { sha256Canonical } from '../hash.js';
import type { Sha256 } from '../hash.js';
import { VERSIONED_REF_PATTERN, zKey, zSafeText } from '../validation/index.js';
import { EvidenceAssurance, EvidenceType } from './enums.js';

/**
 * `EvidenceContractDefinitionV1` (S12 design §3.11, T12-002): the declarative shape of what an
 * obligation's evidence must look like, who may accept it and how long it stays valid. Pure data;
 * the intake checks in `modules/evidence/domain` interpret it. Semantic rules S12-DR-004–012 are
 * refinements, so an invalid contract fails with field paths.
 */

export const EVIDENCE_CONTRACT_MAX_FIELDS = 64;
export const EVIDENCE_REF_PATTERN = /^evidence:([a-z][a-z0-9-]{1,62}[a-z0-9])@(\d+\.\d+\.\d+)$/;
export const EVIDENCE_FIELD_KEY_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;
/**
 * A path to a value in the submitted fields: a declared field, or a path into a `json` field
 * (`documents[].expiryDate`, `window.until`); `[]` reads every item of an array.
 */
export const EVIDENCE_FIELD_PATH_PATTERN =
  /^[a-z][a-zA-Z0-9_]{0,63}(?:\[\])?(?:\.[a-zA-Z][a-zA-Z0-9_]{0,63}(?:\[\])?){0,7}$/;
const zFieldPath = z.string().max(256).regex(EVIDENCE_FIELD_PATH_PATTERN);

export const zEvidenceContractRef = z.string().max(160).regex(EVIDENCE_REF_PATTERN);

/** Scalar types a contract field may declare (the PDL scalars an evidence form can carry). */
export const EVIDENCE_FIELD_TYPES = [
  'string',
  'boolean',
  'integer',
  'decimal',
  'datetime_utc',
  'duration',
  'enum',
  /** Opaque JSON (PDL object and array fields): shape is the form's, not the contract's. */
  'json',
] as const;
export const EvidenceFieldType = z.enum(EVIDENCE_FIELD_TYPES);
export type EvidenceFieldType = z.infer<typeof EvidenceFieldType>;

/** Regex features RE2 does not support: backreferences and lookaround (S12-DR-004). */
const UNSAFE_PATTERN = /\\[1-9]|\\k<|\(\?<?[=!]/;

export const isRe2SafePattern = (pattern: string): boolean => {
  if (pattern.length > 256 || UNSAFE_PATTERN.test(pattern)) return false;
  try {
    new RegExp(pattern, 'u');
    return true;
  } catch {
    return false;
  }
};

export const EvidenceFieldSpec = z.strictObject({
  type: EvidenceFieldType,
  required: z.boolean().default(true),
  nullable: z.boolean().default(false),
  /** Allowed values of an `enum` field. */
  values: z.array(z.string().min(1).max(64)).min(1).max(200).optional(),
  maxLength: z.number().int().min(1).max(4000).optional(),
  pattern: z.string().max(256).optional(),
  /** Restricted fields are not echoed in read models (S12-DR-012). */
  restricted: z.boolean().default(false),
});
export type EvidenceFieldSpec = z.output<typeof EvidenceFieldSpec>;

const zClaimFrom = z
  .string()
  .max(80)
  .regex(/^(?:fields|reference)\.[a-zA-Z][a-zA-Z0-9_.]{0,63}$/);

export const EvidenceScopeBinding = z.strictObject({
  dimensions: z
    .array(
      z.strictObject({
        dimension: z.string().min(1).max(64),
        claimFrom: zClaimFrom,
      }),
    )
    .max(20),
  match: z.enum(['EXACT', 'APPLICABILITY_RULE']).default('EXACT'),
  applicabilityRule: z.string().min(1).max(200).optional(),
});

export const EvidenceReviewerAuthority = z.strictObject({
  roleBinding: z
    .string()
    .max(140)
    .regex(/^role-mapping:[A-Za-z][A-Za-z0-9._-]{0,127}$/),
  permission: z.literal('evidence.assess'),
  independence: z.enum(['NOT_SUBMITTER', 'NOT_SUBMITTER_NOT_REQUESTER']).default('NOT_SUBMITTER'),
  minAcceptances: z.number().int().min(1).max(5).optional(),
});

export const EvidenceFreshness = z.strictObject({
  /** The earliest value at the path is the expiry (date-only values read as 00:00Z). */
  expiresAtField: zFieldPath.optional(),
  /** The earliest value at the path is the observation time. */
  observedAtField: zFieldPath.optional(),
  maxAgeSeconds: z.number().int().min(1).max(315_360_000).optional(),
  minRemainingValiditySeconds: z.number().int().min(0).max(315_360_000).optional(),
  reverifyAtCheckpoints: z
    .array(
      z.enum([
        'controlled_approval',
        'qualification_decision',
        'external_application_if_configured',
      ]),
    )
    .max(3)
    .optional(),
});

export const EvidenceIssuerRule = z.strictObject({
  issuerField: z.string().max(64).regex(EVIDENCE_FIELD_KEY_PATTERN),
  allowedIssuerIds: z.array(z.string().min(1).max(200)).max(200).optional(),
  documentVersionField: z.string().max(64).regex(EVIDENCE_FIELD_KEY_PATTERN).optional(),
  requiredDocumentVersionPattern: z.string().max(256).optional(),
});

const INVALIDATION_TRIGGERS = [
  'REPLACED',
  'WITHDRAWN',
  'SOURCE_REVOKED',
  'APPLICABILITY_CHANGED',
  'EXPIRED',
] as const;
const InvalidationAction = z.enum(['INVALIDATE', 'REQUIRE_RENEWED_REVIEW']);

export const EvidenceContractDefinitionV1Schema = z
  .strictObject({
    schemaVersion: z.literal('1'),
    ref: zEvidenceContractRef,
    title: zSafeText(200, { min: 1 }),
    description: zSafeText(2000).optional(),
    assurance: EvidenceAssurance,
    acceptedTypes: z.array(EvidenceType).min(1).max(EvidenceType.options.length),
    upload: z
      .strictObject({
        allowed: z.boolean(),
        mimeTypes: z.array(z.string().max(100)).max(20).optional(),
        maxBytes: z.number().int().min(1).optional(),
      })
      .optional(),
    fields: z.record(z.string().max(64).regex(EVIDENCE_FIELD_KEY_PATTERN), EvidenceFieldSpec),
    scopeBinding: EvidenceScopeBinding,
    verification: z.strictObject({
      acceptableMethods: z.array(EvidenceVerificationMethod).min(1).max(3),
      /** Verifier keys, or versioned adapter refs (`adapter:<key>@<version>`). */
      verifiers: z
        .array(z.union([zKey, z.string().max(160).regex(VERSIONED_REF_PATTERN)]))
        .max(20)
        .optional(),
      autoAcceptOnSourceConfirmed: z.boolean().optional(),
      reviewerAuthority: EvidenceReviewerAuthority.optional(),
    }),
    freshness: EvidenceFreshness.optional(),
    issuer: EvidenceIssuerRule.optional(),
    invalidation: z.partialRecord(z.enum(INVALIDATION_TRIGGERS), InvalidationAction).optional(),
    reuse: z
      .strictObject({
        withinRunAcrossObligations: z.boolean().optional(),
        migration: z.enum(['SAME_CONTRACT_AND_SCOPE', 'NEVER']).optional(),
      })
      .optional(),
    minAccepted: z.number().int().min(1).max(10).default(1),
    retentionClass: z.string().max(64).optional(),
    dataBoundary: z
      .strictObject({ storeFieldValues: z.enum(['ALL', 'NON_RESTRICTED_ONLY']) })
      .optional(),
  })
  .superRefine((def, ctx) => {
    const issue = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    const fieldNames = Object.keys(def.fields);
    if (fieldNames.length > EVIDENCE_CONTRACT_MAX_FIELDS) {
      issue(['fields'], `At most ${String(EVIDENCE_CONTRACT_MAX_FIELDS)} fields`);
    }
    for (const [name, spec] of Object.entries(def.fields)) {
      if (spec.type === 'enum' && spec.values === undefined) {
        issue(['fields', name, 'values'], 'An enum field needs values');
      }
      if (spec.type !== 'enum' && spec.values !== undefined) {
        issue(['fields', name, 'values'], 'values apply only to enum fields');
      }
      if (spec.pattern !== undefined && !isRe2SafePattern(spec.pattern)) {
        issue(
          ['fields', name, 'pattern'],
          'Pattern is not RE2-safe (no backreferences or lookaround)',
        );
      }
    }
    const { acceptableMethods, verifiers, reviewerAuthority } = def.verification;
    if (new Set(acceptableMethods).size !== acceptableMethods.length) {
      issue(['verification', 'acceptableMethods'], 'Methods must be unique');
    }
    // S12-DR-006: a method that is the absence of verification is never acceptable.
    if (acceptableMethods.includes('NOT_VERIFIABLE_BY_CONFIGURED_METHOD')) {
      issue(
        ['verification', 'acceptableMethods'],
        'NOT_VERIFIABLE_BY_CONFIGURED_METHOD cannot be an acceptable method',
      );
    }
    // S12-DR-007: attestation needs someone with authority to attest.
    if (acceptableMethods.includes('HUMAN_ATTESTED') && reviewerAuthority === undefined) {
      issue(['verification', 'reviewerAuthority'], 'HUMAN_ATTESTED needs reviewerAuthority');
    }
    // S12-DR-008: source confirmation needs a verifier; a contract that accepts only unverified
    // content must say its assurance is LOW.
    if (acceptableMethods.includes('SOURCE_CONFIRMED') && (verifiers ?? []).length === 0) {
      issue(['verification', 'verifiers'], 'SOURCE_CONFIRMED needs at least one verifier');
    }
    if (
      acceptableMethods.length > 0 &&
      acceptableMethods.every((m) => m === 'SUBMITTED_UNVERIFIED') &&
      def.assurance !== 'LOW'
    ) {
      issue(
        ['assurance'],
        'A contract accepting only SUBMITTED_UNVERIFIED must declare assurance LOW',
      );
    }
    if (def.upload?.allowed === true && !def.acceptedTypes.includes('DOCUMENT_UPLOAD')) {
      issue(['upload', 'allowed'], 'Uploads need DOCUMENT_UPLOAD in acceptedTypes');
    }
    if (
      def.scopeBinding.match === 'APPLICABILITY_RULE' &&
      def.scopeBinding.applicabilityRule === undefined
    ) {
      issue(['scopeBinding', 'applicabilityRule'], 'APPLICABILITY_RULE needs applicabilityRule');
    }
    // A path into a field: the field must be declared, and only a `json` field has inner values.
    const pathRef = (fieldPath: string, path: (string | number)[], type?: EvidenceFieldType) => {
      const root = /^[a-zA-Z0-9_]+/.exec(fieldPath)?.[0] ?? '';
      const spec = def.fields[root];
      const nested = fieldPath !== root;
      if (spec === undefined) issue(path, `Refers to undeclared field "${root}"`);
      else if (nested && spec.type !== 'json') issue(path, `Field "${root}" has no inner values`);
      else if (!nested && type !== undefined && spec.type !== type)
        issue(path, `Field "${root}" must be ${type}`);
    };
    def.scopeBinding.dimensions.forEach((d, i) => {
      if (d.claimFrom.startsWith('fields.')) {
        pathRef(d.claimFrom.slice('fields.'.length), [
          'scopeBinding',
          'dimensions',
          i,
          'claimFrom',
        ]);
      }
    });
    const fieldRef = (name: string | undefined, path: string[], type?: EvidenceFieldType) => {
      if (name === undefined) return;
      const spec = def.fields[name];
      if (spec === undefined) issue(path, `Refers to undeclared field "${name}"`);
      else if (type !== undefined && spec.type !== type)
        issue(path, `Field "${name}" must be ${type}`);
    };
    const { expiresAtField, observedAtField } = def.freshness ?? {};
    if (expiresAtField !== undefined)
      pathRef(expiresAtField, ['freshness', 'expiresAtField'], 'datetime_utc');
    if (observedAtField !== undefined)
      pathRef(observedAtField, ['freshness', 'observedAtField'], 'datetime_utc');
    fieldRef(def.issuer?.issuerField, ['issuer', 'issuerField']);
    fieldRef(def.issuer?.documentVersionField, ['issuer', 'documentVersionField']);
    const versionPattern = def.issuer?.requiredDocumentVersionPattern;
    if (versionPattern !== undefined && !isRe2SafePattern(versionPattern)) {
      issue(['issuer', 'requiredDocumentVersionPattern'], 'Pattern is not RE2-safe');
    }
    if (
      (def.freshness?.minRemainingValiditySeconds ?? 0) > 0 &&
      def.freshness?.expiresAtField === undefined
    ) {
      issue(['freshness', 'expiresAtField'], 'minRemainingValiditySeconds needs expiresAtField');
    }
  });
export type EvidenceContractDefinitionV1 = z.output<typeof EvidenceContractDefinitionV1Schema>;
export type EvidenceContractDefinitionV1Input = z.input<typeof EvidenceContractDefinitionV1Schema>;

/** `sha256:` of the canonical JSON of the parsed definition (D-08): stable across runs. */
export function evidenceContractHash(definition: EvidenceContractDefinitionV1): Sha256 {
  return sha256Canonical(definition);
}

/** Splits `evidence:<key>@<version>`; `null` if malformed. */
export function parseEvidenceContractRef(
  ref: string,
): { readonly key: string; readonly version: string } | null {
  const match = EVIDENCE_REF_PATTERN.exec(ref);
  return match === null ? null : { key: match[1] ?? '', version: match[2] ?? '' };
}

/** JSON Schema (draft 2020-12) of a contract definition, for authors and the PDL editor. */
export function evidenceContractJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(EvidenceContractDefinitionV1Schema, {
    io: 'input',
    unrepresentable: 'any',
  });
}
