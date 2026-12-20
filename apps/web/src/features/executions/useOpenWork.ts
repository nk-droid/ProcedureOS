import { useQueries } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ExecutionSummary, ExecutionView } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import type { QueryName, QueryParams } from '../../app/bridge/operations.js';
import type { TaskDetailView } from '../../app/bridge/proposedQueries.js';
import { posKeys } from '../../app/query/keys.js';
import type { PosQueryData } from '../../app/query/usePosQuery.js';
import { TERMINAL_STATES } from './labels.js';
import { askable, openWork } from './openWork.js';
import type { OpenWork } from './openWork.js';

/** Each run takes a few reads, so only the most recently changed runs are asked about. */
export const MAX_RUNS = 8;

export type RunWork = {
  readonly run: ExecutionSummary;
  readonly work: readonly OpenWork[];
};

export type OpenWorkState = {
  readonly loading: boolean;
  /** Some answers did not load, so something may be missing. */
  readonly incomplete: boolean;
  /** Runs in progress that were not asked about. */
  readonly unchecked: number;
  readonly runs: readonly RunWork[];
};

/**
 * What the runs in progress wait for, and which of it is the viewer's. It asks the same queries
 * the run page asks, so opening a run from here shows the same answer from the cache.
 */
export function useOpenWork(all: readonly ExecutionSummary[]): OpenWorkState {
  const client = usePosClient();
  const inProgress = all.filter((run) => !TERMINAL_STATES.includes(run.state));
  const runs = inProgress.slice(0, MAX_RUNS);
  const query = <Q extends QueryName>(name: Q, params: QueryParams<Q>) => ({
    queryKey: posKeys.query(name, params),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<PosQueryData<Q>> =>
      client.query(name, params, undefined, { signal }),
  });
  const views = useQueries({
    queries: runs.map(({ runId }) => query('getExecution', { runId })),
  });
  const loaded = views.flatMap((view): ExecutionView[] =>
    view.data === undefined ? [] : [view.data.result],
  );
  const steps = loaded.flatMap((view) => askable(view));
  const collecting = loaded.filter((view) =>
    askable(view).some((step) => step.nodeType === 'evidence_collection'),
  );
  const tasks = useQueries({
    queries: steps.map(({ stepId }) => query('getTaskDetail', { stepId })),
  });
  const evidence = useQueries({
    queries: collecting.map(({ runId }) => query('getRequiredEvidence', { runId })),
  });

  const answers: readonly UseQueryResult[] = [...views, ...tasks, ...evidence];
  const taskOf = new Map<string, TaskDetailView>(
    steps.flatMap(({ stepId }, index) => {
      const data = tasks[index]?.data;
      return data === undefined ? [] : [[stepId, data.result] as const];
    }),
  );
  const evidenceOfRun = new Map(
    collecting.map(({ runId }, index) => [runId, evidence[index]?.data?.result.required] as const),
  );
  return {
    loading: answers.some((answer) => answer.isPending),
    incomplete: answers.some((answer) => answer.isError),
    unchecked: inProgress.length - runs.length,
    runs: runs.flatMap((run) => {
      const view = loaded.find((candidate) => candidate.runId === run.runId);
      if (view === undefined) return [];
      const required = evidenceOfRun.get(view.runId);
      // Without its evidence an evidence step cannot be described, so its steps are left out.
      const known = new Map(
        [...taskOf].filter(([stepId]) => {
          const step = view.activeSteps.find((candidate) => candidate.stepId === stepId);
          return step?.nodeType !== 'evidence_collection' || required !== undefined;
        }),
      );
      return [{ run, work: openWork(view, { tasks: known, evidence: required }) }];
    }),
  };
}
