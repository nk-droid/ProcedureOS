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
export * from './schema/document.js';
export * from './schema/i18n.js';
export * from './schema/imports.js';
export * from './schema/io.js';
export * from './schema/metadata.js';
export * from './schema/policies.js';
export * from './schema/refine.js';
export * from './schema/roles.js';
export * from './schema/types.js';
