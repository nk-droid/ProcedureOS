import { useId, useState } from 'react';
import type { EvidenceVersionView, PrefixedId } from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { PersonChip } from '../../app/ui/Person.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { CheckResults } from './CheckResults.js';
import './evidence.css';
import { SubmittedContent } from './SubmittedContent.js';

/*
 * The evidence the run has beyond its open requirements (`listEvidence`): of steps already done,
 * and earlier versions. A finished run keeps showing what its decision rested on.
 */

function Entry({ evidence }: { evidence: EvidenceVersionView }): React.JSX.Element {
  const humanize = useHumanize();
  const [open, setOpen] = useState(false);
  return (
    <li
      className="pos-card"
      data-testid="evidence-on-file"
      data-obligation={evidence.obligationKey}
    >
      <div className="pos-evidence-row">
        <div className="pos-evidence-row__title">
          <h5 className="pos-source__title">{humanize(evidence.obligationKey)}</h5>
          <p className="pos-submitted__reviewer">
            <Msg id="pos.evidence.version" values={{ version: evidence.versionNo }} />
            {evidence.submittedByAccountId === undefined ? null : (
              <PersonChip accountId={evidence.submittedByAccountId} />
            )}
            <PosTime instant={evidence.submittedAt} />
          </p>
        </div>
        <StatusBadge domain="evidenceAcceptance" value={evidence.acceptance} size="small" />
        <button
          type="button"
          className="pos-button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <Msg id={open ? 'pos.evidence.row.hide' : 'pos.evidence.row.details'} />
        </button>
      </div>
      {open ? (
        <>
          <SubmittedContent evidenceId={evidence.evidenceId} />
          <CheckResults
            checks={evidence.checks}
            method={evidence.method}
            acceptance={evidence.acceptance}
          />
        </>
      ) : null}
    </li>
  );
}

export function EvidenceOnFile({
  runId,
  shown,
}: {
  runId: PrefixedId<'run'>;
  /** Versions the open requirements above already show. */
  shown: readonly string[];
}): React.JSX.Element | null {
  const headingId = useId();
  const list = usePosQuery('listEvidence', { runId });
  const items = (list.data?.result.items ?? []).filter(
    (evidence) => evidence.recordKind !== 'WITHDRAWAL' && !shown.includes(evidence.evidenceId),
  );
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={headingId}>
      <h4 id={headingId} className="pos-section__title">
        <Msg id="pos.evidence.onFile.title" />
      </h4>
      <ul className="pos-list">
        {items.map((evidence) => (
          <Entry key={evidence.evidenceId} evidence={evidence} />
        ))}
      </ul>
    </section>
  );
}
