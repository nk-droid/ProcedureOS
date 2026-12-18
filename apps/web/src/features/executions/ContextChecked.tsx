import type { ExecutionView } from '@procedureos/contracts';
import { FreshnessIndicator } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { isPastDecision } from './checklist.js';

/*
 * When the context behind the decision was checked. While the run still waits on its decision the
 * freshness indicator says how old the check is against its limit. Once the run has passed the
 * decision (ended, or the final decision recorded) that limit no longer applies, so only the time
 * of the check is given: "checked 41 minutes ago (limit 2 minutes)" on a finished run reads like
 * an error.
 */
export function ContextChecked({
  run,
  checkpoint,
  state,
}: {
  run: Pick<ExecutionView, 'state' | 'terminal' | 'finalDecisionAck'>;
  checkpoint: NonNullable<ExecutionView['lastCheckpoint']>;
  state: 'FRESH' | 'STALE';
}): React.JSX.Element {
  if (isPastDecision(run)) {
    return (
      <span data-testid="context-checked">
        <Msg id="pos.execution.checked.forDecision" />{' '}
        <PosTime instant={checkpoint.checkedAt} showZone />
      </span>
    );
  }
  return (
    <FreshnessIndicator
      checkedAt={checkpoint.checkedAt}
      state={state}
      {...(checkpoint.toleranceSeconds === undefined
        ? {}
        : { toleranceSeconds: checkpoint.toleranceSeconds })}
    />
  );
}
