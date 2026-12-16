import { sha256Canonical } from '@procedureos/contracts';
import type { FactSchemaV1, Sha256, TenantId, Tx } from '@procedureos/contracts';
import {
  collectReferences,
  createResolutionEnvironment,
  type ResolutionEnvironment,
  type Resolved,
  type SchemaContent,
} from '@procedureos/compiler';
import { DomainRejection } from '@procedureos/kernel';
import type { FactSchemaSource } from '../ports.js';

/**
 * The environment builder (S06 design §5.3.2; T06-034 folded into T06-036, R1 cut): one pass of
 * async port reads before the pure, synchronous compile. Only fact schemas are read in R1; a
 * port that throws is `DEPENDENCY_UNAVAILABLE` and never `REFERENCE_UNRESOLVED`, a ref it does
 * not know stays unresolved and the compiler reports it.
 */

export type BuiltEnvironment = {
  readonly environment: ResolutionEnvironment;
  /** Hash over what the environment answered; part of the dedupe key. */
  readonly digest: Sha256;
};

/** IF-14 fact schema → the compiler's typed fields. */
export function schemaContent(schema: FactSchemaV1): SchemaContent {
  const fields: Record<string, SchemaContent['fields'][string]> = {};
  for (const [name, field] of Object.entries(schema.fields)) {
    fields[name] = {
      type: field.type,
      nullable: field.nullable,
      ...(field.values === undefined ? {} : { values: [...field.values] }),
    };
  }
  return { fields };
}

export async function buildEnvironment(
  tx: Tx,
  tenantId: TenantId,
  document: unknown,
  factSchemas: FactSchemaSource | undefined,
): Promise<BuiltEnvironment> {
  const request = collectReferences(document);
  const found = new Map<string, Resolved<SchemaContent>>();
  for (const ref of request.refs.schema ?? []) {
    let schema: FactSchemaV1 | null;
    try {
      schema =
        factSchemas === undefined ? null : await factSchemas.getFactSchema(tx, tenantId, ref);
    } catch {
      throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'FACT_SCHEMA_REGISTRY' });
    }
    if (schema !== null)
      found.set(ref, { hash: sha256Canonical(schema), content: schemaContent(schema) });
  }
  const environment = createResolutionEnvironment(request, {
    factSchema: (ref) => found.get(ref) ?? null,
  });
  const answered = [...found.entries()]
    .map(([ref, resolved]) => [ref, resolved.hash] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { environment, digest: sha256Canonical({ factSchemas: answered }) };
}
