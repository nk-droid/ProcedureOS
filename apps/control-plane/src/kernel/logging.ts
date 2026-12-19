import { createLogger as createKernelLogger, telemetryPseudonyms } from '@procedureos/kernel';
import type {
  KernelLoggerOptions,
  LogFieldSpecs,
  LogLevel,
  PosEnv,
  PosRole,
} from '@procedureos/kernel';
import type { DestinationStream, Logger } from 'pino';
import type { MetricRecorder } from './metrics.js';

export { telemetryPseudonyms } from '@procedureos/kernel';
export type { TelemetryPseudonyms } from '@procedureos/kernel';

/**
 * The control plane's logger: the kernel logger (`@procedureos/kernel` telemetry, S02-DR-120) with
 * this app's service name and the fields its composition logs beyond S02 design §8.1. A field not
 * allow-listed here or in the kernel is dropped and counted, so tokens, headers, bodies and raw
 * accountIds never reach a log line; people and installations appear only as `principalHash`,
 * `installationHash` and `cloudHash`.
 */
export const CONTROL_PLANE_LOG_FIELDS: LogFieldSpecs = Object.freeze({
  // Process and dependencies
  buildSha: 'string',
  port: 'number',
  adminPort: 'number',
  pool: 'string',
  errorName: 'string',
  regressionMs: 'number',
  invariant: 'string',
  checks: 'names',
  loadedKinds: 'names',
  missingKinds: 'names',
  trigger: 'string',
  // HTTP and FIT verification
  method: 'string',
  deadlineMs: 'number',
  environmentId: 'string',
  moduleKey: 'string',
  moduleType: 'string',
  installationBound: 'boolean',
  forwardedTokens: 'names',
  workspace: 'string',
  // Tenancy and listeners
  via: 'string',
  reconnected: 'boolean',
  retryInMs: 'number',
  // ADM-007 overview providers
  section: 'string',
  stale: 'boolean',
  // S15 gateway signals (labels only: no tokens, URLs or bodies)
  product: 'string',
  operation: 'string',
  operationClass: 'string',
  gatewayMode: 'string',
  upstreamRow: 'string',
  health: 'string',
  // AI drafter calls and runs (counts, tokens and codes only: no prompts, replies or source text)
  pass: 'string',
  round: 'number',
  outcome: 'string',
  inputTokens: 'number',
  outputTokens: 'number',
  mode: 'string',
  kind: 'string',
  fallbackReason: 'string',
  repairRounds: 'number',
  // Rovo/MCP tool calls: the tool, its answer status and the NAMES of the body keys (no values)
  tool: 'string',
  status: 'string',
  bodyKeys: 'names',
  defect: 'string',
});

export const CONTROL_PLANE_SERVICE = 'procedureos-control-plane';

export type ControlPlaneLoggerOptions = Omit<KernelLoggerOptions, 'service' | 'fields'> & {
  readonly service?: string;
};

export function createLogger(
  options: ControlPlaneLoggerOptions,
  destination?: DestinationStream,
): Logger {
  return createKernelLogger(
    { service: CONTROL_PLANE_SERVICE, ...options, fields: CONTROL_PLANE_LOG_FIELDS },
    destination,
  );
}

/** What {@link processLogger} reads of the process configuration. */
export type ProcessLogConfig = {
  readonly LOG_LEVEL: LogLevel;
  readonly POS_ENV: PosEnv;
  readonly POS_VERSION: string;
  readonly POS_INSTANCE_ID: string;
};

/**
 * A process's logger (on stdout unless `destination` is given), with its base fields from the
 * configuration and dropped fields counted in `pos_log_fields_dropped_total` (S02 design §8.2).
 */
export function processLogger(
  role: PosRole,
  config: ProcessLogConfig,
  metrics: MetricRecorder,
  destination?: DestinationStream,
): Logger {
  return createLogger(
    {
      level: config.LOG_LEVEL,
      role,
      env: config.POS_ENV,
      version: config.POS_VERSION,
      instanceId: config.POS_INSTANCE_ID,
      onFieldsDropped: (count) => {
        metrics.record((m) => {
          m.pos_log_fields_dropped_total.inc({}, count);
        });
      },
    },
    destination,
  );
}

/** The pseudonyms of `TELEMETRY_PSEUDONYM_SALT`; the kernel's `telemetryPseudonyms`. */
export const accountPseudonymizer = telemetryPseudonyms;
