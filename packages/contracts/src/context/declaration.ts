import { z } from 'zod';
import {
  ContextContractV1,
  MAX_CONTRACT_ADAPTERS,
  MAX_CONTRACT_FACTS,
  MAX_CONTRACT_SOURCES,
  OptionalDefault,
  DEFAULT_KEY_PATTERN,
  zContractKey,
  zMaxAgeSeconds,
  zOnPolicy,
} from './contract.js';
import type { OnPolicy } from './contract.js';
import { FactFieldType, checkpointFromPdl } from './enums.js';
import type { CheckpointKind } from './enums.js';
import { FACT_PATH_PATTERN, MAX_ENUM_VALUES, MAX_FACT_FIELDS } from './fact-schema.js';
import { zContextRef, zFactName, zSemVer, zSourceKey } from './ids.js';
import type { ContextVersionedRef } from './ids.js';
import { addDetailIssue, contextIssuesOf, detailCheck } from './issues.js';
import type { ContextIssue } from './issues.js';

/**
 * The PDL form of a context contract and its facts: the SRS §8.5 `contextContract` and
 * `contextFacts` blocks (S06 design §4.1.8, the inline contract). `validateContextDeclaration`
 * checks a declaration on its own; `normalizeContextDeclaration` turns it, with what the compiler
 * knows about the procedure and the profile's source declarations, into the registered
 * `ContextContractV1`. Both are pure, so the compiler can call them (IF-14).
 */

const adapterRefs = z.union([
  zContextRef('adapter'),
  z.array(zContextRef('adapter')).min(1).max(MAX_CONTRACT_ADAPTERS),
]);

export const ContextContractDeclV1 = z.strictObject({
  /** Assigned by the compiler when absent (P-05-16). */
  key: zContractKey.optional(),
  version: zSemVer,
  discovery: adapterRefs.optional(),
  /** Optional in shape so a missing one reports `REQUIRED_SOURCE_NOT_AUTHORITATIVE`. */
  authoritativeRecords: adapterRefs.optional(),
  identityMapping: z.enum(['reviewed_stable_ids', 'stable_ids_only']),
  requiredSources: z.array(zSourceKey).max(MAX_CONTRACT_SOURCES),
  optionalSources: z.array(zSourceKey).max(MAX_CONTRACT_SOURCES).optional(),
  prohibitedSources: z
    .array(z.union([zSourceKey, zContextRef('adapter')]))
    .max(MAX_CONTRACT_SOURCES)
    .optional(),
  /** `<field>` (unique across facts) or `<fact>.<field>`. */
  requiredFacts: z.array(z.string().max(129).regex(FACT_PATH_PATTERN)).max(MAX_FACT_FIELDS),
  requiredCoverage: z.literal('COMPLETE_WITHIN_DECLARED_SCOPE'),
  maxAgeSeconds: zMaxAgeSeconds.optional(),
  onIncomplete: zOnPolicy,
  onConflict: zOnPolicy,
  /** Defaults to `context_review_and_hold`. */
  onStale: zOnPolicy.optional(),
  noResultsMeansClear: z
    .boolean()
    .refine(
      (value) => !value,
      detailCheck('NO_RESULTS_MEANS_CLEAR_FORBIDDEN', 'noResultsMeansClear must be false'),
    )
    .meta({ const: false }),
  negativeFactRule: z.literal('approved_coverage_and_source_verification'),
  optionalDefaults: z
    .record(z.string().max(129).regex(DEFAULT_KEY_PATTERN), OptionalDefault)
    .optional(),
  /** Accepted for S06 compatibility: an optional source without data is unknown anyway. */
  optionalSourceDefaults: z
    .record(zSourceKey, z.strictObject({ treatAs: z.literal('unknown') }))
    .optional(),
  background: z.enum(['none', 'app_service_principal']).optional(),
  backgroundSources: z.array(zSourceKey).max(MAX_CONTRACT_SOURCES).optional(),
});
export type ContextContractDeclV1 = z.output<typeof ContextContractDeclV1>;

export const ContextFactFieldDecl = z.strictObject({
  type: FactFieldType,
  values: z.array(z.string().max(64)).min(1).max(MAX_ENUM_VALUES).optional(),
  /** As in the PDL and the fact schema: `null` stands for "not known" (CDR-005). */
  nullable: z.boolean().optional(),
});

export const ContextFactDeclV1 = z.strictObject({
  type: zContextRef('schema'),
  fields: z
    .record(zFactName, ContextFactFieldDecl)
    .refine((fields) => Object.keys(fields).length <= MAX_FACT_FIELDS, {
      error: `At most ${String(MAX_FACT_FIELDS)} fields`,
    }),
  /** Sources this fact reads; `maxAgeSeconds` then applies to them. */
  sources: z.array(zSourceKey).max(MAX_CONTRACT_SOURCES).optional(),
  maxAgeSeconds: zMaxAgeSeconds.optional(),
});
export type ContextFactDeclV1 = z.output<typeof ContextFactDeclV1>;

