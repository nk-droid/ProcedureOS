import type {
  AuditWriter,
  HumanTaskGateway,
  IdGenerator,
  Instant,
  OutboxWriter,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, KernelInvariantError, fieldError } from '@procedureos/kernel';
import { PDL_EVALUATOR, createRuntimeEnv, reduce } from '@procedureos/runtime-core';
import type {
  ReduceOk,
  RuntimeEnv,
  RuntimeInput,
  RuntimeRejection,
} from '@procedureos/runtime-core';
import type { Orchestrator } from '../orchestrator/orchestrator.port.js';
import type { LoadedRun, RuntimeStateRepository } from '../repo/state-repository.js';
import type { PinnedIr } from './ir-cache.js';
import { persistExecState } from './persist.js';
import { findStep, humanStepView } from './views.js';

export type RuntimeEngineDeps = {
  readonly repo: RuntimeStateRepository;
  readonly audit: AuditWriter;
  readonly outbox: OutboxWriter;
  readonly orchestrator: Orchestrator;
  readonly ids: IdGenerator;
  /** S11 (IF-31); without it human steps stay `READY` until it is composed. */
  readonly human: HumanTaskGateway | null;
};

/** A core rejection as the command pipeline reports it (S10-DR-064). */
export function rejection(r: RuntimeRejection): DomainRejection {
  if (r.obligationKeys !== undefined && r.obligationKeys.length > 0) {
    return obligationsUnsatisfied(r.obligationKeys, r.detail);
  }
  return new DomainRejection(r.code, r.detail === undefined ? {} : { reason: r.detail });
}

/**
 * `OBLIGATION_UNSATISFIED` naming the open obligations (SEQ-07): the client sees each key as a
 * field error under `obligations`, the log the reason.
 */
export function obligationsUnsatisfied(
  keys: readonly string[],
  reason = 'CUSTOM:PREREQUISITE_OBLIGATIONS_OPEN',
): DomainRejection {
  return new DomainRejection('OBLIGATION_UNSATISFIED', {
    reason: `${reason}:${keys.join(',')}`,
    fieldErrors: keys
      .slice(0, 50)
      .map((key) => fieldError(['obligations', key], 'CUSTOM:OBLIGATION_UNSATISFIED')),
  });
}

/**
 * The imperative shell around the pure reducer (S10 design §2.2, T10-016/017/020): reduce one
 * input, persist the diff with its events and audits, then carry out the effects in the same
 * transaction — S11 activation (whose answer is reduced in turn), S11 closure and advance
 * requests. A refused input throws its rejection and nothing commits.
 */
export class RuntimeEngine {
  readonly #deps: RuntimeEngineDeps;

  constructor(deps: RuntimeEngineDeps) {
    this.#deps = deps;
  }

  env(now: Instant): RuntimeEnv {
    return createRuntimeEnv({ now, ids: this.#deps.ids, evaluator: PDL_EVALUATOR });
  }

  /**
   * Persists a state the core produced outside `apply` (a new run) and returns it locked, so the
   * same transaction can go on to apply its first checkpoint (S10-DR-081 lock order).
   */
  async persistNew(tx: Tx, loaded: LoadedRun, result: ReduceOk, now: Instant): Promise<LoadedRun> {
    await persistExecState(tx, this.#deps, {
      header: loaded.header,
      before: null,
      result,
      occurredAt: now,
    });
    const locked = await this.#deps.repo.lockState(tx, result.state.run.runId);
    if (locked === null) {
      throw new KernelInvariantError('runtime.run_not_persisted', 'new run not found after insert');
    }
    return locked;
  }

  async apply(
    tx: Tx,
    loaded: LoadedRun,
    pinned: PinnedIr,
    input: RuntimeInput,
    now: Instant,
  ): Promise<LoadedRun> {
    let current = loaded;
    const queue: RuntimeInput[] = [input];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const result = reduce(pinned.ir, current.state, next, this.env(now));
      if (!result.ok) throw rejection(result.rejection);
      await persistExecState(tx, this.#deps, {
        header: current.header,
        before: current.state,
        result,
        occurredAt: now,
      });
      current = { header: current.header, state: result.state };
      for (const effect of result.effects) {
        switch (effect.kind) {
          case 'REQUEST_ADVANCE':
            await this.#deps.orchestrator.requestAdvance(tx, {
              tenantId: current.header.tenantId,
              runId: current.state.run.runId,
            });
            break;
          case 'ACTIVATE_HUMAN_STEP': {
            const step = findStep(current, effect.stepId);
            if (this.#deps.human === null || step === undefined) break;
            const activation = await this.#deps.human.onStepActivated(
              tx,
              humanStepView(current, pinned, step),
            );
            queue.push({ kind: 'HUMAN_ACTIVATION', stepId: effect.stepId, result: activation });
            break;
          }
          case 'CLOSE_HUMAN_STEP': {
            const step = findStep(current, effect.stepId);
            if (this.#deps.human === null || step === undefined) break;
            await this.#deps.human.onStepClosed(tx, humanStepView(current, pinned, step), {
              reason: effect.reason,
              at: now,
            });
            break;
          }
        }
      }
    }
    return current;
  }
}
