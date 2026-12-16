/**
 * @procedureos/compiler — resolution, CFG, analyses, diagnostics, IR, hashing, semantic diff (S06).
 * Pure ES2022 ESM for Node 22 and browsers: no Node built-ins, no code evaluation (S06-DR-034,
 * S06-DR-073).
 */
// Keep first: configures Zod as jitless before any schema here or in a dependency is built.
import './zod.js';

export { COMPILER_VERSION, IR_VERSION } from './version.js';
export * from './diagnostics.js';
export * from './pipeline/compile.js';
export * from './pipeline/expressions.js';
export * from './pipeline/partial.js';
export * from './normalize/normalize.js';
export * from './resolve/collect-references.js';
export * from './resolve/environment.js';
export * from './resolve/resolve.js';
export * from './cfg/graph.js';
export * from './analyses/valuations.js';
export * from './analyses/decisions.js';
export * from './analyses/rule-sets.js';
export * from './analyses/structural.js';
export * from './analyses/dataflow.js';
export * from './analyses/evidence.js';
export * from './analyses/obligations.js';
export * from './analyses/context.js';
export * from './ir/ir.schema.js';
export * from './ir/hashes.js';
export * from './ir/emit.js';
export * from './ir/provenance.js';
export * from './diff/semantic-diff.js';
