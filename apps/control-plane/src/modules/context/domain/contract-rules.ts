import {
  contractHashOf,
  contractRefOf,
  formatIssuePath,
  parseContextContract,
} from '@procedureos/contracts';
import type {
  ContextContractV1,
  ContextIssue,
  ContextSourceDeclaration,
  ContextValidationDetailCode,
  ContextVersionedRef,
  FactSchemaV1,
  RegisteredAdapter,
  Sha256,
} from '@procedureos/contracts';

/**
 * Registry-backed contract validation (S05 design §4.1 `validateContract`, T05-005 step 2): the
 * rules `ContextContractV1` cannot check alone because they need the adapters, source
 * declarations and fact schemas the registry knows. Pure: the caller supplies the view.
 */

/** What the registry knows when it validates a contract. */
export type RegistryView = {
  /** Registered adapters by ref (S05-DR-063). */
  readonly adapters: ReadonlyMap<string, RegisteredAdapter>;
  /** Source declarations of the active context profiles by key (P-05-09). */
  readonly sources: ReadonlyMap<string, ContextSourceDeclaration>;
  /** The tenant's fact schemas, built-ins included, by ref. */
  readonly factSchemas: ReadonlyMap<string, FactSchemaV1>;
};

export type ContractValidation =
  | {
      readonly ok: true;
      readonly contract: ContextContractV1;
      readonly ref: ContextVersionedRef;
      readonly hash: Sha256;
    }
  | { readonly ok: false; readonly issues: readonly ContextIssue[] };

const issue = (
  path: readonly PropertyKey[],
  code: ContextValidationDetailCode | null,
  message: string,
): ContextIssue => ({ path: formatIssuePath(path), code, message });

/** The registry rules for an already well-formed contract. */
export function registryProblems(contract: ContextContractV1, view: RegistryView): ContextIssue[] {
  const issues: ContextIssue[] = [];
  const known = (ref: string, path: readonly PropertyKey[]): RegisteredAdapter | undefined => {
    const adapter = view.adapters.get(ref);
    if (adapter === undefined) issues.push(issue(path, 'ADAPTER_UNKNOWN', 'Unknown adapter'));
    return adapter;
  };

  contract.authoritative.forEach((ref, i) => {
    const adapter = known(ref, ['authoritative', i]);
    if (adapter !== undefined && adapter.kind !== 'AUTHORITATIVE') {
      issues.push(
        issue(
          ['authoritative', i],
          'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
          'A DISCOVERY adapter cannot be authoritative',
        ),
      );
    }
  });
  contract.discovery.forEach((ref, i) => {
    const adapter = known(ref, ['discovery', i]);
    if (adapter !== undefined && adapter.kind !== 'DISCOVERY') {
      issues.push(issue(['discovery', i], null, 'Only DISCOVERY adapters discover'));
    }
  });

  const sources = [
    ...contract.sources.required.map((s, i) => ({ s, required: true, path: ['required', i] })),
    ...contract.sources.optional.map((s, i) => ({ s, required: false, path: ['optional', i] })),
  ];
  for (const { s, required, path } of sources) {
    const at = ['sources', ...path];
    const declared = view.sources.get(s.key);
    if (declared === undefined) {
      issues.push(issue([...at, 'key'], null, 'No context profile declares this source'));
    } else if (declared.adapterRef !== s.adapterRef) {
      issues.push(
        issue([...at, 'adapterRef'], null, 'The source is declared with another adapter'),
      );
    }
    // Listed in `authoritative` (checked above when unknown); a required source also needs an
    // adapter that can assert completeness (S05-DR-033, -060).
    const adapter = view.adapters.get(s.adapterRef);
    if (
      required &&
      adapter !== undefined &&
      (adapter.kind !== 'AUTHORITATIVE' || !adapter.capabilities.supportsCompletenessAssertion)
    ) {
      issues.push(
        issue(
          [...at, 'adapterRef'],
          'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
          'A required source needs an authoritative adapter that asserts completeness',
        ),
      );
    }
  }

  const schemaOf = new Map<string, FactSchemaV1>();
  contract.facts.forEach((fact, i) => {
    const schema = view.factSchemas.get(fact.schemaRef);
    if (schema === undefined) {
      issues.push(issue(['facts', i, 'schemaRef'], 'SCHEMA_UNKNOWN', 'Unknown fact schema'));
    } else {
      schemaOf.set(fact.name, schema);
    }
  });

  // S05-DR-038: a default names a field of its fact's schema (the contract checked the fact).
  for (const key of Object.keys(contract.optionalDefaults)) {
    const [fact = '', field = ''] = key.split('.');
    const schema = schemaOf.get(fact);
    if (schema !== undefined && (field === 'state' || !Object.hasOwn(schema.fields, field))) {
      issues.push(
        issue(['optionalDefaults', key], null, 'A default names a field of the fact schema'),
      );
    }
  }
  return issues;
}

/** Parses the contract, then applies the registry rules. */
export function validateContractWith(value: unknown, view: RegistryView): ContractValidation {
  const parsed = parseContextContract(value);
  if (!parsed.ok) return parsed;
  const issues = registryProblems(parsed.contract, view);
  return issues.length > 0
    ? { ok: false, issues }
    : {
        ok: true,
        contract: parsed.contract,
        ref: contractRefOf(parsed.contract),
        hash: contractHashOf(parsed.contract),
      };
}

/** `fact_schema_refs` and `adapter_refs` of a contract row: distinct and sorted. */
export function contractRefsOf(contract: ContextContractV1): {
  readonly factSchemaRefs: readonly string[];
  readonly adapterRefs: readonly string[];
} {
  const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
  return {
    factSchemaRefs: sorted(contract.facts.map((f) => f.schemaRef)),
    adapterRefs: sorted([...contract.discovery, ...contract.authoritative]),
  };
}
