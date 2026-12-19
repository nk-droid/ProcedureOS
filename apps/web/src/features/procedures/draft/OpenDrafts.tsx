import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { PrefixedId } from '@procedureos/contracts';
import { Msg } from '../../../app/i18n/Msg.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { Link } from '../../../app/routing/Router.js';
import { Lozenge } from '../../../app/ui/Lozenge.js';
import { PersonChip } from '../../../app/ui/Person.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { ORIGIN_COPY } from './origin.js';
import '../procedures.css';

/**
 * The drafts of a procedure that can still be edited. A draft has no version until it is
 * submitted, so the versions below do not show it; without drafts there is nothing to say.
 */
export function OpenDrafts({
  procedureId,
}: {
  procedureId: PrefixedId<'prc'>;
}): React.JSX.Element | null {
  const headingId = useId();
  const drafts = usePosQuery('listProcedureDrafts', { procedureId });
  const items = drafts.data?.result.items ?? [];
  if (items.length === 0) return null;
  return (
    <section className="pos-pcard" aria-labelledby={headingId} data-testid="open-drafts">
      <div className="pos-pcard__head">
        <div>
          <h2 id={headingId} className="pos-pcard__title">
            <Msg id="pos.procedures.drafts.title" />
          </h2>
          <p className="pos-pcard__sub">
            <Msg id="pos.procedures.drafts.sub" />
          </p>
        </div>
      </div>
      <ul className="pos-drafts">
        {items.map((draft) => (
          <li key={draft.draftId} className="pos-drafts__item">
            <span className="pos-drafts__facts">
              <Lozenge tone="neutral">
                <Msg id={ORIGIN_COPY[draft.origin]} />
              </Lozenge>
              <Msg id="pos.procedures.drafts.steps" values={{ count: draft.stepCount }} />
              {draft.lastEditedBy === null ? null : (
                <PersonChip
                  accountId={draft.lastEditedBy}
                  detail={<PosTime instant={draft.updatedAt} />}
                />
              )}
            </span>
            <Link
              className="pos-button"
              to={buildDeepLink('procedureDraft', { procedureId, draftId: draft.draftId })}
            >
              <Msg id="pos.procedures.drafts.edit" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
