import { z } from 'zod';
import { sha256Canonical } from '../hash.js';
import type { Sha256 } from '../hash.js';
import { zJsonValue, zSafeText } from '../validation/index.js';
import { CheckpointKind, ContextObjectType, ContextRelationshipType } from './enums.js';
import { contextRef, zContextRef, zFactName, zSemVer, zSourceKey } from './ids.js';
import type { ContextVersionedRef } from './ids.js';
import { addDetailIssue, contextIssuesOf, detailCheck } from './issues.js';
import type { ContextIssue } from './issues.js';

/**
 * Context contracts (CDR-001, CTX-013; S05-DR-030 – DR-041; design §4.2; IF-14). The normalized,
 * registered form a published procedure pins by `cct_` ID and hash (S05-DR-039/040). The PDL
 * form authors write is `ContextDeclarationV1` (declaration.ts), normalized into this one.
 */

/** Seconds a required source's data stays fresh (S05-DR-035). */
export const MAX_AGE_SECONDS_MIN = 1;
export const MAX_AGE_SECONDS_MAX = 86_400;
export const zMaxAgeSeconds = z.number().int().min(MAX_AGE_SECONDS_MIN).max(MAX_AGE_SECONDS_MAX);

/** Bounds of one contract. */
export const MAX_CONTRACT_SOURCES = 20;
export const MAX_CONTRACT_ADAPTERS = 10;
export const MAX_CONTRACT_FACTS = 32;
export const MAX_CONTRACT_DIMENSIONS = 16;

/** `context_review_and_hold`, `block` or `exception_path:<nodeId>` (S05-DR-037). */
export const ON_POLICY_PATTERN =
  /^(?:context_review_and_hold|block|exception_path:[a-zA-Z][a-zA-Z0-9_-]{0,63})$/;
export type OnPolicy = 'context_review_and_hold' | 'block' | `exception_path:${string}`;
export const zOnPolicy = z.string().max(80).regex(ON_POLICY_PATTERN) as unknown as z.ZodType<
  OnPolicy,
  string
>;

/**
 * Contract keys (P-05-16: assigned by the compiler, default the procedure key). They form
 * `context-contract:<key>@<version>`, so they follow the S05-DR-049 key grammar.
 */
export const CONTRACT_KEY_PATTERN = /^[a-z0-9][a-z0-9.-]{0,80}$/;
export const zContractKey = z.string().max(81).regex(CONTRACT_KEY_PATTERN);

/** A source the contract consults through one authoritative adapter. */
export const SourceDecl = z.strictObject({
  key: zSourceKey,
  adapterRef: zContextRef('adapter'),
  maxAgeSeconds: zMaxAgeSeconds.optional(),
});
export type SourceDecl = z.output<typeof SourceDecl>;

/** `<fact>.<field>`, the key of an optional default (S05-DR-038). */
export const DEFAULT_KEY_PATTERN = /^[a-z][a-zA-Z0-9]{0,63}\.[a-z][a-zA-Z0-9]{0,63}$/;

export const OptionalDefault = z.strictObject({
  value: zJsonValue({ maxDepth: 4, maxBytes: 4096 }),
  rationale: zSafeText(2000, { min: 20 }),
});
export type OptionalDefault = z.output<typeof OptionalDefault>;

export const RelationshipPath = z.strictObject({
  from: ContextObjectType,
  via: z.array(ContextRelationshipType).min(1).max(4),
  to: ContextObjectType,
  maxHops: z.union([z.literal(1), z.literal(2)]),
});
export type RelationshipPath = z.output<typeof RelationshipPath>;

