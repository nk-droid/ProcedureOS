import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Canonical } from '@procedureos/contracts';
import type { Sha256 } from '@procedureos/contracts';
import type { ActionContent, ResolvedPackage, SchemaContent } from '@procedureos/compiler';
import { repoRoot } from '@procedureos/kernel/testing';
import { parsePdl } from '@procedureos/pdl';
import type { TypedDecl } from '@procedureos/pdl';
import type { CompileCatalog } from '../../../src/modules/compiler/index.js';

/*
 * The S19 reference package (packages/industry-manufacturing/package) as the compiler's installed
 * catalog, until the T19-001 package loader provides one. Mirrors the package's own test
 * environment (test/package/support/compile-env.ts): package schemas and evidence contracts of
 * 1.0.0 and 1.1.0, and a stand-in for the S13 decision action's descriptor.
 */

const PACKAGE_ROOT = join(repoRoot(), 'packages/industry-manufacturing/package');
const PACKAGE_NAME = 'procedureos.manufacturing.supplier-quality';
const SOP_ROOT = join(repoRoot(), 'fixtures/manufacturing/sources/confluence/sop-sq-001');

export const STORAGE_PATH = join(SOP_ROOT, 'v1.0.storage.xml');
const PROCEDURES = join(PACKAGE_ROOT, 'procedures/scoped-supplier-qualification');

/** The reference procedure's PDL as JSON (what the designer saves). */
export function procedureDocument(version: '1.0.0' | '1.1.0' = '1.0.0'): unknown {
  const parsed = parsePdl(readFileSync(join(PROCEDURES, `${version}.pdl.yaml`), 'utf8'));
  if (!parsed.ok) throw new Error(`the reference procedure ${version} does not parse`);
  return JSON.parse(JSON.stringify(parsed.value)) as unknown;
}

type JsonSchema = Record<string, unknown>;

function declOf(property: JsonSchema): TypedDecl {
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
  return { type: property['format'] === 'date-time' ? 'datetime_utc' : 'string', nullable };
}

const resolved = <T>(content: T): { hash: Sha256; content: T } => ({
  hash: sha256Canonical(content),
  content,
});

function schemas(): Record<string, { hash: Sha256; content: SchemaContent }> {
  const dir = join(PACKAGE_ROOT, 'schemas');
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('scoped-quality-context'))
      .map((f) => {
        const json = JSON.parse(readFileSync(join(dir, f), 'utf8')) as JsonSchema;
        const props = (json['properties'] ?? {}) as Record<string, JsonSchema>;
        const fields = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, declOf(v)]));
        return [`schema:${f.replace(/\.json$/, '')}`, resolved({ fields })];
      }),
  );
}

function evidenceContracts(
  version: '1.0.0' | '1.1.0',
): Record<string, { hash: Sha256; content: unknown }> {
  const dir = join(PACKAGE_ROOT, 'evidence');
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.yaml') && (version === '1.1.0' || f.endsWith('@1.0.0.yaml')))
      .map((f) => {
        const parsed = parsePdl(readFileSync(join(dir, f), 'utf8'));
        if (!parsed.ok) throw new Error(`${f} does not parse`);
        return [
          `evidence:${f.replace(/\.yaml$/, '')}`,
          resolved(JSON.parse(JSON.stringify(parsed.value)) as unknown),
        ];
      }),
  );
}

/** Stand-in for the S13 descriptor of `action:qualification.recordScopedDecision@1.0.0`. */
const RECORD_DECISION_ACTION: ActionContent = {
  inputs: {
    decisionId: { type: 'string', required: true },
    qualificationRequestKey: { type: 'string', required: true },
  },
  outputs: {
    disposition: { type: 'enum', values: ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS'] },
    qualificationRecordId: { type: 'string' },
  },
};

function packageVersion(version: '1.0.0' | '1.1.0'): ResolvedPackage {
  const evidence = evidenceContracts(version);
  const packageSchemas = schemas();
  return {
    name: PACKAGE_NAME,
    version,
    integrity: sha256Canonical({ schemas: packageSchemas, evidence }),
    exports: { schemas: packageSchemas, evidenceContracts: evidence },
  };
}

export function manufacturingCatalog(): CompileCatalog {
  const packages = [packageVersion('1.0.0'), packageVersion('1.1.0')];
  const actions = {
    'action:qualification.recordScopedDecision@1.0.0': resolved(RECORD_DECISION_ACTION),
  } as Record<string, { hash: Sha256; content: ActionContent }>;
  return {
    package: (name, version) =>
      packages.find((p) => p.name === name && p.version === version) ?? null,
    action: (ref) => actions[ref] ?? null,
  };
}
