<!-- Generated from KERNEL_METRICS in packages/kernel/src/telemetry/metrics.ts. Do not edit; run: POS_UPDATE_METRICS_DOC=1 pnpm --filter @procedureos/kernel exec vitest run src/telemetry/metric-catalog-doc.test.ts -->

# Kernel metrics catalog

The S02 metrics catalog (design §8.2, S02-DR-124), handed to S22 for dashboards and alerts (IF-47). Import `KERNEL_METRICS` from `@procedureos/kernel` for the typed form.

Every label set is finite. A value outside its label's set is recorded as `other`, so a caller cannot add series. No label names a tenant, account or other identifier, and the process refuses to start if one does. `""` marks a series with no code or stage, such as a success.

Status `pending` means the series is declared, so dashboards and the label guard see it, but what records it belongs to a later task.

## Series

| Series | Type | Labels | Recorded by | Status |
| --- | --- | --- | --- | --- |
| `pos_http_requests_total` | counter | `route`: registry [route](#registry-route)<br>`status_class`: `1xx`, `2xx`, `3xx`, `4xx`, `5xx` | control plane: public HTTP server (onResponse) | emitted |
| `pos_http_request_duration_seconds` | histogram | `route`: registry [route](#registry-route)<br>`status_class`: `1xx`, `2xx`, `3xx`, `4xx`, `5xx` | control plane: public HTTP server (onResponse) | emitted |
| `pos_fit_verifications_total` | counter | `result`: `verified`, `rejected`<br>`reason`: registry [fit_reason](#registry-fit_reason), plus `""` | control plane: S1 authentication | emitted |
| `pos_jwks_refresh_total` | counter | `result`: `ok`, `error` | control plane: JWKS cache | emitted |
| `pos_jwks_keys` | gauge | none | control plane: JWKS cache | emitted |
| `pos_command_total` | counter | `command`: registry [command](#registry-command), plus `unknown`<br>`result`: `SUCCEEDED`, `REPLAYED`, `REJECTED`<br>`code`: one of 45 values, see [code](#code-values)<br>`stage`: one of 14 values, see [stage](#stage-values) | kernel: command bus (CommandBusHooks.onCompleted) | emitted |
| `pos_command_duration_seconds` | histogram | `command`: registry [command](#registry-command), plus `unknown`<br>`result`: `SUCCEEDED`, `REPLAYED`, `REJECTED` | kernel: command bus (CommandBusHooks.onCompleted) | emitted |
| `pos_command_stage_duration_seconds` | histogram | `stage`: one of 13 values, see [stage-2](#stage-2-values) | kernel: command bus (CommandSummary.stages) | emitted |
| `pos_query_total` | counter | `query`: registry [query](#registry-query), plus `unknown`<br>`result`: `SUCCEEDED`, `REJECTED`<br>`code`: one of 45 values, see [code](#code-values) | kernel: query bus (QueryBusHooks.onCompleted) | emitted |
| `pos_query_duration_seconds` | histogram | `query`: registry [query](#registry-query), plus `unknown` | kernel: query bus (QueryBusHooks.onCompleted) | emitted |
| `pos_idempotency_replays_total` | counter | `command`: registry [command](#registry-command), plus `unknown` | kernel: command bus (REPLAYED) | emitted |
| `pos_idempotency_key_reused_total` | counter | `command`: registry [command](#registry-command), plus `unknown` | kernel: command bus (IDEMPOTENCY_KEY_REUSED) | emitted |
| `pos_tx_retries_total` | counter | `reason`: `serialization`, `deadlock` | kernel: command bus (CommandBusHooks.onTxRetry) | emitted |
| `pos_authz_calls_total` | counter | `result`: `allow`, `deny`, `error`, `timeout` | control plane: authorization binding (S9); duration is S03 pos_authz_duration_seconds | emitted |
| `pos_audit_events_total` | counter | `kind`: `COMMAND`, `TRANSITION`, `REJECTION`, `SYSTEM`, `ADMIN`, `READ`, `SECURITY`<br>`result`: `SUCCEEDED`, `REJECTED`, `ERROR` | kernel: audit writer (a later S02 task; rows are counted on commit) | pending |
| `pos_audit_payload_rejected_total` | counter | `action`: matching `^[a-z][A-Za-z0-9._]{0,79}$`, at most 200 values | kernel: audit writer (onPayloadRejected) | emitted |
| `pos_audit_rejection_write_failures_total` | counter | none | kernel: command bus (onRejectionWriteFailed) | emitted |
| `pos_audit_default_partition_rows` | gauge | none | worker: kernel.partitions.ensure | emitted |
| `pos_outbox_pending` | gauge | none | worker: outbox publisher backlog probe | emitted |
| `pos_outbox_oldest_pending_age_seconds` | gauge | none | worker: outbox publisher backlog probe | emitted |
| `pos_outbox_published_total` | counter | `event_type`: registry [event_type](#registry-event_type) | kernel: outbox publisher (onBatch) | emitted |
| `pos_outbox_fanout_failures_total` | counter | `event_type`: registry [event_type](#registry-event_type) | kernel: outbox publisher (onBatch) | emitted |
| `pos_outbox_publish_lag_seconds` | histogram | none | kernel: outbox publisher (onBatch) | emitted |
| `pos_event_deliveries_total` | counter | `consumer`: registry [consumer](#registry-consumer)<br>`result`: `PROCESSED`, `DUPLICATE`, `STALE`, `FAILED` | kernel: delivery task (DeliveryHooks.onDelivered) | emitted |
| `pos_event_delivery_duration_seconds` | histogram | `consumer`: registry [consumer](#registry-consumer)<br>`result`: `PROCESSED`, `DUPLICATE`, `STALE`, `FAILED` | kernel: delivery task (DeliveryHooks.onDelivered) | emitted |
| `pos_event_duplicates_total` | counter | `consumer`: registry [consumer](#registry-consumer) | kernel: delivery task (DUPLICATE) | emitted |
| `pos_event_stale_ignored_total` | counter | `consumer`: registry [consumer](#registry-consumer) | kernel: delivery task (STALE) | emitted |
| `pos_inbound_events_total` | counter | `source`: `FORGE_EVENT`, `INTERNAL_EVENT`, `RECONCILIATION`<br>`event_kind`: registry [inbound_kind](#registry-inbound_kind)<br>`result`: `ACCEPTED`, `DUPLICATE`, `REJECTED` | control plane: Forge event ingress (POST /v1/events/forge/{eventKind}) | emitted |
| `pos_jobs_total` | counter | `task`: registry [task](#registry-task)<br>`result`: `SUCCEEDED`, `RETRY_SCHEDULED`, `DEAD_LETTERED`, `PHYSICAL_RETRY` | kernel: task wrapper (JobHooks.onAttemptFinished) | emitted |
| `pos_job_duration_seconds` | histogram | `task`: registry [task](#registry-task) | kernel: task wrapper (JobHooks.onAttemptFinished) | emitted |
| `pos_job_pickup_delay_seconds` | histogram | `task`: registry [task](#registry-task) | kernel: task wrapper (JobHooks.onAttemptStarted) | emitted |
| `pos_jobs_retried_total` | counter | `task`: registry [task](#registry-task) | kernel: task wrapper (RETRY_SCHEDULED) | emitted |
| `pos_jobs_dead_lettered_total` | counter | `task`: registry [task](#registry-task) | kernel: task wrapper (DEAD_LETTERED) | emitted |
| `pos_dlq_open_items` | gauge | `source_kind`: `JOB`, `EVENT_DELIVERY`, `OUTBOX_FANOUT`, `INBOUND_EVENT` | worker: dead-letter gauge probe (a later S02 task) | pending |
| `pos_worker_recovered_jobs_total` | counter | none | worker: kernel.workers.sweep | emitted |
| `pos_cron_executions_total` | counter | `key`: registry [cron](#registry-cron) | worker: job runner cron hooks | emitted |
| `pos_publisher_heartbeat_age_seconds` | gauge | none | worker: outbox publisher (read at scrape) | emitted |
| `pos_rate_limited_total` | counter | `scope`: `tenant`, `principal`, `surface`<br>`surface`: one of 11 values, see [surface](#surface-values) | control plane: S2 rate limiter (a later S02 task) | pending |
| `pos_security_signals_total` | counter | `signal`: `CLIENT_IDENTITY_FIELD`, `INVARIANT_VIOLATION`, `INVALID_EVENT_PAYLOAD`, `TENANCY_INSTALLATION_NOT_ACCEPTED` | control plane: security.* logs | emitted |
| `pos_kernel_invariant_violations_total` | counter | `invariant`: matching `^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){1,3}$`, at most 200 values | kernel: buses, task wrapper, publisher and delivery (onInvariant) | emitted |
| `pos_source_blob_integrity_failures_total` | counter | `kind`: `raw`, `norm` | control plane: source snapshot blob store (S04) | emitted |
| `pos_db_pool_in_use` | gauge | `pool`: `app`, `kernel`, `worker` | kernel: database pools (a later S02 task) | pending |
| `pos_db_pool_waiting` | gauge | `pool`: `app`, `kernel`, `worker` | kernel: database pools (a later S02 task) | pending |
| `pos_db_errors_total` | counter | `sqlstate_class`: matching `^[0-9A-Z]{2}$`, at most 64 values | kernel: database error mapping (a later S02 task) | pending |
| `pos_log_fields_dropped_total` | counter | none | kernel: logger (onFieldsDropped) | emitted |
| `pos_clock_regressions_total` | counter | none | kernel: system clock (onRegression) | emitted |
| `pos_flag_cache_invalidations_total` | counter | none | control plane: flag change listener | emitted |
| `pos_flag_expired_total` | counter | `key`: registry [flag](#registry-flag) | control plane: flag cache | emitted |
| `pos_flag_cache_listener_up` | gauge | none | control plane: flag change listener (beyond design §8.2) | emitted |
| `pos_event_loop_lag_seconds` | gauge | none | control plane: event-loop monitor (read at scrape) | emitted |

## Help and buckets

- `pos_http_requests_total`: HTTP requests on the public port, by route pattern and status class.
- `pos_http_request_duration_seconds`: HTTP request duration on the public port, by route pattern and status class. Buckets (upper bounds): 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10.
- `pos_fit_verifications_total`: Forge invocation token verifications, by result and rejection reason.
- `pos_jwks_refresh_total`: JWKS refreshes, by result.
- `pos_jwks_keys`: Keys in the JWKS key set last fetched.
- `pos_command_total`: Commands, by command, result, error code and rejection stage.
- `pos_command_duration_seconds`: Command duration, by command and result. Buckets (upper bounds): 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10.
- `pos_command_stage_duration_seconds`: Time commands spent in each pipeline stage. Buckets (upper bounds): 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5.
- `pos_query_total`: Queries, by query, result and error code.
- `pos_query_duration_seconds`: Query duration, by query. Buckets (upper bounds): 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10.
- `pos_idempotency_replays_total`: Stored responses replayed for a repeated idempotency key, by command.
- `pos_idempotency_key_reused_total`: Idempotency keys reused with a different request, by command.
- `pos_tx_retries_total`: Command transactions retried, by reason.
- `pos_authz_calls_total`: Calls to AuthorizationService.authorize, by result.
- `pos_audit_events_total`: Audit rows committed, by kind and result.
- `pos_audit_payload_rejected_total`: Audit payloads omitted because their schema rejected them (non-strict environments), by action.
- `pos_audit_rejection_write_failures_total`: Rejections whose audit row and event could not be written.
- `pos_audit_default_partition_rows`: Rows in the DEFAULT audit partition (capped at 100,000); any row needs an operator.
- `pos_outbox_pending`: Outbox events waiting to be published.
- `pos_outbox_oldest_pending_age_seconds`: Age of the oldest outbox event waiting to be published.
- `pos_outbox_published_total`: Outbox events published to their subscribers, by event type.
- `pos_outbox_fanout_failures_total`: Outbox fan-outs that failed and were retried or dead-lettered, by event type.
- `pos_outbox_publish_lag_seconds`: Time from an outbox insert to its publication. Buckets (upper bounds): 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300.
- `pos_event_deliveries_total`: Event delivery attempts, by consumer and result.
- `pos_event_delivery_duration_seconds`: Event delivery attempt duration, by consumer and result. Buckets (upper bounds): 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30.
- `pos_event_duplicates_total`: Deliveries of an event the consumer had already received, by consumer.
- `pos_event_stale_ignored_total`: Deliveries ignored for a revision at or below the last one processed, by consumer.
- `pos_inbound_events_total`: Inbound events received, by source, event kind and result.
- `pos_jobs_total`: Job attempts, by task and result.
- `pos_job_duration_seconds`: Job attempt duration, by task. Buckets (upper bounds): 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300.
- `pos_job_pickup_delay_seconds`: Time from a job becoming due to its attempt starting, by task. Buckets (upper bounds): 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300.
- `pos_jobs_retried_total`: Job retries scheduled, by task.
- `pos_jobs_dead_lettered_total`: Jobs handed to the dead-letter queue, by task.
- `pos_dlq_open_items`: Open dead-letter items, by source kind.
- `pos_worker_recovered_jobs_total`: Jobs released by the crash-recovery sweeper after their worker died.
- `pos_cron_executions_total`: Cron ticks whose job started, by cron key.
- `pos_publisher_heartbeat_age_seconds`: Seconds since the outbox publisher last committed a batch.
- `pos_rate_limited_total`: Requests refused by a rate limit, by bucket scope and surface.
- `pos_security_signals_total`: Security signals, by signal.
- `pos_kernel_invariant_violations_total`: Kernel invariant violations (code defects), by invariant.
- `pos_source_blob_integrity_failures_total`: Snapshot blobs whose bytes failed their content hash on read, by blob kind.
- `pos_db_pool_in_use`: Pooled connections checked out, by pool.
- `pos_db_pool_waiting`: Callers waiting for a pooled connection, by pool.
- `pos_db_errors_total`: Database errors, by SQLSTATE class.
- `pos_log_fields_dropped_total`: Log fields dropped by the allow-list (S02-DR-120).
- `pos_clock_regressions_total`: Wall-clock readings earlier than the previous one.
- `pos_flag_cache_invalidations_total`: Flag cache evictions on NOTIFY pos_flags.
- `pos_flag_expired_total`: Flag evaluations that fell back past an expired flag or override, by flag key.
- `pos_flag_cache_listener_up`: Whether the flag cache hears pos_flags (1) or relies on its TTL alone (0).
- `pos_event_loop_lag_seconds`: Event-loop delay p99 over the last 10 s window.

## Label registries

Registry labels take their values from a registry the process seals at startup, at most 500 each.

### Registry command

Names in the sealed command registry.

### Registry query

Names in the sealed query registry.

### Registry task

Keys in the sealed task registry.

### Registry consumer

Consumer keys in the sealed subscription registry.

### Registry event_type

Event types the registered commands may emit.

### Registry cron

Keys of the registered cron tasks.

### Registry flag

Keys in the feature flag catalog.

### Registry route

Public route patterns, plus `unmatched`.

### Registry fit_reason

FIT verification failure reasons.

### Registry inbound_kind

Kinds in the sealed Forge event registry.

## Label value sets

### code values

`VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT_STALE_REVISION`, `IDEMPOTENCY_KEY_REUSED`, `PRECONDITION_FAILED`, `SOD_VIOLATION`, `DELEGATION_INVALID`, `CONTEXT_INCOMPLETE`, `CONTEXT_STALE`, `CONTEXT_CONFLICT`, `SCOPE_AMBIGUOUS`, `DECISION_SUPERSEDED`, `OBLIGATION_UNSATISFIED`, `STEP_NOT_ACTIONABLE`, `HOLD_ACTIVE`, `EVIDENCE_INVALID`, `EVIDENCE_NOT_APPLICABLE`, `EVIDENCE_NOT_ACCEPTED`, `WAIVER_NOT_PERMITTED`, `DISPOSITION_NOT_PERMITTED`, `ADAPTER_CAPABILITY_INSUFFICIENT`, `EXTERNAL_RESULT_UNKNOWN`, `NO_ELIGIBLE_VERSION`, `VERSION_IMMUTABLE`, `PUBLICATION_BLOCKED`, `MIGRATION_PLAN_STALE`, `MIGRATION_NOT_PERMITTED`, `DRAFT_STALE`, `AI_UNAVAILABLE`, `AI_OUTPUT_REJECTED`, `SOURCE_UNAVAILABLE`, `SOURCE_ACCESS_DENIED`, `RATE_LIMITED`, `DEPENDENCY_UNAVAILABLE`, `INTERNAL_ERROR`, `EXECUTION_NOT_ACTIONABLE`, `HOLD_RELEASE_CONDITIONS_UNMET`, `CHANGE_DISPOSITION_NOT_PERMITTED`, `MIGRATION_DECISIONS_UNRESOLVED`, `LEGAL_HOLD_ACTIVE`, `INTEGRATION_NOT_CONFIGURED`, `SOURCE_RESPONSE_TOO_LARGE`, `""`

### stage values

`S2`, `S3`, `S4`, `S5`, `S6`, `S7`, `S8`, `S9`, `S10`, `S11`, `S12`, `S13`, `S14`, `""`

### stage-2 values

`S2`, `S3`, `S4`, `S5`, `S6`, `S7`, `S8`, `S9`, `S10`, `S11`, `S12`, `S13`, `S14`

### surface values

`UI_GLOBAL_PAGE`, `UI_PROJECT_PAGE`, `UI_ISSUE_PANEL`, `UI_MACRO`, `UI_ADMIN`, `ROVO_ACTION`, `MCP_TOOL`, `PRODUCT_TRIGGER`, `LIFECYCLE`, `SCHEDULED`, `WORKER`
