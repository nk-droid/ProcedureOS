import { RUNTIME_AGGREGATES, RUNTIME_EVENTS } from '@procedureos/contracts';
import type { AuditWriter, Instant, OutboxWriter, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { Effect, ExecState, ReduceOk } from '@procedureos/runtime-core';
import type { RunHeader, RuntimeStateRepository } from '../repo/state-repository.js';

export type PersistDeps = {
  readonly repo: RuntimeStateRepository;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
};

export type PersistInput = {
  readonly header: RunHeader;
  /** The locked state the reducer started from; `null` for a new run. */
  readonly before: ExecState | null;
  readonly result: ReduceOk;
  /** The unit's single trusted `now`. */
  readonly occurredAt: Instant;
};

export type PersistOutcome = {
  /** The run revision after the write (events carry it as their aggregate revision). */
  readonly executionRevision: number;
  /** Effects for the shell: human-work hooks and advance requests (S10-DR-082). */
  readonly effects: readonly Effect[];
};

const SCHEMA_VERSIONS: ReadonlyMap<string, number> = new Map(
  RUNTIME_EVENTS.map((event) => [event.type, event.schemaVersion]),
);

/**
 * The diff writer (S10-DR-080, T10-016): writes the reducer's next state over the locked state it
 * started from, then its audit records and outbox events, all in the caller's transaction, so
 * state, audit and events commit together or not at all. Rows are written in the S10-DR-081 lock
 * order: run, steps, obligations, then variables. Nothing is deleted; an unchanged row is not
 * touched. Jobs are the orchestrator's (T10-017): advance requests come back as effects.
 */
export async function persistExecState(
  tx: Tx,
  deps: PersistDeps,
  input: PersistInput,
): Promise<PersistOutcome> {
  const { header, before, result } = input;
  const after = result.state;
  let executionRevision: number;
  if (before === null) {
    await deps.repo.insertRun(tx, header, after.run);
    executionRevision = 1;
  } else if (same(before.run, after.run)) {
    executionRevision = before.run.revisions.execution;
  } else {
    executionRevision = await deps.repo.updateRun(tx, before.run, after.run);
  }

  const priorSteps = new Map(before?.steps.map((s) => [s.stepId, s]) ?? []);
  for (const step of after.steps) {
    const prior = priorSteps.get(step.stepId);
    if (prior === undefined) await deps.repo.insertStep(tx, header, after.run, step);
    else if (!same(prior, step)) await deps.repo.updateStep(tx, header, after.run, prior, step);
    priorSteps.delete(step.stepId);
  }
  const priorObligations = new Map(before?.obligations.map((o) => [o.obligationId, o]) ?? []);
  for (const obligation of after.obligations) {
    const prior = priorObligations.get(obligation.obligationId);
    if (prior === undefined) await deps.repo.insertObligation(tx, header, after.run, obligation);
    else if (!same(prior, obligation)) {
      await deps.repo.updateObligation(tx, header, after.run, obligation);
    }
    priorObligations.delete(obligation.obligationId);
  }
  if (priorSteps.size > 0 || priorObligations.size > 0) {
    throw new KernelInvariantError(
      'runtime.row_dropped',
      'the reducer dropped a step or obligation; runtime rows are never deleted',
    );
  }
  for (const [key, variable] of Object.entries(after.variables)) {
    const prior = before?.variables[key];
    if (prior?.version !== variable.version) {
      await deps.repo.writeVariable(tx, header, after.run, prior, variable);
    }
  }

  for (const audit of result.audits) await deps.audit.append(tx, audit);
  for (const event of result.events) {
    const schemaVersion = SCHEMA_VERSIONS.get(event.type);
    if (schemaVersion === undefined) {
      throw new KernelInvariantError('runtime.event_unknown', `no S10 event ${event.type}`);
    }
    await deps.outbox.enqueue(tx, {
      eventType: event.type,
      schemaVersion,
      aggregate: { type: RUNTIME_AGGREGATES.run, id: after.run.runId, revision: executionRevision },
      data: event.data,
      occurredAt: input.occurredAt,
      tenantId: header.tenantId,
      dataOrigin: after.run.dataOrigin,
      ...(header.namespace === null ? {} : { namespace: header.namespace }),
    });
  }
  return { executionRevision, effects: result.effects };
}

/** Rows are plain data built by the same reducer, so JSON equality is value equality. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
