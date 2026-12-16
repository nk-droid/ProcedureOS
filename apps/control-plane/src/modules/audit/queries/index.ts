import { AUDIT_QUERIES } from '@procedureos/contracts';
import type {
  AuditEventView,
  AuditFilter,
  AuditReader,
  AuthzFacts,
  PrefixedId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import {
  buildTimeline,
  isRejection,
  toAuditQueryView,
  toRejectedAttempt,
} from '../domain/views.js';

/** Facts of a run for S9, from the runtime (the composition root adapts it). */
export type AuditRunFacts = {
  authzFacts(
    tx: Tx,
    ctx: TrustedContext,
    target: { readonly kind: 'EXECUTION'; readonly runId: PrefixedId<'run'> },
  ): Promise<AuthzFacts | null>;
};

export type AuditQueryDeps = { readonly reader: AuditReader; readonly runs: AuditRunFacts };

const PAGE = 200;
const MAX_ENTRIES = 1000;

const runResource =
  (deps: AuditQueryDeps) =>
  async (
    tx: Tx,
    params: { readonly runId: string },
    ctx: TrustedContext,
  ): Promise<ResolvedResource | null> => {
    const runId = params.runId as PrefixedId<'run'>;
    const facts = await deps.runs.authzFacts(tx, ctx, { kind: 'EXECUTION', runId });
    return facts === null ? null : { ref: { kind: 'EXECUTION', id: runId }, facts };
  };

/** Every audit event of a run, newest pages last, up to {@link MAX_ENTRIES}. */
async function eventsOfRun(
  deps: AuditQueryDeps,
  tx: Tx,
  runId: PrefixedId<'run'>,
): Promise<AuditEventView[]> {
  const out: AuditEventView[] = [];
  let cursor: string | undefined;
  while (out.length < MAX_ENTRIES) {
    const page = await deps.reader.byExecution(tx, runId, {
      limit: PAGE,
      ...(cursor === undefined ? {} : { cursor }),
    });
    out.push(...page.items);
    if (page.nextCursor === undefined) break;
    cursor = page.nextCursor;
  }
  return out.slice(0, MAX_ENTRIES);
}

/** `queryAuditEvents` (AUD-008): a filtered, allow-listed view; the total is never estimated. */
export function queryAuditEventsQuery(deps: AuditQueryDeps) {
  const SPEC = AUDIT_QUERIES.queryAuditEvents;
  return defineQuery({
    name: 'queryAuditEvents',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    async handler({ tx }, params) {
      const filter: AuditFilter = {
        occurredFrom: params.from,
        occurredUntil: params.until,
        ...(params.runId === undefined ? {} : { executionId: params.runId }),
        ...(params.procedureId === undefined ? {} : { procedureId: params.procedureId }),
        ...(params.procedureVersionId === undefined
          ? {}
          : { procedureVersionId: params.procedureVersionId }),
        ...(params.principalRef === undefined ? {} : { principalRef: params.principalRef }),
        ...(params.actions === undefined ? {} : { actions: params.actions }),
        ...(params.results === undefined ? {} : { results: params.results }),
        ...(params.correlationId === undefined ? {} : { correlationId: params.correlationId }),
        ...(params.subject === undefined ? {} : { subject: params.subject }),
      };
      const page = await deps.reader.query(tx, filter, { limit: PAGE });
      // No `totalEstimate`: a count could include events the caller's view omits.
      return { items: page.items.map(toAuditQueryView) };
    },
  });
}

/** `getExecutionTimeline`: the run's state changes and events in order (execution record view). */
export function getExecutionTimelineQuery(deps: AuditQueryDeps) {
  const SPEC = AUDIT_QUERIES.getExecutionTimeline;
  return defineQuery({
    name: 'getExecutionTimeline',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: SPEC.permission,
    resource: runResource(deps),
    async handler({ tx }, params) {
      const events = await eventsOfRun(deps, tx, params.runId);
      return { entries: buildTimeline(events, params.includeRejected) };
    },
  });
}

/** `getRejectedAttempts`: refused commands against the run, by code and time, never their payloads. */
export function getRejectedAttemptsQuery(deps: AuditQueryDeps) {
  const SPEC = AUDIT_QUERIES.getRejectedAttempts;
  return defineQuery({
    name: 'getRejectedAttempts',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: SPEC.permission,
    resource: runResource(deps),
    async handler({ tx }, params) {
      const events = await eventsOfRun(deps, tx, params.runId);
      return { items: events.filter(isRejection).map(toRejectedAttempt) };
    },
  });
}

export function auditQueries(deps: AuditQueryDeps) {
  return [
    queryAuditEventsQuery(deps),
    getExecutionTimelineQuery(deps),
    getRejectedAttemptsQuery(deps),
  ] as const;
}
