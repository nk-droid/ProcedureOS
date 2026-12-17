import { useId } from 'react';
import { isErrorCode } from '@procedureos/contracts';
import type { ExecutionTimelineEntry, PrefixedId } from '@procedureos/contracts';
import { CorrelationIdChip, EmptyState } from '@procedureos/ui-kit';
import { codeMessageId } from '../../app/bridge/errors.js';
import { Msg } from '../../app/i18n/Msg.js';
import { isMessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { SEP } from '../../app/ui/Sep.js';
import { useAccountName } from '../../app/ui/useAccountName.js';

/*
 * The audit timeline of a run (T17-021, S12 `getExecutionTimeline`): state changes, events and
 * the attempts the system refused, in order. A refused attempt keeps its reason and correlation
 * ID (S17-AC-018): an attempt to qualify before containment is on the record as rejected, and the
 * Jira status never counts as evidence.
 */

function reasonOf(entry: ExecutionTimelineEntry): React.JSX.Element {
  const rejected = entry.rejected;
  if (rejected === undefined) return <>{entry.eventType}</>;
  if (isMessageId(rejected.messageKey)) return <Msg id={rejected.messageKey} />;
  return isErrorCode(rejected.code) ? (
    <Msg id={codeMessageId(rejected.code)} />
  ) : (
    <>{rejected.code}</>
  );
}

/** A person by Jira display name; apps and jobs by their reference. */
function ActorName({ accountId }: { accountId: string }): React.JSX.Element {
  return <>{useAccountName(accountId)}</>;
}

function Entry({ entry }: { entry: ExecutionTimelineEntry }): React.JSX.Element {
  const rejected = entry.rejected;
  return (
    <li
      className="pos-card"
      data-kind={entry.kind}
      {...(rejected === undefined ? {} : { 'data-rejected-code': rejected.code })}
    >
      <p className="pos-source__meta">
        <PosTime instant={entry.at} showZone />
        {SEP}
        <Msg
          id={
            entry.kind === 'REJECTED_ATTEMPT'
              ? 'pos.execution.timeline.rejected'
              : entry.kind === 'STATE_CHANGE'
                ? 'pos.execution.timeline.stateChange'
                : 'pos.execution.timeline.event'
          }
        />
        {entry.actor === undefined ? null : (
          <>
            {SEP}
            {entry.actor.type === 'USER' ? (
              <ActorName accountId={entry.actor.ref} />
            ) : (
              entry.actor.ref
            )}
          </>
        )}
      </p>
      {rejected === undefined ? (
        <p>
          <code className="pos-code">{entry.eventType}</code>
          {Object.entries(entry.summary).map(([key, value]) => {
            const text = `${key}: ${String(value)}`;
            return (
              <span key={key}>
                {SEP}
                {text}
              </span>
            );
          })}
        </p>
      ) : (
        <>
          <p>
            <Msg
              id="pos.execution.timeline.rejectedCommand"
              values={{ command: rejected.command, code: rejected.code }}
            />
          </p>
          <p data-testid="rejected-reason">{reasonOf(entry)}</p>
        </>
      )}
      <CorrelationIdChip correlationId={entry.correlationId} />
    </li>
  );
}

export function TimelinePanel({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const headingId = useId();
  const timeline = usePosQuery('getExecutionTimeline', { runId, includeRejected: true });
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="timeline">
      <h3 id={headingId} className="pos-section__title">
        <Msg id="pos.execution.timeline.title" />
      </h3>
      <DataBoundary
        query={timeline}
        target="resource"
        isEmpty={(ok) => ok.result.entries.length === 0}
        headingLevel={4}
        empty={
          <EmptyState
            headingLevel={4}
            title={<Msg id="pos.execution.timeline.empty.title" />}
            description={<Msg id="pos.execution.timeline.empty" />}
          />
        }
      >
        {(ok) => (
          <ol className="pos-list">
            {ok.result.entries.map((entry, index) => (
              <Entry key={`${entry.at}:${entry.correlationId}:${String(index)}`} entry={entry} />
            ))}
          </ol>
        )}
      </DataBoundary>
    </section>
  );
}
