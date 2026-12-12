import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { AuditPayloadRegistry } from '../audit/payload-registry.js';
import { repoRoot } from './postgres.js';

/**
 * The data catalog (`docs/security/data-catalog.yaml`, S01-DR-058) for contract tests: the
 * cross-check that registered audit payload schemas carry no `RESTRICTED` field (S02-DR-077,
 * S02-AC-019 part, S02 design §3.10). The catalog classifies tables and columns, not payload
 * fields, so a payload field is `RESTRICTED` when its name matches a column the catalog classifies
 * `RESTRICTED` (by its own class or its table's), compared case- and separator-insensitively
 * (`restrictedPayload` ~ `restricted_payload`). The check grows with the catalog: S22, its owner,
 * adds columns and the suite picks them up.
 */

export const DATA_CLASSES = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

const DataClassSchema = z.enum(DATA_CLASSES);

const CatalogColumn = z.looseObject({
  name: z.string().min(1),
  /** Unlisted or unclassified columns take the table class. */
  classification: DataClassSchema.optional(),
});

const CatalogTable = z.looseObject({
  table: z.string().min(1),
  schema: z.string().min(1),
  classification: DataClassSchema,
  mutability: z.enum(['M', 'I', 'A']),
  columns: z.array(CatalogColumn).optional(),
});

const Catalog = z.looseObject({
  version: z.number().int(),
  tables: z.array(CatalogTable).min(1),
});

export type DataCatalog = z.infer<typeof Catalog>;
export type CatalogTable = z.infer<typeof CatalogTable>;

export const DATA_CATALOG_PATH = 'docs/security/data-catalog.yaml';

/** Parses the catalog; a missing or malformed catalog throws, failing the suite. */
export function loadDataCatalog(path: string = join(repoRoot(), DATA_CATALOG_PATH)): DataCatalog {
  return Catalog.parse(parse(readFileSync(path, 'utf8')));
}

/** A column the catalog classifies `RESTRICTED`, as `table.column`. */
export function restrictedColumns(catalog: DataCatalog): string[] {
  return catalog.tables.flatMap((t) =>
    (t.columns ?? [])
      .filter((c) => (c.classification ?? t.classification) === 'RESTRICTED')
      .map((c) => `${t.table}.${c.name}`),
  );
}

/** The catalog's own rules for the audit store: no `RESTRICTED` column, append-only. */
export function auditStoreCatalogProblems(catalog: DataCatalog): string[] {
  const audit = catalog.tables.filter((t) => t.table === 'audit_events');
  const [table] = audit;
  if (audit.length !== 1 || table === undefined) return ['audit_events is not catalogued once'];
  const problems: string[] = [];
  if (table.classification === 'RESTRICTED') problems.push('audit_events is RESTRICTED');
  if (table.mutability !== 'A') problems.push('audit_events is not append-only (A)');
  const payload = table.columns?.find((c) => c.name === 'payload');
  if (payload === undefined) problems.push('audit_events.payload is not catalogued');
  for (const column of restrictedColumns({ ...catalog, tables: [table] })) {
    problems.push(`${column} is RESTRICTED (S02-DR-077)`);
  }
  return problems;
}

type JsonSchemaNode = {
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>;
  readonly additionalProperties?: JsonSchemaNode | boolean;
  /** Draft 2020-12, as `z.toJSONSchema` emits: one schema; tuples use `prefixItems`. */
  readonly items?: JsonSchemaNode | boolean;
  readonly prefixItems?: readonly JsonSchemaNode[];
  readonly anyOf?: readonly JsonSchemaNode[];
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly allOf?: readonly JsonSchemaNode[];
  readonly $defs?: Readonly<Record<string, JsonSchemaNode>>;
};

function collect(node: JsonSchemaNode | boolean | undefined, path: string, out: Set<string>) {
  if (node === undefined || typeof node === 'boolean') return;
  for (const [name, child] of Object.entries(node.properties ?? {})) {
    const field = path === '' ? name : `${path}.${name}`;
    out.add(field);
    collect(child, field, out);
  }
  collect(node.additionalProperties, `${path}.*`, out);
  collect(node.items, `${path}[]`, out);
  for (const item of node.prefixItems ?? []) collect(item, `${path}[]`, out);
  for (const branch of [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]) {
    collect(branch, path, out);
  }
  for (const [name, def] of Object.entries(node.$defs ?? {})) collect(def, `$defs.${name}`, out);
}

/** Every field path a payload schema can produce, e.g. `principal.id`, `items[].name`. */
export function schemaFieldPaths(schema: z.ZodType): string[] {
  const json = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' });
  const out = new Set<string>();
  collect(json as JsonSchemaNode, '', out);
  return [...out].sort();
}

const normalized = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The last property name of a field path, e.g. `principal.id` → `id`. */
const leaf = (path: string) => path.split('.').at(-1)?.replace(/\[\]$/, '') ?? path;

/** An audit payload field the catalog classifies `RESTRICTED`. */
export type RestrictedAuditField = {
  /** The registered key, e.g. `assignRole@1`. */
  readonly schema: string;
  readonly field: string;
  /** The catalogued column it matches, `table.column`. */
  readonly column: string;
};

/**
 * Fields of registered audit payload schemas (`<action>@<n>`) that the catalog classifies
 * `RESTRICTED` (S02-DR-077); the contract test expects none.
 */
export function restrictedAuditPayloadFields(
  payloads: Pick<AuditPayloadRegistry, 'entries'>,
  catalog: DataCatalog,
): RestrictedAuditField[] {
  const restricted = new Map<string, string>();
  for (const column of restrictedColumns(catalog)) {
    const name = column.slice(column.lastIndexOf('.') + 1);
    restricted.set(normalized(name), column);
  }
  const found: RestrictedAuditField[] = [];
  for (const [schema, zod] of payloads.entries()) {
    for (const field of schemaFieldPaths(zod)) {
      const column = restricted.get(normalized(leaf(field)));
      if (column !== undefined) found.push({ schema, field, column });
    }
  }
  return found;
}
