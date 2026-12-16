import { useState } from 'react';
import type { CompleteStepResult, PrefixedId } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { TaskCard } from './TaskCard.js';

/*
 * The execution workspace's participant task slot (T17-022): a task card for every active human
 * step of the run. A step this session completed stays on screen as closed, with the run state the
 * server answered, after it leaves the run's active steps.
 */
export function ParticipantTasks({
  runId,
}: {
  runId: PrefixedId<'run'>;
}): React.JSX.Element | null {
  const run = usePosQuery('getExecution', { runId });
  const [closed, setClosed] = useState<Readonly<Record<string, CompleteStepResult>>>({});
  const view = run.data?.result;
  if (view === undefined) return null;
  const human = view.activeSteps.filter((step) => step.nodeType === 'human_task');
  const activeIds = new Set(human.map((step) => step.stepId));
  const leftIds = Object.keys(closed).filter((id) => !activeIds.has(id as PrefixedId<'stp'>));
  if (human.length === 0 && leftIds.length === 0) return null;
  return (
    <section className="pos-section" data-testid="participant-tasks">
      <h3 className="pos-section__title">
        <Msg id="pos.task.title" />
      </h3>
      {[...human.map((step) => step.stepId), ...(leftIds as PrefixedId<'stp'>[])].map((stepId) => (
        <TaskCard
          key={stepId}
          stepId={stepId}
          revisions={view.revisions}
          {...(closed[stepId] === undefined ? {} : { closedResult: closed[stepId] })}
          onCompleted={(result) => {
            setClosed((previous) => ({ ...previous, [stepId]: result }));
          }}
        />
      ))}
    </section>
  );
}
