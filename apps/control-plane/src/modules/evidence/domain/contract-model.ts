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
