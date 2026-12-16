/**
 * @procedureos/kernel/testing — test kit for kernel consumers (S02 design §2.3).
 * Never imported by production code.
 */
export * from './clock.js';
export * from './postgres.js';
export * from './db.js';
export * from './cross-tenant.js';
export * from './fit-signer.js';
export * from './tenant-resolver.js';
export * from './context.js';
export * from './flags.js';
export * from './authorization.js';
export * from './stage-matrix.js';
export * from './data-catalog.js';
export * from './forge-events.js';
// Redaction canaries (S02-DR-122): test support kept with the telemetry it probes.
export * from '../telemetry/canary.js';
export * from './tracing.js';