const contractShape = z.strictObject({
  schemaVersion: z.literal(1),
  key: zContractKey,
  version: zSemVer,
  subjectScope: z.strictObject({
    kind: z.enum(['QUALIFICATION_SCOPE', 'GENERIC']),
    dimensions: z.array(zFactName).max(MAX_CONTRACT_DIMENSIONS),
    /**
     * `STABLE_ID_OR_REVIEWED`: stable IDs or reviewed mappings establish identity (CDR-002).
     * `STABLE_ID_ONLY` (PDL `stable_ids_only`, S06 §4.1.8) admits stable IDs only.
     */
    identityMapping: z.enum(['STABLE_ID_OR_REVIEWED', 'STABLE_ID_ONLY']),
  }),
  sources: z.strictObject({
    required: z.array(SourceDecl).max(MAX_CONTRACT_SOURCES),
    optional: z.array(SourceDecl).max(MAX_CONTRACT_SOURCES),
    /** Source keys or adapter refs never queried for this contract (S05-DR-034). */
    prohibited: z.array(z.union([zSourceKey, zContextRef('adapter')])).max(MAX_CONTRACT_SOURCES),
  }),
  /** DISCOVERY adapters only. */
  discovery: z.array(zContextRef('adapter')).max(MAX_CONTRACT_ADAPTERS),
  /** AUTHORITATIVE adapters only. */
  authoritative: z.array(zContextRef('adapter')).max(MAX_CONTRACT_ADAPTERS),
  facts: z
    .array(
      z.strictObject({ name: zFactName, schemaRef: zContextRef('schema'), required: z.boolean() }),
    )
    .min(1)
    .max(MAX_CONTRACT_FACTS),
  relationshipPaths: z.array(RelationshipPath).max(16),
  coverage: z.strictObject({ required: z.literal('COMPLETE_WITHIN_DECLARED_SCOPE') }),
  freshness: z.strictObject({
    /** Contract default; each required source must resolve to a value (S05-DR-035). */
    maxAgeSeconds: zMaxAgeSeconds.optional(),
    perSource: z.record(zSourceKey, zMaxAgeSeconds).optional(),
  }),
  checkpoints: z.array(CheckpointKind).min(1).max(4),
  onIncomplete: zOnPolicy,
  onConflict: zOnPolicy,
  onStale: zOnPolicy,
  /** Literal `false` (S05-DR-031): an empty result never means "clear". */
  noResultsMeansClear: z
    .boolean()
    .refine(
      (value) => !value,
      detailCheck('NO_RESULTS_MEANS_CLEAR_FORBIDDEN', 'noResultsMeansClear must be false'),
    )
    .meta({ const: false }),
  negativeFactRule: z.literal('approved_coverage_and_source_verification'),
  /** Keyed `<fact>.<field>`; optional facts only (S05-DR-038). */
  optionalDefaults: z.record(z.string().max(129).regex(DEFAULT_KEY_PATTERN), OptionalDefault),
  evaluationPrincipal: z.strictObject({
    interactive: z.literal('INVOKING_USER'),
    background: z.enum(['NONE', 'APP_SERVICE_PRINCIPAL']),
    backgroundSources: z.array(zSourceKey).max(MAX_CONTRACT_SOURCES),
  }),
});

type Shape = z.output<typeof contractShape>;

export const ContextContractV1 = contractShape.superRefine((contract, ctx) => {
  contractProblems(contract, (path, code, message) => {
    addDetailIssue(ctx, path, code, message);
  });
});

/** The parsed contract before `noResultsMeansClear` is narrowed to `false`. */
export type ContextContractShape = z.output<typeof ContextContractV1>;

/** A registered context contract. `noResultsMeansClear` is always `false`. */
export type ContextContractV1 = Omit<ContextContractShape, 'noResultsMeansClear'> & {
  readonly noResultsMeansClear: false;
};

type Report = (path: PropertyKey[], code: ContextIssue['code'], message: string) => void;

