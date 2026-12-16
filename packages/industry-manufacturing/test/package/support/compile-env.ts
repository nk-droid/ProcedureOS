import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { sha256Canonical, type Sha256 } from '@procedureos/contracts';
import { SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '@procedureos/contracts';
import {
  EMPTY_ENVIRONMENT,
  type ActionContent,
  type CompilerOptions,
  type ResolutionEnvironment,
  type SchemaContent,
} from '@procedureos/compiler';
import type { TypedDecl } from '@procedureos/pdl';

/**
 * The resolution environment for compiling the reference procedure in tests. T19-001 (package
 * loader) will build this from the manifest and lock; until then it is assembled here from the
 * package files, the S05 built-in fact schema and a stand-in for the S13 decision action.
 */

export const PACKAGE_ROOT = fileURLToPath(new URL('../../../package/', import.meta.url));
export const PROCEDURE_PATH = `${PACKAGE_ROOT}procedures/scoped-supplier-qualification/1.0.0.pdl.yaml`;
export const CLAUSE_MAP_PATH = fileURLToPath(
  new URL(
    '../../../../../fixtures/manufacturing/sources/confluence/sop-sq-001/clause-map.v1.0.yaml',
    import.meta.url,
  ),
);
export const STORAGE_PATH = CLAUSE_MAP_PATH.replace('clause-map.v1.0.yaml', 'v1.0.storage.xml');

export const PACKAGE_NAME = 'procedureos.manufacturing.supplier-quality';
/** Pinned options for publication compiles (T19-008). */
export const PUBLICATION_OPTIONS: CompilerOptions = {
  purpose: 'PUBLICATION',
  features: [],
  strictness: 'PUBLICATION',
};

type JsonSchema = Record<string, unknown>;

/** A JSON Schema property as a PDL typed declaration (the subset the package schemas use). */
export function declOf(property: JsonSchema): TypedDecl {
  const types = ([] as unknown[]).concat(property['type'] ?? []);
  const nullable = types.includes('null');
  const values = property['enum'];
  if (Array.isArray(values)) return { type: 'enum', values: values as string[] };
  if (types.includes('boolean'))
    return nullable ? { type: 'nullable_boolean' } : { type: 'boolean' };
  if (types.includes('array')) return { type: 'array_of_string', nullable };
  if (types.includes('integer')) return { type: 'integer', nullable };
  if (types.includes('object')) {
    const props = (property['properties'] ?? {}) as Record<string, JsonSchema>;
    const fields = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, declOf(v)]));
    return { type: 'object', nullable, fields };
  }
  const datetime = property['format'] === 'date-time';
  return { type: datetime ? 'datetime_utc' : 'string', nullable };
}

function schemaContent(json: JsonSchema): SchemaContent {
  const props = (json['properties'] ?? {}) as Record<string, JsonSchema>;
  return { fields: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, declOf(v)])) };
}

const read = (path: string) => readFileSync(path, 'utf8');
const resolved = <T>(content: T): { hash: Sha256; content: T } => ({
  hash: sha256Canonical(content),
  content,
});

/** Package schemas other than the fact schema, which the S05 registry provides (IF-14). */
function packageSchemas() {
  const dir = `${PACKAGE_ROOT}schemas/`;
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('scoped-quality-context'))
      .map((f) => [
        `schema:${f.replace(/\.json$/, '')}`,
        resolved(schemaContent(JSON.parse(read(dir + f)) as JsonSchema)),
      ]),
  );
}

function evidenceContracts() {
  const dir = `${PACKAGE_ROOT}evidence/`;
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.yaml'))
      .map((f) => [
        `evidence:${f.replace(/\.yaml$/, '')}`,
        resolved(parse(read(dir + f)) as unknown),
      ]),
  );
}

/** S05 built-in `schema:scoped-quality-context@1.0.0` as compiler field types. */
function factSchema(): SchemaContent {
  const fields: Record<string, TypedDecl> = {};
  for (const [name, spec] of Object.entries(SCOPED_QUALITY_CONTEXT_SCHEMA_V1.fields)) {
    fields[name] =
      spec.type === 'enum'
        ? { type: 'enum', values: [...(spec.values ?? [])] }
        : spec.type === 'nullable_boolean'
          ? { type: 'nullable_boolean' }
          : { type: spec.type, nullable: spec.nullable };
  }
  return { fields };
}

/** Stand-in for the S13 descriptor of `action:qualification.recordScopedDecision@1.0.0`. */
export const RECORD_DECISION_ACTION: ActionContent = {
  inputs: {
    decisionId: { type: 'string', required: true },
    qualificationRequestKey: { type: 'string', required: true },
  },
  outputs: {
    disposition: { type: 'enum', values: ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS'] },
    qualificationRecordId: { type: 'string' },
  },
};

type ClauseMap = { clauses: { clause: string; anchor: string }[] };

/** IF-11 anchor index from the clause map: anchor → snapshot and clause text length. */
export function anchorIndex(
  snapshotId: string,
): Map<string, { snapshotId: string; length: number }> {
  const map = parse(read(CLAUSE_MAP_PATH)) as ClauseMap;
  return new Map(map.clauses.map((c) => [c.anchor, { snapshotId, length: 10_000 }]));
}

export function referenceEnvironment(): ResolutionEnvironment {
  return {
    ...EMPTY_ENVIRONMENT,
    packages: [
      {
        name: PACKAGE_NAME,
        version: '1.0.0',
        integrity: sha256Canonical({ schemas: packageSchemas(), evidence: evidenceContracts() }),
        exports: { schemas: packageSchemas(), evidenceContracts: evidenceContracts() },
      },
    ],
    factSchemas: { 'schema:scoped-quality-context@1.0.0': resolved(factSchema()) },
    actions: {
      'action:qualification.recordScopedDecision@1.0.0': resolved(RECORD_DECISION_ACTION),
    },
    anchors: anchorIndex('snp_01JFD8ZQ4V6M0Z7K3T9W2C5B1A'),
  };
}

export const procedureText = (): string => read(PROCEDURE_PATH);
