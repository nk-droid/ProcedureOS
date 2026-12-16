import { sha256Canonical, type Sha256 } from '@procedureos/contracts';
import {
  DEFERRED_INTEGRITY,
  objectOf,
  typeOfDecl,
  type Diagnostic,
  type ExprType,
  type PdlDocument,
  type RangeResolver,
  type ScopeLookups,
  type TypedDecl,
} from '@procedureos/pdl';
import { compilerDiagnostic } from '../diagnostics.js';
import type { RouteClass } from '../normalize/normalize.js';
import type { ReferenceRequest } from './collect-references.js';
import type { ResolutionEnvironment, SchemaContent } from './environment.js';

/** Resolution stage (design §5.1 step 4, T06-018). */
export type Resolution = {
  readonly diagnostics: readonly Diagnostic[];
  /** Typed views for the expression checker (fact, output and form schemas, action outputs). */
  readonly lookups: ScopeLookups;
  /** Route classes declared by a decision output schema. */
  readonly routeClasses: (schemaRef: string) => Readonly<Record<string, RouteClass>>;
  readonly unresolved: ReadonlySet<string>;
  /** The first origin of a reference (inline, then packages, then registries). */
  readonly entry: (ref: string) => Origin | undefined;
  /** Every resolved reference the document uses, sorted by ref (IR `dependencies.refs`). */
  readonly dependencies: readonly ResolvedDependency[];
};

export type Origin = { readonly origin: string; readonly hash: Sha256; readonly content: unknown };

export type ResolvedDependency = {
  readonly ref: string;
  readonly kind: string;
  readonly contentHash: Sha256;
  readonly origin: string;
};

const UNCHECKED_KINDS = new Set(['procedure', 'template']);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectOrigins(document: PdlDocument, env: ResolutionEnvironment): Map<string, Origin[]> {
  const origins = new Map<string, Origin[]>();
  const add = (ref: string, origin: string, hash: Sha256, content: unknown) => {
    const list = origins.get(ref) ?? [];
    list.push({ origin, hash, content });
    origins.set(ref, list);
  };
  for (const contract of document.evidenceContracts ?? []) {
    add(
      `evidence:${contract.key}@${contract.version}`,
      'INLINE',
      sha256Canonical(contract),
      contract,
    );
  }
  for (const schema of document.schemas ?? []) {
    const { key, version } = schema;
    if (typeof key === 'string' && typeof version === 'string') {
      add(`schema:${key}@${version}`, 'INLINE', sha256Canonical(schema), schema);
    }
  }
  for (const form of document.forms ?? []) {
    if (form.version !== undefined) {
      add(`form:${form.id}@${form.version}`, 'INLINE', sha256Canonical(form), form);
    }
  }
  for (const pkg of env.packages) {
    const origin = `PACKAGE:${pkg.name}@${pkg.version}`;
    const groups = [
      pkg.exports.schemas,
      pkg.exports.evidenceContracts,
      pkg.exports.forms,
      pkg.exports.actions,
    ];
    for (const group of groups) {
      for (const [ref, resolved] of Object.entries(group ?? {})) {
        add(ref, origin, resolved.hash, resolved.content);
      }
    }
  }
  const registries = [env.factSchemas, env.contracts, env.actions, env.adapters ?? {}];
  for (const registry of registries) {
    for (const [ref, resolved] of Object.entries(registry)) {
      add(ref, 'REGISTRY', resolved.hash, resolved.content);
    }
  }
  return origins;
}

