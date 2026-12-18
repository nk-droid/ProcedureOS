import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ExpectedRevision, Ok } from '@procedureos/contracts';
import { newIntentKey } from '../bridge/correlation.js';
import { mapErrorToUiState } from '../bridge/errors.js';
import type { PosError, UiErrorView } from '../bridge/errors.js';
import type { CommandName, CommandPayload, CommandResult } from '../bridge/operations.js';
import type { ForbiddenPayloadField } from '../bridge/payloadGuard.js';
import { usePosClient } from '../bridge/PosClientProvider.js';
import { invalidateAfterCommand } from '../query/invalidation.js';
import { toPosError } from '../ui/ErrorState.js';

/**
 * The command submission machine (design §5.1.2). One intent key per user intent (S17-DR-004):
 * kept while the outcome is unknown, replaced when the user starts a new intent after a definite
 * result. The hook never sends on its own: every send follows a user action (S17-AC-006). The
 * caller owns the form state, so a rejection or a stale revision leaves the user's input intact.
 */

/** Wait before re-reading the aggregate after an unknown outcome (§5.1.2). */
export const RECONCILE_DELAY_MS = 3_000;

export type CommandPhase =
  | 'IDLE'
  | 'CONFIRMING'
  | 'SUBMITTING'
  | 'SUCCEEDED'
  | 'REJECTED'
  | 'OUTCOME_UNKNOWN'
  | 'ACCEPTED_PENDING';

export type CommandRequest<C extends CommandName> = {
  readonly payload: CommandPayload<C>;
  /** Revisions of the read model the user acted on (S17-DR-005). */
  readonly expected?: readonly ExpectedRevision[];
  readonly allowFields?: readonly ForbiddenPayloadField[];
};

export type UseCommandOptions<C extends CommandName> = {
  /** Controlled commands pass through a confirm step before they are sent. */
  readonly confirm?: boolean;
  /**
   * Re-reads the aggregate after an unknown outcome: `true` when the command took effect (for
   * example its revision advanced), `false` when it did not. Without it the user finds out by
   * sending again with the same intent key.
   */
  readonly reconcile?: () => Promise<boolean>;
  readonly reconcileDelayMs?: number;
  /** After a confirmed success; `ok` is absent when the success was found by reconciliation. */
  readonly onSuccess?: (ok: Ok<CommandResult<C>> | undefined) => void;
  /** After a send failed: rejected, outcome unknown or accepted-pending. */
  readonly onFailure?: (error: PosError, phase: CommandPhase) => void;
};

type Machine<C extends CommandName> = {
  readonly phase: CommandPhase;
  /** The request of the current intent: kept to confirm it or to send it again with its key. */
  readonly request?: CommandRequest<C>;
  readonly ok?: Ok<CommandResult<C>>;
  readonly error?: PosError;
  readonly view?: UiErrorView;
  /** Success found by re-reading the aggregate after an unknown outcome. */
  readonly reconciled: boolean;
  /** The aggregate is being re-read. */
  readonly checking: boolean;
  /** The key of the current intent; absent before the first send of a new intent. */
  readonly intentKey?: string | undefined;
};

export type CommandController<C extends CommandName> = Omit<Machine<C>, 'request'> & {
  /** The command this controller sends, so feedback can word its refusals. */
  readonly name: C;
  /** A send is in flight: further submits are ignored. */
  readonly submitting: boolean;
  /** The confirm step is open. */
  readonly confirming: boolean;
  /** A user intent: opens the confirm step for controlled commands, otherwise sends. */
  submit(request: CommandRequest<C>): void;
  /** Sends the request waiting in the confirm step. */
  confirm(): void;
  /** Closes the confirm step without sending. */
  cancel(): void;
  /** Re-reads the aggregate now (outcome unknown). */
  check(): void;
  /** Sends the unknown-outcome request again with the same intent key. */
  retry(): void;
  /** Back to idle; the next intent gets a new key. */
  reset(): void;
};

const IDLE = { phase: 'IDLE', reconciled: false, checking: false } as const;

/** The phase a failed send ends in: unknown, accepted-pending, or a definite rejection. */
export function phaseAfterFailure(view: UiErrorView): CommandPhase {
  switch (view.state) {
    case 'OUTCOME_UNKNOWN':
      return 'OUTCOME_UNKNOWN';
    case 'ACCEPTED_PENDING':
      return 'ACCEPTED_PENDING';
    case 'FIELD_ERRORS':
    case 'SESSION_EXPIRED':
    case 'PERMISSION_DENIED':
    case 'NOT_AVAILABLE':
    case 'STALE':
    case 'INTENT_CONFLICT':
    case 'BLOCKED':
    case 'EXPLANATION':
    case 'WAITING':
    case 'PARTIAL':
    case 'MANUAL_PATH':
    case 'ERROR':
      return 'REJECTED';
  }
}

/** A new intent after a definite result gets a new key; an unknown outcome keeps its key. */
function keepsIntentKey(phase: CommandPhase): boolean {
  switch (phase) {
    case 'OUTCOME_UNKNOWN':
    case 'CONFIRMING':
    case 'SUBMITTING':
      return true;
    case 'IDLE':
    case 'SUCCEEDED':
    case 'REJECTED':
    case 'ACCEPTED_PENDING':
      return false;
  }
}

