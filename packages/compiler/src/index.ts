/**
 * @procedureos/compiler — resolution, CFG, analyses, diagnostics, IR, hashing, semantic diff (S06).
 * Pure ES2022 ESM for Node 22 and browsers: no Node built-ins, no code evaluation (S06-DR-034,
 * S06-DR-073).
 */
// Keep first: configures Zod as jitless before any schema here or in a dependency is built.
import './zod.js';

export { COMPILER_VERSION, IR_VERSION } from './version.js';
