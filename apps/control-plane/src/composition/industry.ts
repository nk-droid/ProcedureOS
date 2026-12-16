/**
 * The only core file allowed to import @procedureos/industry-manufacturing (R-DEP-04, D-24): the
 * manufacturing qualification engine the core `qualification` module runs, and the S19 register
 * data the context composition binds to the Jira adapter.
 */
export {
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
