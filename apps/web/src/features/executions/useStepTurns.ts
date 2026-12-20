import { useQueries } from '@tanstack/react-query';
import type { ExecutionView, PrefixedId } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { approvalTurn, evidenceOf, isOpenApproval, isViewersTurn, stepTurn } from './checklist.js';
import type { StepTurn, StepTurns } from './checklist.js';

/**
 * Whose turn the open participant steps and approvals are, and what for. `nextActions` says which steps accept
 * a command and that the viewer's role may send it; only the step itself knows who it is assigned
 * to, and only its evidence says whether a reviewer is next, so both are asked (the task card and
 * the Evidence tab read the same cached answers). A step whose answer fails to load is left out:
 * its card then shows why.
 */
export function useStepTurns(run: ExecutionView | undefined): StepTurns {
  const client = usePosClient();
  const steps =
    run === undefined
      ? []
      : run.activeSteps.filter((step) => isViewersTurn(run, step) || isOpenApproval(step));
  const collects = steps.some((step) => step.nodeType === 'evidence_collection');
  const evidence = usePosQuery(
    'getRequiredEvidence',
    { runId: (run?.runId ?? '') as PrefixedId<'run'> },
    { enabled: collects },
  );
  const answers = useQueries({
    queries: steps.map(({ stepId }) => ({
      queryKey: posKeys.query('getTaskDetail', { stepId }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        client.query('getTaskDetail', { stepId }, undefined, { signal }),
    })),
  });
  const turns = new Map<string, StepTurn>();
  steps.forEach(({ stepId, nodeType }, index) => {
    const answer = answers[index];
    const asking = nodeType === 'evidence_collection' && evidence.isPending;
    const turn =
      answer === undefined || answer.isPending || asking
        ? ({ kind: 'checking' } as const)
        : nodeType === 'approval'
          ? approvalTurn(answer.data?.result)
          : stepTurn(answer.data?.result, evidenceOf(evidence.data?.result.required, stepId));
    if (turn !== undefined) turns.set(stepId, turn);
  });
  return turns;
}
