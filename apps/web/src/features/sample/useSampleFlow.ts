import { useEffect } from 'react';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { PosQueryData } from '../../app/query/usePosQuery.js';
import { useSampleState, useSampleStore } from '../../app/sample/useSample.js';
import { useCommand } from '../../app/state/useCommand.js';
import type { CommandController } from '../../app/state/useCommand.js';
import type { UseQueryResult } from '@tanstack/react-query';

/** How often the live workspace is asked whether the sample finished loading. */
export const SAMPLE_POLL_MS = 2_000;

export type SampleFlow = {
  /** The live tenant's pointer to its sample workspace (live mode only). */
  readonly workspace: UseQueryResult<PosQueryData<'getSampleWorkspace'>>;
  readonly load: CommandController<'loadSampleWorkspace'>;
  readonly reset: CommandController<'resetSampleWorkspace'>;
  /** A load or reset was accepted and the sample workspace is not ready yet. */
  readonly loading: boolean;
  /** Switch to the sample workspace that is already loaded. */
  readonly enter: () => void;
  /** Reset needs a confirm; this opens it, and confirming it replaces the sample workspace. */
  readonly startReset: () => void;
  readonly confirmReset: () => void;
  /** A load or reset failed, or finished as FAILED. */
  readonly failed: boolean;
};

/**
 * Loads, resets and enters the sample workspace. Both commands run against the live tenant, so a
 * reset first steps back to live; the person lands in the sample once the server says it is ready.
 */
export function useSampleFlow(): SampleFlow {
  const store = useSampleStore();
  const { mode, entering: waiting } = useSampleState();
  const workspace = usePosQuery(
    'getSampleWorkspace',
    {},
    { refetchInterval: waiting ? SAMPLE_POLL_MS : false },
  );
  const ready = (result: { status: string } | undefined): void => {
    if (result?.status === 'READY') store.enter();
    else store.expect();
  };
  const load = useCommand('loadSampleWorkspace', {
    onSuccess: (ok) => {
      ready(ok?.result);
    },
  });
  const reset = useCommand('resetSampleWorkspace', {
    confirm: true,
    onSuccess: (ok) => {
      ready(ok?.result);
    },
  });

  // A load the server was still running when it answered: enter once the pointer says READY.
  const status = mode === 'live' ? workspace.data?.result.status : undefined;
  useEffect(() => {
    if (!waiting) return;
    if (status === 'READY') store.enter();
    else if (status === 'FAILED') store.cancelExpect();
  }, [waiting, status, store]);

  return {
    workspace,
    load,
    reset,
    loading: load.submitting || reset.submitting || waiting,
    enter: () => {
      store.enter();
    },
    startReset: () => {
      reset.submit({ payload: {} });
    },
    confirmReset: () => {
      // The reset acts on the live tenant: leave the sample first, so no sample request is in flight.
      store.leave();
      reset.confirm();
    },
    failed:
      load.phase === 'REJECTED' ||
      load.phase === 'OUTCOME_UNKNOWN' ||
      reset.phase === 'REJECTED' ||
      reset.phase === 'OUTCOME_UNKNOWN' ||
      status === 'FAILED',
  };
}
