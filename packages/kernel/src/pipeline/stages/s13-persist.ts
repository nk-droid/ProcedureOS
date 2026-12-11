import type {
  AuditEventInput,
  AuthzDecision,
  CommandEnvelope,
  Instant,
  Sha256,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { AuthzRecord, KernelAuditWriter } from '../../audit/writer.js';
import { KernelInvariantError } from '../../errors/invariant.js';
import { completeIdempotency } from '../../idempotency/store.js';
import type { StoredResponse } from '../../idempotency/store.js';
import type { KernelJobScheduler } from '../../jobs/scheduler.js';
import type { KernelOutboxWriter } from '../../outbox/writer.js';
import type { HandlerEffects, HandlerResult, HandlerTransition } from '../handler-context.js';
import type { AnyCommandDefinition } from '../registry.js';
import type { CommandTarget } from '../target.js';

export type PersistInput = {
  readonly definition: AnyCommandDefinition;
  readonly ctx: TrustedContext;
  readonly envelope: Pick<CommandEnvelope, 'commandId' | 'idempotencyKey'>;
  readonly payload: Record<string, unknown>;
  readonly requestHash: Sha256;
  /** `null` for `AUTHENTICATED_ONLY` commands. */
  readonly decision: AuthzDecision | null;
  readonly target: CommandTarget | undefined;
  /** The command's single clock reading; every audit row of the command carries it. */
  readonly now: Instant;
  readonly output: HandlerResult<unknown>;
  readonly effects: HandlerEffects;
};

export type PersistWriters = {
  readonly audit: Pick<KernelAuditWriter, 'appendCommand' | 'appendMany'>;
  readonly outbox: Pick<KernelOutboxWriter, 'enqueueMany'>;
  readonly jobs: Pick<KernelJobScheduler, 'schedule'>;
};

/** `<aggregate>:<id>`; the `Ok` envelope allows keys of at most 64 characters. */
const REVISION_KEY = /^[a-z][a-z0-9_]{1,63}:[\x21-\x7e]+$/;
const MAX_REVISION_KEY_LENGTH = 64;

const defect = (invariant: string, message: string) =>
  new KernelInvariantError(`pipeline.${invariant}`, message);

/**
 * The response of a successful command (S02-DR-025): the result as its schema parses it, the new
 * revisions and 200, or 202 when the handler accepted work that finishes later. A result outside
 * its schema or malformed revisions are code defects.
 */
export function commandResponse(
  definition: Pick<AnyCommandDefinition, 'name' | 'result'>,
  ctx: Pick<TrustedContext, 'correlationId'>,
  output: HandlerResult<unknown>,
): StoredResponse {
  const shaped = output as Partial<HandlerResult<unknown>> | null;
  if (typeof shaped !== 'object' || shaped === null || typeof shaped.revisions !== 'object') {
    throw defect('invalid_handler_result', `${definition.name} returned no HandlerResult`);
  }
  const parsed = definition.result.safeParse(output.result);
  if (!parsed.success) {
    throw defect('invalid_result', `${definition.name} returned a result outside its schema`);
  }
  const revisions: Record<string, number> = {};
  for (const [key, revision] of Object.entries(output.revisions)) {
    if (
      key.length > MAX_REVISION_KEY_LENGTH ||
      !REVISION_KEY.test(key) ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    ) {
      throw defect('invalid_revisions', `${definition.name} returned an invalid revision`);
    }
    revisions[key] = revision;
  }
  return {
    status: output.accepted === true ? 202 : 200,
    body: { ok: true, result: parsed.data, correlationId: ctx.correlationId, revisions },
  };
}

function authzRecord(decision: AuthzDecision): AuthzRecord {
  return {
    evaluatedPrincipal: decision.evaluatedPrincipal,
    policyVersionId: decision.policyVersionId,
    ...(decision.viaDelegationId === undefined
      ? {}
      : { viaDelegationId: decision.viaDelegationId }),
    reasons: [...decision.reasons],
  };
}

function transitionAudit(command: string, change: HandlerTransition): AuditEventInput {
  return {
    kind: 'TRANSITION',
    action: change.action ?? command,
    aggregate: {
      type: change.aggregate.type,
      id: change.aggregate.id,
      revision: change.after.revision,
    },
    before: change.before,
    after: change.after,
    ...(change.refs === undefined ? {} : { refs: change.refs }),
  };
}

/**
 * S13 (S02-DR-023, AUD-001, IAM-007): in the command's transaction, one `COMMAND` audit row with
 * the authorization record, a `TRANSITION` row per declared transition plus the handler's own
 * audit rows, the outbox events, the jobs (continuations name the `COMMAND` row) and the completed
 * idempotency record. Any failure rolls the whole command back; a response over 64 KiB is a
 * definition defect (S02-DR-044, E-26).
 */
export async function persistCommand(
  tx: Tx,
  input: PersistInput,
  writers: PersistWriters,
): Promise<StoredResponse> {
  const { definition, ctx, effects, now, target } = input;
  const response = commandResponse(definition, ctx, input.output);
  const revision =
    target === undefined ? undefined : response.body.revisions?.[`${target.type}:${target.id}`];
  const auditEventId = await writers.audit.appendCommand(tx, {
    action: definition.name,
    commandId: input.envelope.commandId,
    controlled: definition.controlled,
    ...(input.decision === null ? {} : { authz: authzRecord(input.decision) }),
    requestHash: input.requestHash,
    ...(target === undefined
      ? {}
      : { aggregate: { ...target, ...(revision === undefined ? {} : { revision }) } }),
    ...(definition.auditRefs === undefined
      ? {}
      : { refs: definition.auditRefs(input.payload, response.body.result) }),
    ...(definition.auditPayload === undefined ? {} : { payload: input.payload }),
    occurredAt: now,
  });
  const audits = [
    ...effects.transitions.map((change) => transitionAudit(definition.name, change)),
    ...effects.audits,
  ];
  if (audits.length > 0) await writers.audit.appendMany(tx, audits, { occurredAt: now });
  if (effects.events.length > 0) await writers.outbox.enqueueMany(tx, effects.events);
  for (const { job, continuation } of effects.jobs) {
    await writers.jobs.schedule(
      tx,
      continuation === undefined
        ? job
        : {
            ...job,
            continuationOf: {
              command: continuation,
              auditEventId,
              correlationId: ctx.correlationId,
            },
          },
    );
  }
  await completeIdempotency(tx, ctx, definition.name, input.envelope.idempotencyKey, response);
  return response;
}