/** Cross-field rules of S05-DR-033 – DR-041 that need no registry lookup. */
function contractProblems(contract: Shape, report: Report): void {
  const declared = [
    ...contract.sources.required.map((s, i) => ({ s, path: ['sources', 'required', i] })),
    ...contract.sources.optional.map((s, i) => ({ s, path: ['sources', 'optional', i] })),
  ];
  const keys = new Set<string>();
  for (const { s, path } of declared) {
    if (keys.has(s.key)) report([...path, 'key'], null, 'Source keys are declared once');
    keys.add(s.key);
  }

  // S05-DR-034: prohibited sources and adapters are never declared.
  const declaredAdapters = new Set(declared.map(({ s }) => s.adapterRef as string));
  contract.sources.prohibited.forEach((entry, i) => {
    if (keys.has(entry) || declaredAdapters.has(entry)) {
      report(
        ['sources', 'prohibited', i],
        'SOURCE_BOTH_PROHIBITED_AND_DECLARED',
        'A prohibited source or adapter is also declared',
      );
    }
  });

  // S05-DR-033: declared sources read through authoritative adapters; discovery stays apart.
  const authoritative = new Set<string>(contract.authoritative);
  contract.discovery.forEach((ref, i) => {
    if (authoritative.has(ref)) {
      report(
        ['discovery', i],
        'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
        'An adapter is listed as both discovery and authoritative',
      );
    }
  });
  for (const { s, path } of declared) {
    if (!authoritative.has(s.adapterRef)) {
      report(
        [...path, 'adapterRef'],
        'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
        'A declared source must use an adapter listed as authoritative',
      );
    }
  }

  // S05-DR-035: every required source resolves to a freshness limit.
  const perSource = contract.freshness.perSource ?? {};
  for (const key of Object.keys(perSource)) {
    if (!keys.has(key)) {
      report(['freshness', 'perSource', key], null, 'Freshness overrides name declared sources');
    }
  }
  contract.sources.required.forEach((s, i) => {
    if (resolvedMaxAge(contract, s) === undefined) {
      report(
        ['sources', 'required', i],
        'FRESHNESS_UNSPECIFIED',
        'A required source has no maxAgeSeconds and the contract has no default',
      );
    }
  });
  if (contract.sources.required.length === 0 && contract.freshness.maxAgeSeconds === undefined) {
    report(
      ['freshness', 'maxAgeSeconds'],
      'FRESHNESS_UNSPECIFIED',
      'A contract without required sources needs a default maxAgeSeconds',
    );
  }

  // Facts are named once; defaults target optional facts only (S05-DR-038).
  const facts = new Map<string, boolean>();
  contract.facts.forEach((fact, i) => {
    if (facts.has(fact.name)) report(['facts', i, 'name'], null, 'Fact names are declared once');
    facts.set(fact.name, fact.required);
  });
  for (const key of Object.keys(contract.optionalDefaults)) {
    const required = facts.get(key.split('.')[0] ?? '');
    if (required === undefined) {
      report(['optionalDefaults', key], null, 'A default names a declared fact');
    } else if (required) {
      report(
        ['optionalDefaults', key],
        'DEFAULT_ON_REQUIRED_FACT',
        'Defaults never apply to required facts',
      );
    }
  }

  if (new Set(contract.checkpoints).size !== contract.checkpoints.length) {
    report(['checkpoints'], null, 'Checkpoints are listed once');
  }
  if (new Set(contract.subjectScope.dimensions).size !== contract.subjectScope.dimensions.length) {
    report(['subjectScope', 'dimensions'], null, 'Dimensions are listed once');
  }

  // S05-DR-041: background sources are declared sources, and only with a background principal.
  const principal = contract.evaluationPrincipal;
  principal.backgroundSources.forEach((key, i) => {
    if (!keys.has(key)) {
      report(
        ['evaluationPrincipal', 'backgroundSources', i],
        null,
        'Background sources are declared',
      );
    }
  });
  if (principal.background === 'NONE' && principal.backgroundSources.length > 0) {
    report(
      ['evaluationPrincipal', 'backgroundSources'],
      null,
      'Background sources need background APP_SERVICE_PRINCIPAL',
    );
  }
}

/** The freshness limit that applies to a source: override, source, then contract default. */
export function resolvedMaxAge(
  contract: Pick<ContextContractShape, 'freshness'>,
  source: SourceDecl,
): number | undefined {
  return (
    contract.freshness.perSource?.[source.key] ??
    source.maxAgeSeconds ??
    contract.freshness.maxAgeSeconds
  );
}

/** `context-contract:<key>@<version>`. */
export function contractRefOf(
  contract: Pick<ContextContractShape, 'key' | 'version'>,
): ContextVersionedRef {
  return contextRef('context-contract', contract.key, contract.version);
}

/** JCS hash of the normalized contract (S05-DR-039). */
export function contractHashOf(contract: ContextContractV1): Sha256 {
  return sha256Canonical(contract);
}

export type ContractParse =
  | { readonly ok: true; readonly contract: ContextContractV1 }
  | { readonly ok: false; readonly issues: readonly ContextIssue[] };

/** Parses a contract and reports detail-coded issues instead of throwing. */
export function parseContextContract(value: unknown): ContractParse {
  const parsed = ContextContractV1.safeParse(value);
  return parsed.success
    ? { ok: true, contract: parsed.data as ContextContractV1 }
    : { ok: false, issues: contextIssuesOf(parsed.error) };
}
