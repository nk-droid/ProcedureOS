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
export type {
  DatabaseOptions,
  Isolation,
  ProvisioningContext,
  ProvisioningTx,
  ReadTxOptions,
  TxOptions,
  UnboundTx,
} from './db/tx.js';
export type { PoolsConfig } from './db/pools.js';
export type { NotificationHandlers, NotificationListener } from './db/listen.js';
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
export { KernelAuditReader, MAX_AUDIT_FILTER_VALUES } from './audit/reader.js';
export type { AuditReaderOptions } from './audit/reader.js';
export { KernelOutboxWriter } from './outbox/writer.js';
export type { OutboxWriterOptions } from './outbox/writer.js';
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
export {
  AUTHENTICATED_ONLY,
  CommandDefinitionError,
  IDEMPOTENCY_RETENTIONS,
  MAX_COMMAND_BODY_BYTES,
  MIN_COMMAND_BODY_BYTES,
  defineCommand,
  isAuthenticatedOnly,
} from './pipeline/define-command.js';
export type {
  AuthenticatedOnly,
  CommandDefinition,
  CommandPermission,
  CommandSpec,
  IdempotencyRetention,
  ResolvedResource,
  StrictPayload,
} from './pipeline/define-command.js';
export { CommandRegistry } from './pipeline/registry.js';
export type { AnyCommandDefinition, CommandDescriptor } from './pipeline/registry.js';
export { CURSOR_TTL_SECONDS, CursorCodec, CursorError } from './query/cursor.js';
export type { CursorBinding, CursorKey, CursorProblem, CursorValue } from './query/cursor.js';
export {
  QUERY_KINDS,
  QueryDefinitionError,
  SORT_DIRECTIONS,
  TENANT_BINDINGS,
  defineQuery,
} from './query/define-query.js';
export type {
  ListPage,
  OptionalTenantContext,
  QueryCaller,
  QueryContext,
  QueryDefinition,
  QueryKind,
  QueryOutput,
  QuerySort,
  QuerySpec,
  SortDirection,
  TenantBinding,
} from './query/define-query.js';
export { keysetSql } from './query/keyset.js';
export type { KeysetSql } from './query/keyset.js';
export { QueryBus } from './query/query-bus.js';
export type { QueryBusOptions, QueryRequest } from './query/query-bus.js';
export { QueryRegistry } from './query/registry.js';
export type { AnyQueryDefinition } from './query/registry.js';
export type { HandlerContext, HandlerResult } from './pipeline/handler-context.js';
export { EMPTY_FLAG_SNAPSHOT, FLAG_KEY_PATTERN } from './flags/snapshot.js';
export type { FlagReader, FlagSnapshot } from './flags/snapshot.js';
export type { AuthzSummary, RejectedRequest } from './pipeline/rejection.js';
export { principalPolicyViolation } from './pipeline/principal-policy.js';
export type { PrincipalPolicyViolation } from './pipeline/principal-policy.js';
export { parseEnvelope, resolveCommand } from './pipeline/stages/s03-envelope.js';
export type { ParsedEnvelope } from './pipeline/stages/s03-envelope.js';
export { validatePayload } from './pipeline/stages/s04-validate.js';
export { checkPrincipalPolicy } from './pipeline/stages/s05-principal.js';
export { FEATURE_DISABLED_REMEDIATION, gateFlag } from './pipeline/stages/s06-flag.js';
export { runPreflight } from './pipeline/preflight.js';
export type { Preflight, PreflightInput } from './pipeline/preflight.js';
