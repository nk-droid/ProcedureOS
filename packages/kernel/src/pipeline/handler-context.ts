import type { IdGenerator, Instant, TrustedContext, Tx } from '@procedureos/contracts';
import type { FlagSnapshot } from '../flags/snapshot.js';

/**
 * What a command handler may use (S02 design §4.2). Handlers do no external I/O; time comes from
 * the single `now` of the command. The authorization decision, locked aggregates and the effect
 * collectors (`lock`, `emit`, `transition`, `schedule`, `audit`) join with stages S8–S13.
 */
export interface HandlerContext {
  readonly trusted: TrustedContext;
  readonly tx: Tx;
  readonly now: Instant;
  readonly ids: IdGenerator;
  readonly flags: FlagSnapshot;
  /** Aborted at the request deadline. */
  readonly signal: AbortSignal;
}

/** `revisions`: new revision per changed aggregate, keyed `<aggregate>:<id>`. */
export type HandlerResult<R> = {
  readonly result: R;
  readonly revisions: Readonly<Record<string, number>>;
  /** `true` answers 202 Accepted: the command started work that finishes later. */
  readonly accepted?: boolean;
};
