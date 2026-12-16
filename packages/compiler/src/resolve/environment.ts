import type { Sha256 } from '@procedureos/contracts';
import type { TypedDecl } from '@procedureos/pdl';
import type { ReferenceRequest } from './collect-references.js';

/**
 * The resolution environment (design §4.11.1, §5.3.2; R1 cut: a single package closure and no
 * lockfile). The control-plane builds it from its ports; the compiler only reads it, so a
 * compilation is a pure function of document, environment and options.
 */

export type Resolved<T> = { readonly hash: Sha256; readonly content: T };

/** A type schema: fact schemas (IF-14) and decision output schemas. */
export type SchemaContent = {
  readonly fields: Readonly<Record<string, TypedDecl>>;
  /** Decision output schemas may classify routes (S06-DR-044). */
  readonly routeClasses?: Readonly<Record<string, 'proceed' | 'review' | 'hold'>>;
};

export type FormContent = { readonly fields: Readonly<Record<string, TypedDecl>> };
export type ActionContent = {
  /** Parameters; `required` ones need a binding (S06-AC-013). */
  readonly inputs?: Readonly<Record<string, TypedDecl & { readonly required?: boolean }>>;
  readonly outputs?: Readonly<Record<string, TypedDecl>>;
};

export type ResolvedPackage = {
  readonly name: string;
  readonly version: string;
  readonly integrity: Sha256;
  readonly exports: {
    readonly schemas?: Readonly<Record<string, Resolved<SchemaContent>>>;
    readonly evidenceContracts?: Readonly<Record<string, Resolved<unknown>>>;
    readonly forms?: Readonly<Record<string, Resolved<FormContent>>>;
    readonly actions?: Readonly<Record<string, Resolved<ActionContent>>>;
  };
};

export type ResolutionEnvironment = {
  readonly packages: readonly ResolvedPackage[];
  /** Fact schemas from the context-contract catalog (S05 over IF-14), keyed by `schema:` ref. */
  readonly factSchemas: Readonly<Record<string, Resolved<SchemaContent>>>;
  readonly contracts: Readonly<Record<string, Resolved<unknown>>>;
  /** Null skips adapter checks. */
  readonly adapters: Readonly<Record<string, Resolved<unknown>>> | null;
  readonly actions: Readonly<Record<string, Resolved<ActionContent>>>;
  /** Tenant inputs, diagnostics only; null skips the check. */
  readonly roleMappingKeys: readonly string[] | null;
  readonly anchors: ReadonlyMap<
    string,
    { readonly snapshotId: string; readonly length: number }
  > | null;
};

/** Injected, synchronous lookups; `null` means "not found" (design §5.3.2). */
export type EnvironmentLookups = {
  readonly package?: (name: string, version: string) => ResolvedPackage | null;
  readonly factSchema?: (ref: string) => Resolved<SchemaContent> | null;
  readonly contract?: (ref: string) => Resolved<unknown> | null;
  readonly adapter?: (ref: string) => Resolved<unknown> | null;
  readonly action?: (ref: string) => Resolved<ActionContent> | null;
  readonly roleMappingKeys?: readonly string[] | null;
  readonly anchors?: ResolutionEnvironment['anchors'];
};

export const EMPTY_ENVIRONMENT: ResolutionEnvironment = {
  packages: [],
  factSchemas: {},
  contracts: {},
  adapters: null,
  actions: {},
  roleMappingKeys: null,
  anchors: null,
};

function lookupAll<T>(
  refs: readonly string[] | undefined,
  lookup: ((ref: string) => T | null) | undefined,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const ref of refs ?? []) {
    const found = lookup?.(ref) ?? null;
    if (found !== null) out[ref] = found;
  }
  return out;
}

/** Builds an environment for `request` from injected lookups (also the test fixture builder). */
export function createResolutionEnvironment(
  request: ReferenceRequest,
  lookups: EnvironmentLookups,
): ResolutionEnvironment {
  const packages: ResolvedPackage[] = [];
  for (const entry of request.imports) {
    const found = lookups.package?.(entry.package, entry.version) ?? null;
    if (found !== null) packages.push(found);
  }
  return {
    packages,
    factSchemas: lookupAll(request.refs.schema, lookups.factSchema),
    contracts: lookupAll(request.refs['context-contract'], lookups.contract),
    adapters:
      lookups.adapter === undefined ? null : lookupAll(request.refs.adapter, lookups.adapter),
    actions: lookupAll(request.refs.action, lookups.action),
    roleMappingKeys: lookups.roleMappingKeys ?? null,
    anchors: lookups.anchors ?? null,
  };
}
