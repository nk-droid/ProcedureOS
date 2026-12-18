import type { BlockReason } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { BLOCK_REASON_LABELS, NEXT_ACTION_LABELS } from './labels.js';

/** Why something cannot proceed, and what would unblock it (RUN-006). Empty renders nothing. */
export function BlockReasons({
  reasons,
}: {
  reasons: readonly BlockReason[];
}): React.JSX.Element | null {
  const humanize = useHumanize();
  if (reasons.length === 0) return null;
  return (
    <ul className="pos-block-reasons">
      {reasons.map((reason) => (
        <li key={`${reason.code}:${reason.nextAction}`} data-block={reason.code}>
          <strong>
            <Msg id={BLOCK_REASON_LABELS[reason.code]} />
          </strong>{' '}
          <Msg id={NEXT_ACTION_LABELS[reason.nextAction] ?? 'pos.execution.next.unknown'} />
          {reason.responsibleRoleKey === undefined ? null : (
            <>
              {' '}
              <Msg
                id="pos.execution.block.role"
                values={{ role: humanize(reason.responsibleRoleKey) }}
              />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
