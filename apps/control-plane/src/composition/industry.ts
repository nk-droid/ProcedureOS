import {
  installedManufacturingPackage,
  manufacturingActions,
} from '@procedureos/industry-manufacturing';
import type { CompileCatalog } from '../modules/compiler/index.js';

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
