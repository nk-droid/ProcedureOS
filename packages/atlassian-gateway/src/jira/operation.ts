import { formatInstant } from '@procedureos/contracts';
import type { Clock } from '@procedureos/contracts';
import { accessContextFor, callProfile } from '../call.js';
import type { CallProfile, GatewayCall, GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { DEFAULT_GATEWAY_HTTP_CONFIG } from '../http/request.js';
import type { GatewayCore, GatewayResult, UpstreamRequest } from '../http/request.js';
import { nowMs } from '../http/scheduler.js';
import type { GatewayOperationClass } from '../policy/operation-class.js';
import { policyGrant } from '../policy/principal-policy.js';
import type { FieldRestriction } from '../policy/principal-policy.js';

/** What a Jira client needs besides the call: the request pipeline and the clock. */
export type JiraClientDeps = {
  readonly core: GatewayCore;
  readonly clock: Clock;
  /**
   * Budget of one client method, all of its requests included (S15-DR-021/022). Defaults to the
   * per-call budgets of `DEFAULT_GATEWAY_HTTP_CONFIG`.
   */
  readonly operationBudgetMs?: Readonly<Record<CallProfile, number>>;
};

const DEFAULT_OPERATION_BUDGET_MS: Readonly<Record<CallProfile, number>> = Object.freeze({
  INTERACTIVE: DEFAULT_GATEWAY_HTTP_CONFIG.interactive.budgetMs,
  JOB: DEFAULT_GATEWAY_HTTP_CONFIG.job.budgetMs,
});

const ISSUE_READS = [
  'DISPLAY_READ',
  'CONTEXT_RESOLUTION_INTERACTIVE',
  'CONTEXT_REFRESH_BACKGROUND',
  'LINK_METADATA_SYNC',
  // Readback and lookup-before-retry of a work-item job (design §6.4).
  'WORK_ITEM_WRITE',
] as const satisfies readonly GatewayOperationClass[];
const CONFIGURATION_READS = [
  'DISPLAY_READ',
  'CONTEXT_RESOLUTION_INTERACTIVE',
  'CONTEXT_REFRESH_BACKGROUND',
  'WORK_ITEM_WRITE',
  // Rule targets and permission gaps (design §3.4).
  'HEALTH_PROBE',
] as const satisfies readonly GatewayOperationClass[];
const IDENTITY_READS = [
  'IDENTITY_LOOKUP',
  'DISPLAY_READ',
] as const satisfies readonly GatewayOperationClass[];
const PROPERTY_WRITES = [
  'WORK_ITEM_WRITE',
  'STATUS_REFLECTION_WRITE',
] as const satisfies readonly GatewayOperationClass[];

/**
 * The operation classes each client method may run under. The principal policy decides whether a
 * class is allowed for the caller; this table keeps a call from declaring one class and doing
 * another (a write under `DISPLAY_READ`, an issue read under `IDENTITY_LOOKUP`).
 */
export const JIRA_METHOD_CLASSES = Object.freeze({
  getIssue: ISSUE_READS,
  searchJql: ISSUE_READS,
  searchJqlPage: ISSUE_READS,
  visibleIssueIds: ISSUE_READS,
  getProject: CONFIGURATION_READS,
  listProjects: CONFIGURATION_READS,
  getFields: CONFIGURATION_READS,
  getIssueTypesForProject: CONFIGURATION_READS,
  getMyPermissions: CONFIGURATION_READS,
  getProjectIssueSecurity: CONFIGURATION_READS,
  getUsers: IDENTITY_READS,
  findGroups: IDENTITY_READS,
  groupMembers: IDENTITY_READS,
  getUserGroups: ['IDENTITY_LOOKUP'],
  isSiteOrProductAdmin: ['IDENTITY_LOOKUP'],
  createIssue: ['WORK_ITEM_WRITE'],
  upsertRemoteLink: ['WORK_ITEM_WRITE'],
  setIssueProperty: PROPERTY_WRITES,
  getIssueProperty: PROPERTY_WRITES,
  serverInfo: ['HEALTH_PROBE'],
} as const satisfies Readonly<Record<string, readonly GatewayOperationClass[]>>);
export type JiraMethod = keyof typeof JIRA_METHOD_CLASSES;

/** One client method invocation, bound to its call with a deadline fixed at the start. */
export type JiraOperation = {
  readonly call: GatewayCall;
  /** The policy cell's field restriction; `NONE` when the policy denies (the core then refuses). */
  readonly restriction: FieldRestriction;
  execute<T>(request: UpstreamRequest<T>): Promise<GatewayResult<T>>;
  /** Meta for a result built from several responses: the first `retrievedAt`, total duration. */
  combine(first: GatewayMeta): GatewayMeta;
  /** Meta for a result no response body produced, such as a 404 read as "absent". */
  local(): GatewayMeta;
};

/**
 * Starts a method: checks the method against the call's operation class (`FORBIDDEN` before any
 * I/O), then fixes one deadline for every request the method makes, so paging cannot stretch a
 * 10 s interactive budget into one budget per page.
 */
export function beginOperation(
  deps: JiraClientDeps,
  call: GatewayCall,
  method: JiraMethod,
): JiraOperation {
  const allowed: readonly GatewayOperationClass[] = JIRA_METHOD_CLASSES[method];
  if (!allowed.includes(call.operationClass)) throw new GatewayError('FORBIDDEN');

  const { core, clock } = deps;
  const started = nowMs(clock);
  const budgetMs = (deps.operationBudgetMs ?? DEFAULT_OPERATION_BUDGET_MS)[callProfile(call.ctx)];
  const requested = call.deadlineAt === undefined ? Number.NaN : Date.parse(call.deadlineAt);
  const deadlineMs = Number.isNaN(requested)
    ? started + budgetMs
    : Math.min(started + budgetMs, requested);
  const bound: GatewayCall = { ...call, deadlineAt: formatInstant(new Date(deadlineMs)) };
  const restriction =
    policyGrant(call.ctx.principal.type, call.operationClass, call.as)?.restriction ?? 'NONE';

  return {
    call: bound,
    restriction,
    execute: (request) => core.execute(bound, request),
    combine: (first) => ({ ...first, durationMs: nowMs(clock) - started }),
    local: () => ({
      retrievedAt: clock.now(),
      principalUsed: call.as,
      transport: core.transportKind,
      durationMs: nowMs(clock) - started,
      accessContext: accessContextFor(call.as),
    }),
  };
}

/** `true` when the error is the given gateway code. */
export const isGatewayCode = (error: unknown, code: GatewayError['code']): boolean =>
  error instanceof GatewayError && error.code === code;

/**
 * A page-size or cap argument: the default when absent, clamped into `[min, max]` (design §5.5),
 * `VALIDATION_FAILED` when it is not an integer.
 */
export function clampCount(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value)) throw new GatewayError('VALIDATION_FAILED');
  return Math.min(max, Math.max(min, value));
}
