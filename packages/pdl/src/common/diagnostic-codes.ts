import {
  buildDiagnostic,
  type Diagnostic,
  type DiagnosticDefinition,
  type DiagnosticInput,
} from './diagnostic.js';

/**
 * Catalogue rows for the stages `@procedureos/pdl` owns: PARSE and SCHEMA (design §4.8). The
 * compiler adds the other stages and finalizes messages and anchors (T06-029).
 *
 * `YAML_WARNING` is not in the design table: S06-DR-005 asks for recoverable YAML warnings next to
 * the parse error, and no catalogue code carries them.
 */
const rows = [
  // PARSE
  {
    code: 'PDL_PARSE_ERROR',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['CMP-001', 'S06-DR-005'],
    message: 'Syntax error: {detail}',
    fix: 'Fix the syntax at the reported position.',
    suppressible: false,
  },
  {
    code: 'YAML_DUPLICATE_KEY',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['CMP-001', 'S06-DR-002'],
    message: 'Key "{key}" appears more than once in this mapping.',
    fix: 'Remove one of the duplicate "{key}" keys.',
    suppressible: false,
  },
  {
    code: 'YAML_ALIAS_FORBIDDEN',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['NFR-SEC-006', 'S06-DR-002'],
    message: 'YAML {construct} "{name}" is not allowed in PDL.',
    fix: 'Write the value out in full instead of using anchors, aliases or merge keys.',
    suppressible: false,
  },
  {
    code: 'YAML_TAG_FORBIDDEN',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['NFR-SEC-006', 'S06-DR-002'],
    message: 'Explicit YAML tag "{tag}" is not allowed in PDL.',
    fix: 'Remove the tag; values are typed by the PDL schema.',
    suppressible: false,
  },
  {
    code: 'YAML_WARNING',
    severity: 'WARNING',
    stage: 'PARSE',
    requirementRefs: ['CMP-001', 'S06-DR-005'],
    message: 'YAML warning: {detail}',
    fix: 'Fix the YAML at the reported position.',
    suppressible: false,
  },
  {
    code: 'MULTIPLE_DOCUMENTS',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['CMP-001', 'S06-DR-002'],
    message: 'The text holds {count} YAML documents; a PDL source holds exactly one.',
    fix: 'Keep one procedure per document and remove the other "---" sections.',
    suppressible: false,
  },
  {
    code: 'DOCUMENT_TOO_LARGE',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['S06-DR-001', 'S06-DR-002'],
    message: 'The document exceeds the limit of {limit} {unit}.',
    fix: 'Reduce the document or split the procedure into subprocedures.',
    suppressible: false,
  },
  {
    code: 'DOCUMENT_TOO_DEEP',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['S06-DR-002'],
    message: 'Nesting exceeds {limit} levels.',
    fix: 'Flatten the nested structure.',
    suppressible: false,
  },
  {
    code: 'FORBIDDEN_KEY',
    severity: 'ERROR',
    stage: 'PARSE',
    requirementRefs: ['NFR-SEC-006', 'S06-DR-003'],
    message: 'Key "{key}" is not allowed in PDL.',
    fix: 'Rename the "{key}" key.',
    suppressible: false,
  },
  // SCHEMA
  {
    code: 'SCHEMA_VERSION_MISSING',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-001', 'S06-DR-006'],
    message: 'schemaVersion is required.',
    fix: 'Add schemaVersion: "1.1".',
    suppressible: false,
  },
  {
    code: 'SCHEMA_VERSION_UNSUPPORTED',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-001', 'S06-DR-006'],
    message: 'schemaVersion "{actual}" is not supported; supported: {supported}.',
    fix: 'Set schemaVersion: "1.1".',
    suppressible: false,
  },
  {
    code: 'UNKNOWN_FIELD',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['CMP-002', 'S06-DR-008'],
    message: 'Unknown field "{field}".',
    fix: 'Rename it to a defined field or prefix it with "x-".',
    suppressible: false,
  },
  {
    code: 'REQUIRED_FIELD_MISSING',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-003'],
    message: 'Required field "{field}" is missing.',
    fix: 'Add the "{field}" field.',
    suppressible: false,
  },
  {
    code: 'INVALID_FIELD_TYPE',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-003'],
    message: 'Expected {expected}, found {actual}.',
    fix: 'Change the value to {expected}.',
    suppressible: false,
  },
  {
    code: 'INVALID_ENUM_VALUE',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-003'],
    message: '"{actual}" is not an allowed value.',
    fix: 'Use an allowed value.',
    suppressible: false,
  },
  {
    code: 'INVALID_IDENTIFIER',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-005', 'S06-DR-009'],
    message: '"{value}" is not a valid identifier.',
    fix: 'Use an ASCII camelCase ID that starts with a lowercase letter (at most 64 characters).',
    suppressible: false,
  },
  {
    code: 'DUPLICATE_IDENTIFIER',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-005', 'S06-DR-009'],
    message: 'ID "{id}" is used more than once in {namespace}.',
    fix: 'Rename one occurrence of "{id}".',
    suppressible: false,
  },
  {
    code: 'INVALID_VERSIONED_REF',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['CMP-002', 'S06-DR-011'],
    message: '"{value}" is not a valid reference.',
    fix: 'Write the reference as kind:key@x.y.z.',
    suppressible: false,
  },
  {
    code: 'VALUE_OUT_OF_RANGE',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['S06-DR-018'],
    message: '{value} is outside the allowed range {min}–{max}.',
    fix: 'Use a value from {min} to {max}.',
    suppressible: false,
  },
  {
    code: 'LIMIT_EXCEEDED',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['S06-DR-012'],
    message: '{subject} exceeds the limit of {limit}.',
    fix: 'Reduce {subject} or split the procedure into subprocedures.',
    suppressible: false,
  },
  {
    code: 'FEATURE_NOT_ENABLED',
    severity: 'ERROR',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-007', 'S06-DR-021'],
    message: '{construct} requires the {feature} feature.',
    fix: 'Remove {construct} or enable {feature}.',
    suppressible: false,
  },
  {
    code: 'DEPRECATED_FIELD',
    severity: 'WARNING',
    stage: 'SCHEMA',
    requirementRefs: ['NFR-MAINT-006'],
    message: 'Field "{field}" is deprecated.',
    fix: 'Use "{replacement}" instead.',
    suppressible: true,
  },
  {
    code: 'INVALID_TRANSITION',
    severity: 'ERROR',
    stage: 'GRAPH',
    requirementRefs: ['CMP-004'],
    message: 'Transition "{id}" is invalid: {reason}',
    fix: 'Fix the "on", "when" or "default" of transition "{id}".',
    suppressible: false,
  },
  {
    code: 'ID_STYLE',
    severity: 'HINT',
    stage: 'SCHEMA',
    requirementRefs: ['PDL-005'],
    message: 'ID "{id}" is not lowerCamel.',
    fix: 'Rename "{id}" to lowerCamel.',
    suppressible: true,
  },
] as const satisfies readonly DiagnosticDefinition[];

export type PdlDiagnosticCode = (typeof rows)[number]['code'];

const byCode = {} as Record<PdlDiagnosticCode, DiagnosticDefinition>;
for (const row of rows) byCode[row.code] = row;

export const PDL_DIAGNOSTICS: Readonly<Record<PdlDiagnosticCode, DiagnosticDefinition>> = byCode;

export const PDL_DIAGNOSTIC_CODES: readonly PdlDiagnosticCode[] = rows.map((row) => row.code);

/** Builds a diagnostic from the PDL catalogue. */
export function pdlDiagnostic(code: PdlDiagnosticCode, input: DiagnosticInput): Diagnostic {
  return buildDiagnostic(PDL_DIAGNOSTICS[code], input);
}
