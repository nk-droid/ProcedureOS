import { useId } from 'react';
import type { ReactNode } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionSummary, ExecutionView } from '@procedureos/contracts';
import { useCapabilities } from '../../app/capabilities/CapabilitiesProvider.js';
import { reachesAny } from '../../app/capabilities/tenantCapabilities.js';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { Link } from '../../app/routing/Router.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { RunIssue } from '../executions/RunIssue.js';
import { TERMINAL_STATES } from '../executions/labels.js';
import { clauseLabel } from './changes.js';
import { useSopChanges } from './useSopChanges.js';
import type { SopChange } from './useSopChanges.js';
import './sources.css';

/*
 * "The SOP changed, and this run follows the older one": a run keeps the procedure version it
 * started with, so after a new import the people on it should know which clauses it does not
 * follow. Shown on a run in progress and on Overview, with the way to the comparison and, for an
 * author, to drafting the update.
 */

function Clauses({
  label,
  anchors,
}: {
  label: MessageId;
  anchors: readonly string[];
}): React.JSX.Element | null {
  if (anchors.length === 0) return null;
  return (
    <span className="pos-sopchange__clauses">
      <Msg id={label} />{' '}
      {anchors.map((anchor) => (
        <code key={anchor} className="pos-chipcode">
          {clauseLabel(anchor)}
        </code>
      ))}
    </span>
  );
}

function Details({ change }: { change: SopChange }): React.JSX.Element {
  const capabilities = useCapabilities();
  const drafts =
    capabilities.status === 'ready' &&
    reachesAny(capabilities.caps, ['procedure.create', 'procedure.author']);
  return (
    <>
      <p className="pos-sopchange__line" data-testid="sop-change-clauses">
        <Msg
          id="pos.sopChange.page"
          values={{ title: change.sourceTitle, version: change.toVersion }}
        />{' '}
        <Clauses label="pos.sopChange.added" anchors={change.added} />
        <Clauses label="pos.sopChange.changed" anchors={change.changed} />
        <Clauses label="pos.sopChange.removed" anchors={change.removed} />
      </p>
      <p className="pos-sopchange__line">
        {change.newer === undefined ? (
          <Msg id="pos.sopChange.noUpdate" />
        ) : (
          <Msg id="pos.sopChange.newer" values={{ version: change.newer }} />
        )}
      </p>
      <p className="pos-sopchange__actions">
        <Link to={buildDeepLink('sources', {})}>
          <Msg id="pos.sopChange.compare" />
        </Link>
        {drafts && change.newer === undefined ? (
          <Link to={buildDeepLink('source', { sourceId: change.sourceId })}>
            <Msg id="pos.sopChange.draft" />
          </Link>
        ) : null}
      </p>
    </>
  );
}

function Notice({
  title,
  testId,
  children,
}: {
  title: ReactNode;
  testId: string;
  children: ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  return (
    <section className="pos-sopchange" aria-labelledby={headingId} data-testid={testId}>
      <h2 id={headingId} className="pos-sopchange__title">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** On a run in progress. */
export function RunSopChange({ run }: { run: ExecutionView }): React.JSX.Element | null {
  const ended = run.terminal !== undefined || TERMINAL_STATES.includes(run.state);
  const { id: procedureId, versionId, versionLabel } = run.procedure;
  const [change] = useSopChanges(ended ? [] : [{ procedureId, versionId }]);
  if (change === undefined) return null;
  return (
    <Notice title={<Msg id="pos.sopChange.run.title" />} testId="run-sop-change">
      <p className="pos-sopchange__line">
        <Msg
          id="pos.sopChange.run.keeps"
          values={{ version: versionLabel, page: change.fromVersion }}
        />
      </p>
      <Details change={change} />
    </Notice>
  );
}

/** On Overview: the runs in progress on each version that follows an older SOP. */
export function RunsSopChange({
  runs,
}: {
  runs: readonly ExecutionSummary[];
}): React.JSX.Element | null {
  const humanize = useHumanize();
  const active = runs.filter((run) => !TERMINAL_STATES.includes(run.state));
  const changes = useSopChanges(
    active.map(({ procedure }) => ({ procedureId: procedure.id, versionId: procedure.versionId })),
  );
  return (
    <>
      {changes.map((change) => {
        const affected = active.filter((run) => run.procedure.versionId === change.versionId);
        return (
          <Notice
            key={`${change.versionId}:${change.sourceId}`}
            title={<Msg id="pos.sopChange.runs.title" values={{ count: affected.length }} />}
            testId="overview-sop-change"
          >
            <ul className="pos-sopchange__runs">
              {affected.map((run) => (
                <li key={run.runId}>
                  <Link to={buildDeepLink('execution', { runId: run.runId })}>
                    {run.linkedIssueRef === undefined ? null : (
                      <>
                        <RunIssue issueId={run.linkedIssueRef.issueId} />{' '}
                      </>
                    )}
                    {humanize(run.procedure.key)}
                  </Link>{' '}
                  <Msg id="pos.execution.version" values={{ version: change.semver }} />
                </li>
              ))}
            </ul>
            <Details change={change} />
          </Notice>
        );
      })}
    </>
  );
}
