/**
 * @procedureos/kernel — DB, tx, command bus, idempotency, outbox, jobs, audit writer, telemetry.
 * Owner: S02 (IF-04, IF-05, IF-07).
 */
export * from './config/secret.js';
export * from './config/schema.js';
export * from './config/load.js';
export * from './clock/system-clock.js';
export * from './ids/ulid-generator.js';
export * from './errors/kernel-error.js';
export * from './errors/invariant.js';
export { Database, DEFAULT_STATEMENT_TIMEOUT_MS, MAX_STATEMENT_TIMEOUT_MS } from './db/tx.js';
export type { DatabaseOptions, Isolation, ReadTxOptions, TxOptions, UnboundTx } from './db/tx.js';
export type { PoolsConfig } from './db/pools.js';
export { mapPgError, toKernelError } from './db/pg-errors.js';
export type { MapPgErrorOptions, PgErrorMapping } from './db/pg-errors.js';
export { AggregateLockRegistry, tableAggregateLock } from './db/aggregate-locks.js';
export type { TableLockSpec } from './db/aggregate-locks.js';
export { TenantRepository } from './db/tenant-repository.js';
export type {
  KeysetPage,
  KeysetPageRequest,
  TenantRepositorySpec,
} from './db/tenant-repository.js';
export { moduleDb } from './db/module-db.js';
export { AUDIT_PAYLOAD_MAX_BYTES, AuditPayloadRegistry } from './audit/payload-registry.js';
export type { AuditPayloadCheck, AuditPayloadRejection } from './audit/payload-registry.js';
export { HASHED_AUDIT_COLUMNS, auditEventHash, storedAuditEventHash } from './audit/event-hash.js';
export type { AuditHashInput, HashedAuditColumn } from './audit/event-hash.js';
export { KernelAuditWriter } from './audit/writer.js';
export type {
  AuditWriterOptions,
  AuthzRecord,
  CommandAuditInput,
  RejectionAuditInput,
  SystemAuditInput,
} from './audit/writer.js';
export { CLIENT_IDENTITY_FIELDS, stripClientIdentityFields } from './pipeline/identity-fields.js';
export type {
  ClientIdentityField,
  StripIdentityOptions,
  StripIdentityResult,
} from './pipeline/identity-fields.js';
export {
  DEFAULT_JSON_LIMITS,
  JSON_LIMIT_CEILINGS,
  checkJson,
  jsonLimits,
} from './limits/json-guard.js';
export type { JsonLimits, JsonPath, JsonViolation } from './limits/json-guard.js';
export { fieldError, fieldErrorsFromZod, formatPath } from './pipeline/field-errors.js';
export { PIPELINE_STAGES, StageRejection, validationFailed } from './pipeline/rejection.js';
export type { PipelineStage, StageRejectionOptions } from './pipeline/rejection.js';
export { requestHash } from './idempotency/request-hash.js';
export type { RequestHashInput } from './idempotency/request-hash.js';
