import { EvidenceContractDefinitionV1Schema } from '@procedureos/contracts';
import type {
  EvidenceContractDefinitionV1,
  EvidenceFieldSpec,
  EvidenceType,
} from '@procedureos/contracts';

/**
 * The evidence contract as the compiler emits it in the IR (`evidenceContracts[].normalized`,
 * the PDL `EvidenceContractDef`), written structurally so this module does not depend on the PDL
 * package. {@link fromPdlContract} maps it onto the declarative V1 definition the checks read.
 */
export type PdlEvidenceContract = {
  readonly key: string;
  readonly version: string;
  readonly title: string;
  readonly description?: string;
  readonly evidenceTypes: readonly string[];
  readonly fields: Readonly<
    Record<
      string,
      {
        readonly type: string;
        readonly nullable?: boolean;
        readonly required?: boolean;
        readonly values?: readonly string[];
      }
    >
  >;
  readonly acceptableVerificationMethods: readonly string[];
  readonly reviewerRole?: string;
  readonly verifiers?: readonly string[];
  readonly applicability: {
    readonly scopeDimensions: readonly string[];
    readonly subjectRevisionRequired: boolean;
  };
  readonly freshness?: { readonly maxAgeDays?: number; readonly expiryField?: string };
  readonly integrity?: { readonly hashRequired: boolean };
};

/** The IR contract cannot be expressed as a V1 definition (the compiler should have caught it). */
export class ContractMappingError extends Error {
  readonly issues: readonly string[];
  constructor(ref: string, issues: readonly string[]) {
    super(`evidence contract ${ref} is not a valid V1 definition: ${issues.join('; ')}`);
    this.name = 'ContractMappingError';
    this.issues = issues;
  }
}

const SCALAR_TYPES = new Set([
  'string',
  'boolean',
  'integer',
  'decimal',
  'datetime_utc',
  'duration',
  'enum',
]);

function fieldSpec(decl: PdlEvidenceContract['fields'][string]): EvidenceFieldSpec {
  const type = SCALAR_TYPES.has(decl.type) ? (decl.type as EvidenceFieldSpec['type']) : 'json';
  return {
    type,
    required: decl.required ?? true,
    nullable: decl.nullable ?? false,
    ...(type === 'enum' && decl.values !== undefined ? { values: [...decl.values] } : {}),
    restricted: false,
  };
}

/**
 * Maps the PDL contract onto V1. A scope dimension is claimed from the field of the same name
 * (the contract must declare it); `maxAgeDays` is measured from the `observedAt` field when the
 * contract declares one, else from the submission time; a contract with `HUMAN_ATTESTED` and
 * no `reviewerRole` binds reviewers to the `evidence-reviewer` mapping.
 */