export function useCommand<C extends CommandName>(
  name: C,
  options: UseCommandOptions<C> = {},
): CommandController<C> {
  const client = usePosClient();
  const queryClient = useQueryClient();
  const [machine, setMachine] = useState<Machine<C>>(IDLE);
  // Refs make the guards synchronous: a second click in the same tick already sees SUBMITTING.
  const current = useRef<Machine<C>>(IDLE);
  const intentKey = useRef<string | undefined>(undefined);
  // The state a cancelled confirm step returns to: an unknown outcome keeps its key and request.
  const beforeConfirm = useRef<Machine<C>>(IDLE);
  // Bumped on every send, reset and unmount; a late answer from an older run is dropped.
  const generation = useRef(0);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const update = useCallback((next: Machine<C>): void => {
    const stamped = { ...next, intentKey: intentKey.current };
    current.current = stamped;
    setMachine(stamped);
  }, []);

  const send = useCallback(
    (request: CommandRequest<C>): void => {
      const key = intentKey.current ?? newIntentKey();
      intentKey.current = key;
      generation.current += 1;
      const run = generation.current;
      update({ phase: 'SUBMITTING', request, reconciled: false, checking: false });
      client
        .command(name, request.payload, {
          intentKey: key,
          ...(request.expected === undefined ? {} : { expected: request.expected }),
          ...(request.allowFields === undefined ? {} : { allowFields: request.allowFields }),
        })
        .then(
          (ok) => {
            if (run !== generation.current) return;
            update({ phase: 'SUCCEEDED', ok, reconciled: false, checking: false });
            optionsRef.current.onSuccess?.(ok);
          },
          (thrown: unknown) => {
            if (run !== generation.current) return;
            const error = toPosError(thrown);
            const view = mapErrorToUiState(error, { operation: 'command' });
            const phase = phaseAfterFailure(view);
            // Accepted, outcome not yet known: the owner views it changes refetch to show it.
            if (phase === 'ACCEPTED_PENDING') void invalidateAfterCommand(queryClient, name);
            update({ phase, request, error, view, reconciled: false, checking: false });
            optionsRef.current.onFailure?.(error, phase);
          },
        );
    },
    [client, name, queryClient, update],
  );

  const submit = useCallback(
    (request: CommandRequest<C>): void => {
      const previous = current.current;
      if (previous.phase === 'SUBMITTING' || previous.phase === 'CONFIRMING') return;
      if (!keepsIntentKey(previous.phase)) intentKey.current = undefined;
      if (optionsRef.current.confirm === true) {
        beforeConfirm.current = previous.phase === 'OUTCOME_UNKNOWN' ? previous : IDLE;
        update({ phase: 'CONFIRMING', request, reconciled: false, checking: false });
        return;
      }
      send(request);
    },
    [send, update],
  );

  const confirm = useCallback((): void => {
    const { phase, request } = current.current;
    if (phase !== 'CONFIRMING' || request === undefined) return;
    send(request);
  }, [send]);

  const cancel = useCallback((): void => {
    if (current.current.phase !== 'CONFIRMING') return;
    const previous = beforeConfirm.current;
    if (previous.phase === 'IDLE') intentKey.current = undefined;
    update(previous);
  }, [update]);

  const retry = useCallback((): void => {
    const { phase, request } = current.current;
    if (phase !== 'OUTCOME_UNKNOWN' || request === undefined) return;
    send(request);
  }, [send]);

  const check = useCallback((): void => {
    const reconcile = optionsRef.current.reconcile;
    const unknown = current.current;
    if (unknown.phase !== 'OUTCOME_UNKNOWN' || unknown.checking || reconcile === undefined) return;
    const run = generation.current;
    update({ ...unknown, checking: true });
    const settle = (applied: boolean): void => {
      if (run !== generation.current || current.current.phase !== 'OUTCOME_UNKNOWN') return;
      if (!applied) {
        update({ ...current.current, checking: false });
        return;
      }
      generation.current += 1;
      intentKey.current = undefined;
      update({ phase: 'SUCCEEDED', reconciled: true, checking: false });
      void invalidateAfterCommand(queryClient, name);
      optionsRef.current.onSuccess?.(undefined);
    };
    reconcile().then(settle, () => {
      settle(false);
    });
  }, [name, queryClient, update]);

  const reset = useCallback((): void => {
    if (current.current.phase === 'SUBMITTING') return;
    generation.current += 1;
    intentKey.current = undefined;
    update(IDLE);
  }, [update]);

  // §5.1.2: re-read the aggregate once, a few seconds after the outcome became unknown.
  const delay = options.reconcileDelayMs ?? RECONCILE_DELAY_MS;
  const unknownError = machine.phase === 'OUTCOME_UNKNOWN' ? machine.error : undefined;
  useEffect(() => {
    if (unknownError === undefined) return undefined;
    const timer = setTimeout(check, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [unknownError, check, delay]);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  return {
    name,
    phase: machine.phase,
    reconciled: machine.reconciled,
    checking: machine.checking,
    ...(machine.ok === undefined ? {} : { ok: machine.ok }),
    ...(machine.error === undefined ? {} : { error: machine.error }),
    ...(machine.view === undefined ? {} : { view: machine.view }),
    intentKey: machine.intentKey,
    submitting: machine.phase === 'SUBMITTING',
    confirming: machine.phase === 'CONFIRMING',
    submit,
    confirm,
    cancel,
    check,
    retry,
    reset,
  };
}