export const ContextDeclarationV1 = z
  .strictObject({
    contextContract: ContextContractDeclV1,
    contextFacts: z.record(zFactName, ContextFactDeclV1).refine(
      (facts) => {
        const count = Object.keys(facts).length;
        return count >= 1 && count <= MAX_CONTRACT_FACTS;
      },
      `1 to ${String(MAX_CONTRACT_FACTS)} facts`,
    ),
  })
  .superRefine((decl, ctx) => {
    const contract = decl.contextContract;
    const authoritative = asList(contract.authoritativeRecords);
    // S05-DR-033: declared sources need an authoritative adapter; discovery never stands in.
    if (
      authoritative.length === 0 &&
      contract.requiredSources.length + (contract.optionalSources?.length ?? 0) > 0
    ) {
      addDetailIssue(
        ctx,
        ['contextContract', 'authoritativeRecords'],
        'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
        'Declared sources need an authoritative adapter; discovery adapters cannot supply them',
      );
    }
    asList(contract.discovery).forEach((ref, i) => {
      if (authoritative.includes(ref)) {
        addDetailIssue(
          ctx,
          ['contextContract', 'discovery', ...(Array.isArray(contract.discovery) ? [i] : [])],
          'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
          'An adapter is listed as both discovery and authoritative',
        );
      }
    });
    // S05-DR-034.
    const declared = new Set([...contract.requiredSources, ...(contract.optionalSources ?? [])]);
    (contract.prohibitedSources ?? []).forEach((entry, i) => {
      if (declared.has(entry) || authoritative.includes(entry as ContextVersionedRef)) {
        addDetailIssue(
          ctx,
          ['contextContract', 'prohibitedSources', i],
          'SOURCE_BOTH_PROHIBITED_AND_DECLARED',
          'A prohibited source or adapter is also declared',
        );
      }
    });
    // S05-DR-035 in PDL terms: a required fact without its own limit needs the contract's.
    const resolved = resolveRequiredFacts(decl.contextFacts, contract.requiredFacts);
    resolved.unresolved.forEach((i) => {
      addDetailIssue(
        ctx,
        ['contextContract', 'requiredFacts', i],
        null,
        'A required fact names a field no context fact declares (exactly once)',
      );
    });
    if (contract.maxAgeSeconds === undefined) {
      const unbounded = [...resolved.facts].filter(
        (name) => decl.contextFacts[name]?.maxAgeSeconds === undefined,
      );
      if (unbounded.length > 0 || resolved.facts.size === 0) {
        addDetailIssue(
          ctx,
          ['contextContract', 'maxAgeSeconds'],
          'FRESHNESS_UNSPECIFIED',
          'Required facts need maxAgeSeconds on the contract or on each fact',
        );
      }
    }
  });
export type ContextDeclarationV1 = z.output<typeof ContextDeclarationV1>;