export function fromPdlContract(pdl: PdlEvidenceContract): EvidenceContractDefinitionV1 {
  const ref = `evidence:${pdl.key}@${pdl.version}`;
  const methods = pdl.acceptableVerificationMethods;
  const onlyUnverified = methods.every((m) => m === 'SUBMITTED_UNVERIFIED');
  const fields = Object.fromEntries(
    Object.entries(pdl.fields).map(([name, decl]) => [name, fieldSpec(decl)]),
  );
  const observedField = Object.keys(pdl.fields).includes('observedAt') ? 'observedAt' : undefined;
  const freshness =
    pdl.freshness === undefined
      ? undefined
      : {
          ...(pdl.freshness.expiryField === undefined
            ? {}
            : { expiresAtField: pdl.freshness.expiryField }),
          ...(pdl.freshness.maxAgeDays === undefined
            ? {}
            : { maxAgeSeconds: pdl.freshness.maxAgeDays * 86_400 }),
          ...(observedField === undefined ? {} : { observedAtField: observedField }),
        };
  const candidate = {
    schemaVersion: '1',
    ref,
    title: pdl.title,
    ...(pdl.description === undefined ? {} : { description: pdl.description }),
    assurance: onlyUnverified ? 'LOW' : 'STANDARD',
    acceptedTypes: pdl.evidenceTypes.map((t) => t.toUpperCase() as EvidenceType),
    fields,
    scopeBinding: {
      dimensions: pdl.applicability.scopeDimensions.map((dimension) => ({
        dimension,
        claimFrom: `fields.${dimension}`,
      })),
      match: 'EXACT',
    },
    verification: {
      acceptableMethods: [...methods],
      ...(pdl.verifiers === undefined ? {} : { verifiers: [...pdl.verifiers] }),
      ...(methods.includes('HUMAN_ATTESTED')
        ? {
            reviewerAuthority: {
              roleBinding: `role-mapping:${pdl.reviewerRole ?? 'evidence-reviewer'}`,
              permission: 'evidence.assess',
              independence: 'NOT_SUBMITTER',
            },
          }
        : {}),
    },
    ...(freshness === undefined || Object.keys(freshness).length === 0 ? {} : { freshness }),
  };
  const parsed = EvidenceContractDefinitionV1Schema.safeParse(candidate);
  if (!parsed.success) {
    throw new ContractMappingError(
      ref,
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  }
  return parsed.data;
}

/** A field of a package contract as authored (S19 `package/evidence/*.yaml`). */
export type PackageEvidenceField = {
  readonly type: string;
  readonly required?: boolean;
  readonly values?: readonly string[];
  readonly const?: string | number | boolean;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly items?: { readonly type: string };
};

type Localized = string | Readonly<Record<string, string>>;

/**
 * An evidence contract as an installed package authors it (S19 `package/evidence/*.yaml`, checked
 * against the package's own content schema when it is loaded): the V1 shape with localized text,
 * lowercase evidence type tokens, the package's richer field types and claim paths
 * (`fields.<path>`) in `freshness`. Written structurally: this module imports no industry module.
 */
export type PackageEvidenceContract = {
  readonly schemaVersion: '1';
  readonly ref: string;
  readonly title: Localized;
  readonly description?: Localized;
  readonly assurance: string;
  readonly acceptedTypes: readonly string[];
  readonly upload?: { readonly allowed: boolean };
  readonly fields: Readonly<Record<string, PackageEvidenceField>>;
  readonly scopeBinding: {
    readonly dimensions: readonly { readonly dimension: string; readonly claimFrom: string }[];
    readonly match: string;
  };
  readonly verification: {
    readonly acceptableMethods: readonly string[];
    readonly verifiers?: readonly string[];
    readonly autoAcceptOnSourceConfirmed?: boolean;
    readonly reviewerAuthority?: {
      readonly roleBinding: string;
      readonly permission: string;
      readonly independence?: string;
    };
  };
  readonly freshness?: {
    readonly expiresAtField?: string;
    readonly observedAtField?: string;
    readonly maxAgeSeconds?: number;
    readonly reverifyAtCheckpoints?: readonly string[];
  };
  readonly invalidation?: Readonly<Record<string, string>>;
  /** Cross-field rules V1 has no block for; not carried over (the package's own tests prove them). */
  readonly constraints?: readonly unknown[];
  readonly minAccepted?: number;
};

const MAX_TEXT = 4000;
const DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

/** Prefers US English, then English, then the first language the package gives. */
export function localizedText(text: Localized): string {
  if (typeof text === 'string') return text;
  return text['en-US'] ?? text['en'] ?? Object.values(text)[0] ?? '';
}

/**
 * The package's field types as V1 scalars: `text` is a bounded string, `date` a `YYYY-MM-DD`
 * string, `datetime` UTC, references (document, evidence, account, issue) are strings, and
 * objects and arrays are opaque `json` the evidence form shapes. A `const` narrows an enum to it.
 */
function packageFieldSpec(field: PackageEvidenceField): EvidenceFieldSpec {
  const base = { required: field.required ?? false, nullable: false, restricted: false };
  const pattern = field.pattern === undefined ? {} : { pattern: field.pattern };
  const bounded = (max: number | undefined) => ({ maxLength: Math.min(max ?? MAX_TEXT, MAX_TEXT) });
  switch (field.type) {
    case 'string':
    case 'document_ref':
    case 'evidence_ref':
    case 'account_ref':
    case 'issue_ref':
      return {
        ...base,
        type: 'string',
        ...(field.maxLength === undefined ? {} : bounded(field.maxLength)),
        ...pattern,
      };
    case 'text':
      return { ...base, type: 'string', ...bounded(field.maxLength), ...pattern };
    case 'date':
      return { ...base, type: 'string', pattern: DATE_PATTERN };
    case 'datetime':
      return { ...base, type: 'datetime_utc' };
    case 'integer':
    case 'decimal':
    case 'boolean':
      return { ...base, type: field.type };
    case 'enum':
      return {
        ...base,
        type: 'enum',
        values: typeof field.const === 'string' ? [field.const] : [...(field.values ?? [])],
      };
    default:
      return { ...base, type: 'json' };
  }
}

const fieldPath = (claimPath: string | undefined): string | undefined =>
  claimPath?.startsWith('fields.') === true ? claimPath.slice('fields.'.length) : claimPath;

/**
 * Maps an installed package's contract onto V1 (S12 owns the meeting of the formats): text in
 * US English, evidence types upper-cased, field types as {@link packageFieldSpec}, freshness claim
 * paths as field paths. The result is validated as V1, so anything V1 cannot express fails here
 * with field paths instead of being dropped silently; the package `constraints` are not V1 and
 * are the package's to prove.
 */
export function fromPackageContract(pkg: PackageEvidenceContract): EvidenceContractDefinitionV1 {
  const fields = Object.fromEntries(
    Object.entries(pkg.fields).map(([name, field]) => [name, packageFieldSpec(field)]),
  );
  const freshness =
    pkg.freshness === undefined
      ? undefined
      : {
          ...(pkg.freshness.expiresAtField === undefined
            ? {}
            : { expiresAtField: fieldPath(pkg.freshness.expiresAtField) }),
          ...(pkg.freshness.observedAtField === undefined
            ? {}
            : { observedAtField: fieldPath(pkg.freshness.observedAtField) }),
          ...(pkg.freshness.maxAgeSeconds === undefined
            ? {}
            : { maxAgeSeconds: pkg.freshness.maxAgeSeconds }),
          ...(pkg.freshness.reverifyAtCheckpoints === undefined
            ? {}
            : { reverifyAtCheckpoints: [...pkg.freshness.reverifyAtCheckpoints] }),
        };
  const candidate = {
    schemaVersion: '1',
    ref: pkg.ref,
    title: localizedText(pkg.title),
    ...(pkg.description === undefined ? {} : { description: localizedText(pkg.description) }),
    assurance: pkg.assurance,
    acceptedTypes: pkg.acceptedTypes.map((t) => t.toUpperCase()),
    ...(pkg.upload === undefined ? {} : { upload: { allowed: pkg.upload.allowed } }),
    fields,
    scopeBinding: {
      dimensions: pkg.scopeBinding.dimensions.map((d) => ({
        dimension: d.dimension,
        claimFrom: d.claimFrom,
      })),
      match: pkg.scopeBinding.match,
    },
    verification: {
      acceptableMethods: [...pkg.verification.acceptableMethods],
      ...(pkg.verification.verifiers === undefined
        ? {}
        : { verifiers: [...pkg.verification.verifiers] }),
      ...(pkg.verification.autoAcceptOnSourceConfirmed === undefined
        ? {}
        : { autoAcceptOnSourceConfirmed: pkg.verification.autoAcceptOnSourceConfirmed }),
      ...(pkg.verification.reviewerAuthority === undefined
        ? {}
        : { reviewerAuthority: { ...pkg.verification.reviewerAuthority } }),
    },
    ...(freshness === undefined ? {} : { freshness }),
    ...(pkg.invalidation === undefined ? {} : { invalidation: { ...pkg.invalidation } }),
    ...(pkg.minAccepted === undefined ? {} : { minAccepted: pkg.minAccepted }),
  };
  const parsed = EvidenceContractDefinitionV1Schema.safeParse(candidate);
  if (!parsed.success) {
    throw new ContractMappingError(
      pkg.ref,
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  }
  return parsed.data;
}
