/**
 * @procedureos/pdl — PDL schema, parsing with positions, AST, expression language (S06).
 * Pure ES2022 ESM for Node 22 and browsers: no Node built-ins, no code evaluation (S06-DR-034,
 * S06-DR-073).
 */
// Keep first: configures Zod as jitless before any schema here or in a dependency is built.
import './common/zod.js';

/** PDL `schemaVersion` values this release accepts (S06-DR-006). */
export const PDL_SCHEMA_VERSIONS = ['1.1'] as const;
export type PdlSchemaVersion = (typeof PDL_SCHEMA_VERSIONS)[number];

export * from './common/diagnostic.js';
export * from './common/diagnostic-codes.js';
export * from './common/hasher.js';
export * from './common/ids.js';
export * from './common/limits.js';
export * from './common/pointer.js';
export * from './common/refs.js';
export * from './common/semver.js';
export { FORBIDDEN_KEYS, isForbiddenKey } from './parse/forbidden-keys.js';
export {
  parsePdl,
  type ParsePdlFailure,
  type ParsePdlOptions,
  type ParsePdlResult,
  type ParsePdlSuccess,
  type PdlFormat,
} from './parse/parse-pdl.js';
export { LineIndex, SourceMap, type SourceSpan } from './parse/source-map.js';
export { printPdl } from './print/print-pdl.js';
export * from './schema/document.js';
export * from './schema/i18n.js';
export * from './schema/imports.js';
export * from './schema/io.js';
export * from './schema/metadata.js';
export * from './schema/policies.js';
export * from './schema/refine.js';
export * from './schema/roles.js';
export * from './schema/types.js';
export * from './schema/context.js';
export * from './schema/decision-rules.js';
export * from './schema/duration.js';
export * from './schema/evidence.js';
export * from './schema/exceptions.js';
export * from './schema/forms.js';
export * from './schema/nodes/automation.js';
export * from './schema/nodes/common.js';
export * from './schema/nodes/flow.js';
export * from './schema/nodes/human.js';
export * from './schema/nodes/index.js';
export * from './schema/obligations.js';
export * from './schema/qualification.js';
export * from './schema/suggest.js';
export * from './schema/transitions.js';
export * from './schema/issues-to-diagnostics.js';
export * from './schema/validate.js';
export * from './expr/ast.js';
export { compareStrings, evaluate, type EvalEnv, type Evaluable } from './expr/evaluate.js';
export { toTypedValue } from './expr/json-codec.js';
export { EXPR_LIMITS, KEYWORDS, RESERVED_WORDS } from './expr/lexer.js';
export * from './expr/names.js';
export * from './expr/parser.js';
export * from './expr/printer.js';
export * from './expr/scope.js';
export * from './expr/typecheck.js';
export * from './expr/types.js';
export * from './expr/values.js';