function asList(
  value: ContextVersionedRef | ContextVersionedRef[] | undefined,
): ContextVersionedRef[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * The facts whose fields `requiredFacts` names. A bare `<field>` must belong to exactly one
 * fact; `unresolved` lists the indexes of paths that do not resolve.
 */
function resolveRequiredFacts(
  facts: Record<string, ContextFactDeclV1>,
  paths: readonly string[],
): { facts: Set<string>; unresolved: number[] } {
  const required = new Set<string>();
  const unresolved: number[] = [];
  paths.forEach((path, i) => {
    const dot = path.indexOf('.');
    if (dot >= 0) {
      const fact = path.slice(0, dot);
      const field = path.slice(dot + 1);
      if (Object.hasOwn(facts, fact) && Object.hasOwn(facts[fact]?.fields ?? {}, field)) {
        required.add(fact);
      } else {
        unresolved.push(i);
      }
      return;
    }
    const owners = Object.entries(facts).filter(([, f]) => Object.hasOwn(f.fields, path));
    const [owner] = owners;
    if (owners.length === 1 && owner !== undefined) required.add(owner[0]);
    else unresolved.push(i);
  });
  return { facts: required, unresolved };
}

/** Issues of a PDL declaration on its own; `[]` when it is valid. */
export function validateContextDeclaration(value: unknown): ContextIssue[] {
  const parsed = ContextDeclarationV1.safeParse(value);
  return parsed.success ? [] : contextIssuesOf(parsed.error);
}

/** What the compiler and the profile add to a declaration (P-05-16, P-05-09). */
export type ContextDeclarationBinding = {
  /** The contract key when the declaration has none: by default the procedure key. */
  readonly key: string;
  /** PDL `revalidationCheckpoints`, e.g. `run_start` (S05-DR-036). */
  readonly checkpoints: readonly string[];
  /** From PDL `qualificationScope`; `GENERIC` without dimensions when absent. */
  readonly subjectScope?: {
    readonly kind: 'QUALIFICATION_SCOPE' | 'GENERIC';
    readonly dimensions: readonly string[];
  };
  /** Profile source declarations: the adapter each source key reads through. */
  readonly sources: Readonly<Record<string, { readonly adapterRef: string }>>;
};

export type DeclarationNormalization =
  | { readonly ok: true; readonly contract: ContextContractV1 }
  | { readonly ok: false; readonly issues: readonly ContextIssue[] };

const DEFAULT_ON_STALE: OnPolicy = 'context_review_and_hold';

/**
 * Normalizes a PDL declaration into the registered contract model, then validates the result.
 * A source the profile does not declare, or declares on an adapter outside
 * `authoritativeRecords`, is `REQUIRED_SOURCE_NOT_AUTHORITATIVE` (S06 reports it as
 * `CONTEXT_SOURCE_UNSUPPORTED`).
 */
export function normalizeContextDeclaration(
  value: unknown,
  binding: ContextDeclarationBinding,
): DeclarationNormalization {
  const parsed = ContextDeclarationV1.safeParse(value);
  if (!parsed.success) return { ok: false, issues: contextIssuesOf(parsed.error) };
  const { contextContract: decl, contextFacts } = parsed.data;
  const issues: ContextIssue[] = [];

  const authoritative = asList(decl.authoritativeRecords);
  const sourceDecl = (key: string, list: 'requiredSources' | 'optionalSources', i: number) => {
    const adapterRef = Object.hasOwn(binding.sources, key)
      ? binding.sources[key]?.adapterRef
      : undefined;
    if (adapterRef === undefined || !authoritative.includes(adapterRef as ContextVersionedRef)) {
      issues.push({
        path: `contextContract.${list}[${String(i)}]`,
        code: 'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
        message:
          adapterRef === undefined
            ? 'No profile declares this source'
            : 'The source is not read through an authoritative adapter of this contract',
      });
    }
    return { key, adapterRef: adapterRef ?? '' };
  };
  const required = decl.requiredSources.map((key, i) => sourceDecl(key, 'requiredSources', i));
  const optional = (decl.optionalSources ?? []).map((key, i) =>
    sourceDecl(key, 'optionalSources', i),
  );

  const checkpoints: CheckpointKind[] = [];
  binding.checkpoints.forEach((name, i) => {
    const checkpoint = checkpointFromPdl(name);
    if (checkpoint === null) {
      issues.push({
        path: `checkpoints[${String(i)}]`,
        code: null,
        message: 'Unknown revalidation checkpoint',
      });
    } else if (!checkpoints.includes(checkpoint)) {
      checkpoints.push(checkpoint);
    }
  });
  if (issues.length > 0) return { ok: false, issues };

  const requiredFacts = resolveRequiredFacts(contextFacts, decl.requiredFacts).facts;
  const perSource: Record<string, number> = {};
  for (const fact of Object.values(contextFacts)) {
    if (fact.maxAgeSeconds === undefined) continue;
    for (const key of fact.sources ?? []) {
      perSource[key] = Math.min(perSource[key] ?? fact.maxAgeSeconds, fact.maxAgeSeconds);
    }
  }
  const factMaxAges = [...requiredFacts]
    .map((name) => contextFacts[name]?.maxAgeSeconds)
    .filter((age): age is number => age !== undefined);
  const contractMaxAge =
    decl.maxAgeSeconds ?? (factMaxAges.length > 0 ? Math.min(...factMaxAges) : undefined);

  const background = decl.background === 'app_service_principal' ? 'APP_SERVICE_PRINCIPAL' : 'NONE';
  const candidate = {
    schemaVersion: 1,
    key: decl.key ?? binding.key,
    version: decl.version,
    subjectScope: {
      kind: binding.subjectScope?.kind ?? 'GENERIC',
      dimensions: [...(binding.subjectScope?.dimensions ?? [])],
      identityMapping:
        decl.identityMapping === 'stable_ids_only' ? 'STABLE_ID_ONLY' : 'STABLE_ID_OR_REVIEWED',
    },
    sources: { required, optional, prohibited: [...(decl.prohibitedSources ?? [])] },
    discovery: asList(decl.discovery),
    authoritative,
    facts: Object.entries(contextFacts)
      .map(([name, fact]) => ({ name, schemaRef: fact.type, required: requiredFacts.has(name) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    relationshipPaths: [],
    coverage: { required: decl.requiredCoverage },
    freshness: {
      ...(contractMaxAge === undefined ? {} : { maxAgeSeconds: contractMaxAge }),
      ...(Object.keys(perSource).length === 0 ? {} : { perSource }),
    },
    checkpoints,
    onIncomplete: decl.onIncomplete,
    onConflict: decl.onConflict,
    onStale: decl.onStale ?? DEFAULT_ON_STALE,
    noResultsMeansClear: false,
    negativeFactRule: decl.negativeFactRule,
    optionalDefaults: decl.optionalDefaults ?? {},
    evaluationPrincipal: {
      interactive: 'INVOKING_USER',
      background,
      backgroundSources: [...(decl.backgroundSources ?? [])],
    },
  };
  const normalized = ContextContractV1.safeParse(candidate);
  return normalized.success
    ? { ok: true, contract: normalized.data as ContextContractV1 }
    : { ok: false, issues: contextIssuesOf(normalized.error) };
}