export function resolveReferences(
  document: PdlDocument,
  request: ReferenceRequest,
  env: ResolutionEnvironment,
  sourceMap?: RangeResolver,
): Resolution {
  const diagnostics: Diagnostic[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  for (const entry of request.imports) {
    const params = { package: entry.package, version: entry.version };
    const pkg = env.packages.find((p) => p.name === entry.package && p.version === entry.version);
    if (pkg === undefined) {
      diagnostics.push(compilerDiagnostic('IMPORT_UNRESOLVED', { ...at(entry.pointer), params }));
    } else if (entry.integrity === DEFERRED_INTEGRITY) {
      diagnostics.push(
        compilerDiagnostic('IMPORT_INTEGRITY_DEFERRED', {
          ...at(entry.pointer),
          params: { ...params, resolved: pkg.integrity },
        }),
      );
    } else if (entry.integrity !== pkg.integrity) {
      diagnostics.push(
        compilerDiagnostic('IMPORT_INTEGRITY_MISMATCH', {
          ...at(`${entry.pointer}/integrity`),
          params: { ...params, declared: entry.integrity, resolved: pkg.integrity },
        }),
      );
    }
  }

  const origins = collectOrigins(document, env);
  const unresolved = new Set<string>();
  const ambiguous = new Set<string>();
  for (const use of request.uses) {
    if (UNCHECKED_KINDS.has(use.kind) || (use.kind === 'adapter' && env.adapters === null))
      continue;
    const found = origins.get(use.ref) ?? [];
    if (found.length === 0) {
      unresolved.add(use.ref);
      const code = use.kind === 'action' ? 'ACTION_UNRESOLVED' : 'REFERENCE_UNRESOLVED';
      diagnostics.push(compilerDiagnostic(code, { ...at(use.pointer), params: { ref: use.ref } }));
    } else if (new Set(found.map((o) => o.hash)).size > 1 && !ambiguous.has(use.ref)) {
      ambiguous.add(use.ref);
      const names = [...new Set(found.map((o) => o.origin))].sort().join(', ');
      diagnostics.push(
        compilerDiagnostic('REFERENCE_AMBIGUOUS', {
          ...at(use.pointer),
          params: { ref: use.ref, origins: names },
        }),
      );
    }
  }

  const content = (ref: string) => origins.get(ref)?.[0]?.content;
  const section = (ref: string, key: string): Readonly<Record<string, unknown>> | undefined => {
    const value = content(ref);
    const fields = isRecord(value) ? value[key] : undefined;
    return isRecord(fields) ? fields : undefined;
  };
  const typed = (ref: string, key: string): Record<string, ExprType> | undefined => {
    const fields = section(ref, key);
    return fields === undefined ? undefined : fieldsAsTypes(fields, lookups);
  };
  const lookups: ScopeLookups = {
    schema: (ref) => {
      const fields = typed(ref, 'fields');
      return fields === undefined ? undefined : { ...objectOf(fields), schemaRef: ref };
    },
    form: (ref) => typed(ref, 'fields'),
    actionOutputs: (ref) => typed(ref, 'outputs'),
  };
  const routeClasses = (ref: string): Readonly<Record<string, RouteClass>> => {
    const value = content(ref) as SchemaContent | undefined;
    const out: Record<string, RouteClass> = {};
    for (const [route, routeClass] of Object.entries(
      isRecord(value) ? (value.routeClasses ?? {}) : {},
    )) {
      out[route] = routeClass.toUpperCase() as RouteClass;
    }
    return out;
  };
  const entry = (ref: string) => origins.get(ref)?.[0];
  const dependencies = new Map<string, ResolvedDependency>();
  for (const use of request.uses) {
    const found = entry(use.ref);
    if (found !== undefined && !dependencies.has(use.ref)) {
      dependencies.set(use.ref, {
        ref: use.ref,
        kind: use.kind,
        contentHash: found.hash,
        origin: found.origin,
      });
    }
  }
  const sorted = [...dependencies.values()].sort((a, b) => (a.ref < b.ref ? -1 : 1));
  return { diagnostics, lookups, routeClasses, unresolved, entry, dependencies: sorted };
}

function fieldsAsTypes(
  fields: Readonly<Record<string, unknown>>,
  lookups: ScopeLookups,
): Record<string, ExprType> {
  const out: Record<string, ExprType> = {};
  for (const [name, decl] of Object.entries(fields)) {
    if (isRecord(decl) && typeof decl['type'] === 'string') {
      out[name] = typeOfDecl(decl as TypedDecl, lookups, false);
    }
  }
  return out;
}
