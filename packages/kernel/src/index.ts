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
export {
  HASHED_AUDIT_COLUMNS,
  OPTIONAL_HASHED_AUDIT_COLUMNS,
  auditEventHash,
  storedAuditEventHash,
} from './audit/event-hash.js';
export type { AuditHashInput, HashedAuditColumn } from './audit/event-hash.js';
export { KernelAuditWriter } from './audit/writer.js';
export type {
  AppendManyOptions,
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
export {
  CONSUMER_KEY_PATTERN,
  DeliveryJobPayload,
  ORDERED_QUEUE_SHARDS,
  SUBSCRIPTION_ORDERINGS,
  SubscriptionDefinitionError,
  SubscriptionRegistry,
  defineSubscription,
  deliveryJob,
  deliveryJobKey,
  deliveryQueue,
} from './outbox/subscriptions.js';
export type {
  DeliveredEvent,
  Subscription,
  SubscriptionOrdering,
  SubscriptionSpec,
} from './outbox/subscriptions.js';
export {
  ConsumerRegistry,
  DEFAULT_DELIVERY_BACKOFF,
  DEFAULT_DELIVERY_MAX_ATTEMPTS,
  DEFAULT_DELIVERY_TIMEOUT_MS,
  DELIVERY_RESULTS,
  DELIVERY_TASK,
  DeliveryTaskPayload,
  deliveryTask,
  subscribe,
} from './outbox/delivery.js';
export type {
  ConsumerSpec,
  DeliveryCommand,
  DeliveryContext,
  DeliveryDeadLetterPayload,
  DeliveryHooks,
  DeliveryOutcome,
  DeliveryResult,
  DeliveryTaskOptions,
  EventConsumer,
} from './outbox/delivery.js';
export {
  INBOUND_RETENTION_DAYS,
  INBOUND_SOURCES,
  INBOUND_STATUSES,
  InboundLedger,
  SETTLED_INBOUND_STATUSES,
} from './inbound/ledger.js';
export type {
  InboundClaim,
  InboundEvent,
  InboundLedgerOptions,
  InboundOrdering,
  InboundReceipt,
  InboundSource,
  InboundStatus,
  SettledInboundStatus,
} from './inbound/ledger.js';
export {
  DEFAULT_FORGE_EVENT_SURFACES,
  FORGE_EVENT_KIND_PATTERN,
  ForgeEventDefinitionError,
  ForgeEventExtractorError,
  ForgeEventJob,
  ForgeEventRegistry,
  LIFECYCLE_EVENT_KIND_PREFIX,
  PLATFORM_DEDUPE_KEY_PATTERN,
  forgeConsumerKey,
  inboundDeadLetterItem,
  parseForgeEvent,
} from './inbound/forge-events.js';
export type {
  ForgeEventKind,
  ForgeEventKindSpec,
  ForgeEventParse,
  ForgeLifecycleKindSpec,
  LifecycleEvent,
  LifecycleInstallation,
  ParsedForgeEvent,
} from './inbound/forge-events.js';
export { ForgeEventIngress } from './inbound/ingress.js';
export type {
  ForgeEventIngressOptions,
  ForgeEventOutcome,
  ForgeEventReceipt,
} from './inbound/ingress.js';
export {
  DEFAULT_PUBLISHER_BATCH_SIZE,
  DEFAULT_PUBLISHER_ERROR_RETRY_MS,
  DEFAULT_PUBLISHER_POLL_MS,
  FANOUT_BACKOFF,
  MAX_FANOUT_ATTEMPTS,
  MAX_LISTEN_RETRY_MS,
  MAX_PUBLISHER_BATCH_SIZE,
  OUTBOX_CHANNEL,
  OutboxPublisher,
  PUBLISHER_HEARTBEAT_MAX_AGE_MS,
  PUBLISHER_JOB_KEY,
  listenRetryDelayMs,
} from './outbox/publisher.js';
export type {
  FanoutFailure,
  FanoutOutcome,
  OutboxBacklog,
  OutboxDeadLetterItem,
  OutboxDeadLetterSink,
  OutboxPublisherHooks,
  OutboxPublisherOptions,
  OutboxPublisherState,
  PublishedBatch,
  PublishedEvent,
  PublisherBatchFailure,
  PublisherListenerEvent,
} from './outbox/publisher.js';
export { PERMANENT_ERROR_CODE, PermanentError } from './errors/permanent-error.js';
export {
  DEFAULT_JOB_BACKOFF,
  MAX_BACKOFF_CAP_MS,
  MIN_RETRY_DELAY_MS,
  backoffCeilingMs,
  retryDelayMs,
} from './jobs/backoff.js';
export type { RandomSource } from './jobs/backoff.js';
export {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TASK_TIMEOUT_MS,
  JOB_KEY_PATTERN,
  JOB_PAYLOAD_MAX_BYTES,
  MAX_JOB_ATTEMPTS,
  MAX_JOB_PRIORITY,
  MAX_TASK_TIMEOUT_MS,
  MIN_JOB_PRIORITY,
  MIN_TASK_TIMEOUT_MS,
  QUEUE_NAME_PATTERN,
  TASK_KEY_PATTERN,
  TASK_SCOPES,
  TaskDefinitionError,
  TaskRegistry,
  defineTask,
} from './jobs/define-task.js';
export type {
  AnyTaskDefinition,
  DeadLetterItem,
  DeadLetterItemBase,
  DeadLetteredItem,
  JobContext,
  JobContextFor,
  JobErrorClass,
  JobTxOptions,
  PlatformJobContext,
  TaskDefinition,
  TaskScope,
  TaskSpec,
  TenantJobContext,
} from './jobs/define-task.js';
export { JOB_KEY_MODES, KernelJobScheduler, PHYSICAL_MAX_ATTEMPTS } from './jobs/scheduler.js';
export type { JobOrigin, JobSchedulerOptions, PreparedJob } from './jobs/scheduler.js';
export {
  JOB_ATTEMPT_OUTCOMES,
  JobHandoffError,
  TaskTimeoutError,
  WorkerShutdownError,
  errorFingerprint,
} from './jobs/task-wrapper.js';
export type {
  DeadLetterRecord,
  DeadLetterSink,
  JobAttempt,
  JobAttemptOutcome,
  JobAttemptResult,
  JobHooks,
  ResolvedDeadLetter,
  TaskWrapperDeps,
} from './jobs/task-wrapper.js';
export {
  DEAD_LETTER_VIEW_COLUMNS,
  DeadLetterStore,
  OUTBOX_FANOUT_TASK,
  deadLetterItemLock,
  deadLetterView,
  discardDeadLetterItem,
  listDeadLetterItems,
  lockDeadLetterItem,
  replayDeadLetterItem,
  replayJobKey,
  resolvedByJob,
  resolvedByOperator,
} from './jobs/dead-letter.js';
export { backgroundJobHealth, eventProcessingFailures } from './jobs/health.js';
export type { EventProcessingFailure, EventProcessingFailures } from './jobs/health.js';
export {
  PLATFORM_DEAD_LETTER_LIST_MAX,
  PlatformDeadLetters,
} from './jobs/platform-dead-letters.js';
export type {
  PlatformDeadLetterBefore,
  PlatformDeadLetterOutcome,
  PlatformDeadLettersOptions,
} from './jobs/platform-dead-letters.js';
export type {
  DeadLetterChangeResult,
  DeadLetterFilter,
  DeadLetterRefusal,
  DeadLetterRow,
  DeadLetterStoreOptions,
  DiscardOptions,
  ReplayOptions,
  StoredDeadLetterItem,
} from './jobs/dead-letter.js';
export {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_QUEUE_GC_INTERVAL_MS,
  DEFAULT_SHUTDOWN_ABORT_TIMEOUT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  JobRunner,
} from './jobs/runner.js';
export type {
  CronHooks,
  CronOffer,
  CronSkip,
  JobRunnerOptions,
  JobRunnerState,
} from './jobs/runner.js';
export {
  CRON_KEY_PATTERN,
  CronDefinitionError,
  CronRegistry,
  MAX_CRON_BACKFILL_MS,
  defineCron,
} from './jobs/cron.js';
export type { CronDefinition, CronSpec, CronTick } from './jobs/cron.js';
export { DEFAULT_STALE_LOCK_MS, WorkerSweeper } from './jobs/sweeper.js';
export type { SweepResult, WorkerSweeperOptions } from './jobs/sweeper.js';
export { KERNEL_CRONS, kernelMaintenance, registerKernelMaintenance } from './maintenance/tasks.js';
export type {
  KernelMaintenance,
  KernelMaintenanceOptions,
  MaintenanceHooks,
} from './maintenance/tasks.js';
export {
  DEAD_LETTER_RETENTION_MS,
  INBOUND_RETENTION_MS,
  OUTBOX_RETENTION_MS,
  PURGE_BATCH_SIZE,
  PURGE_TARGETS,
} from './maintenance/purge.js';
export type { PurgeResult, PurgeTarget } from './maintenance/purge.js';
export { AUDIT_FUTURE_MONTHS } from './maintenance/partitions.js';
export type { PartitionsResult } from './maintenance/partitions.js';
export { DEFAULT_USAGE_FLUSH_MS, USAGE_COUNTERS, UsageMeter } from './usage/meter.js';
export type { TenantUsage, UsageCounter, UsageMeterOptions } from './usage/meter.js';
export {
  logTenantUsage,
  meteredCommandHooks,
  meteredJobHooks,
  meteredOutboxHooks,
  meteredQueryHooks,
  tenantUsageFields,
} from './telemetry/usage.js';
export type { TenantUsageFields, UsageLogger, UsageRecorder } from './telemetry/usage.js';
export { GracefulShutdown, SHUTDOWN_SIGNALS } from './lifecycle/shutdown.js';
export type {
  GracefulShutdownOptions,
  ShutdownEvent,
  ShutdownSignal,
  ShutdownStep,
  SignalSource,
} from './lifecycle/shutdown.js';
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
export {
  MASKED_PATH_SEGMENT,
  maskFieldErrorPath,
  recordedFieldErrors,
} from './pipeline/recorded-field-errors.js';
export type { RecordedFieldError } from './pipeline/recorded-field-errors.js';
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
export { QueryBus, UNKNOWN_QUERY } from './query/query-bus.js';
export type {
  QueryBusHooks,
  QueryBusOptions,
  QueryRequest,
  QuerySummary,
} from './query/query-bus.js';
export { QueryRegistry } from './query/registry.js';
export type { AnyQueryDefinition } from './query/registry.js';
export type {
  HandlerContext,
  HandlerEvent,
  HandlerResult,
  HandlerTransition,
  LockedAggregate,
  ScheduleOptions,
} from './pipeline/handler-context.js';
export { DomainRejection } from './pipeline/domain-rejection.js';
export type { DomainRejectionOptions } from './pipeline/domain-rejection.js';
export { CommandBus, MAX_COMMAND_ATTEMPTS, UNKNOWN_COMMAND } from './pipeline/command-bus.js';
export type {
  CommandBusHooks,
  CommandBusOptions,
  CommandOutcome,
  CommandRequest,
  CommandResponse,
  CommandSummary,
  DispatchOptions,
  TxRetryReason,
} from './pipeline/command-bus.js';
export type { StageDurations } from './pipeline/stage-timer.js';
export {
  REJECTION_TX_TIMEOUT_MS,
  RejectionRecorder,
  principalPseudonym,
} from './pipeline/rejection-recorder.js';
export type {
  CommandRejection,
  RejectionRecorderOptions,
  RejectionWriteFailure,
} from './pipeline/rejection-recorder.js';
export type { CommandTarget } from './pipeline/target.js';
export { EMPTY_FLAG_SNAPSHOT, FLAG_KEY_PATTERN } from './flags/snapshot.js';
export type { FlagReader, FlagSnapshot } from './flags/snapshot.js';
export { FlagDefinitionError, FlagRegistry, defineFlag } from './flags/define-flag.js';
export type {
  BooleanFlagSpec,
  FlagDefinition,
  FlagSpec,
  VariantFlagSpec,
} from './flags/define-flag.js';
export type { FlagEvaluation, FlagRows, StoredFlag } from './flags/evaluator.js';
export { CachedFlagReader, FLAG_CACHE_MAX_TENANTS, FLAG_CACHE_TTL_MS } from './flags/cache.js';
export type { CachedFlagReaderOptions } from './flags/cache.js';
export { FLAGS_CHANNEL, FlagChangeListener } from './flags/listener.js';
export type { FlagChangeListenerOptions, FlagListenerEvent } from './flags/listener.js';
export { featureFlagLock } from './flags/store.js';
export { FLAG_SET_AUDIT_ACTION, setFeatureFlagCommand } from './flags/set-feature-flag.js';
export type { SetFeatureFlagDeps } from './flags/set-feature-flag.js';
export { listFeatureFlagsQuery } from './flags/list-feature-flags.js';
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
export { createLogger } from './telemetry/logger.js';
export type { KernelLoggerOptions } from './telemetry/logger.js';
export {
  BASE_LOG_FIELDS,
  DENIED_LOG_FIELDS,
  KERNEL_LOG_FIELDS,
  LOG_FIELD_KINDS,
  MAX_LOG_LIST_LENGTH,
  MAX_LOG_NAME_LENGTH,
  MAX_LOG_STACK_FRAMES,
  MAX_LOG_STRING_LENGTH,
  filterLogFields,
  logFieldSpecs,
  serializeLogError,
} from './telemetry/fields.js';
export type {
  FilteredLogFields,
  LogFieldFilterOptions,
  LogFieldKind,
  LogFieldSpecs,
  SerializedLogError,
} from './telemetry/fields.js';
export {
  INVALID_LOG_MESSAGE,
  KERNEL_LOG_MESSAGES,
  LOG_MESSAGE_PATTERN,
  isLogMessage,
} from './telemetry/messages.js';
export type { KernelLogMessage } from './telemetry/messages.js';
export {
  PSEUDONYM_HEX_LENGTH,
  cloudHash,
  installationHash,
  principalHash,
  telemetryPseudonyms,
} from './telemetry/principal-hash.js';
export type { TelemetryPseudonyms } from './telemetry/principal-hash.js';
export {
  AUTHZ_CALL_RESULTS,
  COMMAND_RESULTS,
  DENIED_METRIC_LABELS,
  FIT_RESULTS,
  JWKS_REFRESH_RESULTS,
  KERNEL_METRICS,
  LABEL_REGISTRIES,
  MAX_LABEL_VALUES,
  MAX_LABEL_VALUE_LENGTH,
  MAX_METRIC_LABELS,
  MemoryMetricBackend,
  MetricRegistry,
  OTHER_LABEL_VALUE,
  QUERY_RESULTS,
  SECURITY_SIGNALS,
  SEEDED_RESULTS,
  cappedLabel,
  counterMetric,
  enumLabel,
  gaugeMetric,
  histogramMetric,
  labelNameProblem,
  metricCatalogProblems,
  metricNameProblem,
  registryLabel,
  seedOperationSeries,
} from './telemetry/metrics.js';
export type {
  CounterHandle,
  CounterSpec,
  GaugeHandle,
  GaugeSpec,
  HistogramHandle,
  HistogramSpec,
  KernelMetricName,
  KernelMetrics,
  LabelBound,
  LabelRegistry,
  MetricBackend,
  MetricCatalog,
  MetricHandles,
  MetricLabels,
  MetricRegistryOptions,
  MetricSeries,
  MetricSpec,
  MetricStatus,
  MetricType,
  RecordedSeries,
  RegisteredOperations,
} from './telemetry/metrics.js';
export {
  recordCommand,
  recordDelivery,
  recordJobFinished,
  recordJobStarted,
  recordOutboxBacklog,
  recordPublishedBatch,
  recordQuery,
} from './telemetry/metric-hooks.js';
export {
  KERNEL_SPANS,
  SHUTDOWN_TIMEOUT_MS as TRACING_SHUTDOWN_TIMEOUT_MS,
  SPAN_ATTRIBUTE_NAMES,
  UNTRACED_PATHS,
  currentTraceparent,
  inSpan,
  startTracing,
} from './telemetry/tracing.js';
export type {
  KernelSpan,
  KernelSpanName,
  KernelSpanOptions,
  SpanAttributeName,
  SpanAttributes,
  Tracing,
  TracingOptions,
} from './telemetry/tracing.js';
