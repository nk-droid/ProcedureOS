import { useQueries } from '@tanstack/react-query';
import type { ExecutionView } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { posKeys } from '../../app/query/keys.js';
import { isViewersTurn } from './checklist.js';
import type { StepTurns } from './checklist.js';

/**
 * Whose turn the open participant steps are. `nextActions` says which steps accept a command and
 * that the viewer's role may send it; only the step itself knows who it is assigned to, so each
 * one is asked (the task card reads the same cached answer). A step whose answer fails to load is
 * left out: its card then shows why.
 */
export function useStepTurns(run: ExecutionView | undefined): StepTurns {
  const client = usePosClient();
  const steps = run === undefined ? [] : run.activeSteps.filter((step) => isViewersTurn(run, step));
  const answers = useQueries({
    queries: steps.map(({ stepId }) => ({
      queryKey: posKeys.query('getTaskDetail', { stepId }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.query('getTaskDetail', { stepId }, undefined, { signal }),
    })),
  });
  const turns = new Map<string, 'checking' | 'other'>();
  steps.forEach(({ stepId }, index) => {
    const answer = answers[index];
    if (answer === undefined || answer.isPending) turns.set(stepId, 'checking');
    else if (answer.data?.result.actions.complete.reasonCode === 'NOT_ASSIGNEE')
      turns.set(stepId, 'other');
  });
  return turns;
}
