import { sha256Canonical } from '@procedureos/contracts';
import type {
  ActionContent,
  Resolved,
  ResolvedPackage,
  SchemaContent,
} from '@procedureos/compiler';
import { EvidenceContractDefinition } from './evidence-contract.js';
import { PACKAGE_EVIDENCE_CONTRACTS, PACKAGE_SCHEMAS } from './package-content.generated.js';

/**
 * The installed manufacturing package as the compiler's catalog (T19-001, thin cut): the package
 * schemas and evidence contracts of each version, embedded at build time from `package/`
 * (`package:embed`), and the S13 decision action's descriptor. No manifest or lock yet: a
 * version's integrity is the canonical hash of what it exports.
 */

export const MANUFACTURING_PACKAGE_NAME = 'procedureos.manufacturing.supplier-quality';
export const MANUFACTURING_PACKAGE_VERSIONS = ['1.0.0', '1.1.0'] as const;
export type ManufacturingPackageVersion = (typeof MANUFACTURING_PACKAGE_VERSIONS)[number];

/** The S05 fact schema of the package is served by the context-contract registry (IF-14). */
const FACT_SCHEMA = 'scoped-quality-context@1.0.0';

type JsonSchema = Readonly<Record<string, unknown>>;
type Decl = SchemaContent['fields'][string];

/** A JSON Schema property as a PDL typed declaration (the subset the package schemas use). */
export function declOf(property: JsonSchema): Decl {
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

const resolved = <T>(content: T): Resolved<T> => ({ hash: sha256Canonical(content), content });

const compareVersions = (a: string, b: string): number => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

const versionOf = (name: string): string => name.slice(name.lastIndexOf('@') + 1);

function packageSchemas(): Record<string, Resolved<SchemaContent>> {
  return Object.fromEntries(
    Object.entries(PACKAGE_SCHEMAS)
      .filter(([name]) => name !== FACT_SCHEMA)
      .map(([name, json]) => {
        const props = ((json as JsonSchema)['properties'] ?? {}) as Record<string, JsonSchema>;
        const fields = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, declOf(v)]));
        return [`schema:${name}`, resolved<SchemaContent>({ fields })];
      }),
  );
}

/**
 * The evidence contracts a package version exports: those introduced at or below it. Each is
 * checked against the package's contract schema, so a malformed file fails at load, not at use.
 */
function evidenceContracts(version: string): Record<string, Resolved<unknown>> {
  return Object.fromEntries(
    Object.entries(PACKAGE_EVIDENCE_CONTRACTS)
      .filter(([name]) => compareVersions(versionOf(name), version) <= 0)
      .map(([name, content]) => {
        EvidenceContractDefinition.parse(content);
        return [`evidence:${name}`, resolved(content)];
      }),
  );
}

/** One installed version of the package; `null` for a version that is not installed. */
export function installedManufacturingPackage(version: string): ResolvedPackage | null {
  if (!(MANUFACTURING_PACKAGE_VERSIONS as readonly string[]).includes(version)) return null;
  const schemas = packageSchemas();
  const evidence = evidenceContracts(version);
  return {
    name: MANUFACTURING_PACKAGE_NAME,
    version,
    integrity: sha256Canonical({ schemas, evidence }),
    exports: { schemas, evidenceContracts: evidence },
  };
}

export const RECORD_DECISION_ACTION_REF = 'action:qualification.recordScopedDecision@1.0.0';

/** The S13 descriptor of {@link RECORD_DECISION_ACTION_REF}: what the decision step binds. */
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

/** The actions the manufacturing module provides, by ref. */
export function manufacturingActions(): Readonly<Record<string, Resolved<ActionContent>>> {
  return { [RECORD_DECISION_ACTION_REF]: resolved(RECORD_DECISION_ACTION) };
}
