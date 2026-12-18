import {
  EvidenceContractDefinition,
  MANUFACTURING_PACKAGE_NAME,
  MANUFACTURING_PACKAGE_VERSIONS,
  installedManufacturingPackage,
  manufacturingActions,
} from '@procedureos/industry-manufacturing';
import type { CompileCatalog } from '../modules/compiler/index.js';
import type { DraftingVocabulary, VocabularyContract } from '../modules/extraction/index.js';

/**
 * The only core file allowed to import @procedureos/industry-manufacturing (R-DEP-04, D-24): the
 * manufacturing qualification engine the core `qualification` module runs, the S19 register data
 * the context composition binds to the Jira adapter, and the installed package the compiler
 * resolves imports against.
 */
export {
  EvidenceContractDefinition as ManufacturingEvidenceContract,
  GRAPH_DISCOVERY_ADAPTER,
  QUALITY_CONTEXT_PROFILE,
  QUALITY_REGISTER_BINDINGS,
  QUALITY_REGISTER_FIELDS,
  QUALITY_REGISTER_FIELD_MAPPING,
  QUALITY_REGISTER_PROJECT_KEY,
  QUALITY_REGISTER_TEMPLATES,
  canonicalRecordScopeValue,
  manufacturingQualificationEngine,
  scopeDimensionsOf,
} from '@procedureos/industry-manufacturing';

/**
 * The installed manufacturing package and the S13 decision action as the compile catalog
 * (T19-001, thin): `validateProcedure`, publication and getArtifact resolve the S19 imports here.
 */
export function manufacturingCompileCatalog(): CompileCatalog {
  const actions = manufacturingActions();
  return {
    package: (_name, version) => {
      const pkg = installedManufacturingPackage(version);
      return pkg !== null && pkg.name === _name ? pkg : null;
    },
    action: (ref) => actions[ref] ?? null,
  };
}

/** The role mappings of the S19 demo (fixtures/manufacturing/mappings/role-profiles.yaml). */
const DRAFTING_ROLE_MAPPINGS = [
  {
    key: 'procurement',
    label: 'Procurement requesters',
    description: 'Raise qualification requests and collect supplier evidence.',
  },
  {
    key: 'supplier-quality',
    label: 'Supplier quality reviewers',
    description: 'Review containment and quality evidence; approve the quality review.',
  },
  {
    key: 'compliance',
    label: 'Compliance reviewers',
    description: 'Review certification and regulatory evidence.',
  },
  {
    key: 'finance-approvers',
    label: 'Finance approvers',
    description: 'Give the finance approval of a qualification.',
  },
  {
    key: 'qualification-control-owner',
    label: 'Qualification control owners',
    description: 'Authorize restricted dispositions and record qualification decisions.',
  },
] as const;

/**
 * What the AI drafter may name (judge-path plan §4 B3): the installed package's evidence contracts,
 * each with the first package version that exports it, and the demo's role mappings. The drafter
 * module reads it through its vocabulary port and never imports the package (R-DEP-04).
 */
export function manufacturingDraftingVocabulary(): DraftingVocabulary {
  const contracts = new Map<string, VocabularyContract>();
  const schemas = new Map<string, string>();
  for (const version of MANUFACTURING_PACKAGE_VERSIONS) {
    const pkg = installedManufacturingPackage(version);
    if (pkg === null) continue;
    for (const [ref, entry] of Object.entries(pkg.exports.evidenceContracts ?? {})) {
      if (contracts.has(ref)) continue;
      const parsed = EvidenceContractDefinition.safeParse(entry.content);
      const title = parsed.success ? parsed.data.title.en : ref;
      const description = parsed.success ? (parsed.data.description?.en ?? '') : '';
      contracts.set(ref, {
        ref,
        title,
        description: description.replace(/\s+/g, ' ').trim().slice(0, 240),
        sincePackageVersion: version,
      });
    }
    for (const ref of Object.keys(pkg.exports.schemas ?? {}))
      if (!schemas.has(ref)) schemas.set(ref, ref);
  }
  return {
    domain: 'manufacturing',
    package: { name: MANUFACTURING_PACKAGE_NAME, versions: [...MANUFACTURING_PACKAGE_VERSIONS] },
    evidenceContracts: [...contracts.values()],
    roleMappings: DRAFTING_ROLE_MAPPINGS,
    schemas: [...schemas.keys()].map((ref) => ({ ref, title: ref })),
    policies: [],
  };
}
