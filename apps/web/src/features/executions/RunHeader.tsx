import { useQuery } from '@tanstack/react-query';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionView, PermissionFilteredExplanation } from '@procedureos/contracts';
import { DataOriginLabel, formatStatusLabel } from '@procedureos/ui-kit';
import { useIntl } from 'react-intl';
import { getJiraIssueKey, openJiraIssue } from '../../app/bridge/forge.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { Link } from '../../app/routing/Router.js';
import type { PageTitle } from '../../app/routing/routes.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import type { StateTone } from '../../app/ui/Lozenge.js';
import { ProgressRing } from '../../app/ui/Progress.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { SEP } from '../../app/ui/Sep.js';
import { useAccountName } from '../../app/ui/useAccountName.js';
import { ScopeChip } from '../issue-panel/ScopeChip.js';
import { scopeValues } from '../issue-panel/scope.js';
import { progressNote } from './checklist.js';
import type { Checklist } from './checklist.js';
import { contextLabelId } from './contextLabel.js';

/*
 * The run's page header (Run workspace): where it sits, the procedure in people's words with the
 * run's state, then the Jira issue, version, who started it and when, and the scope; on the right
 * the progress card, "N of M done" and who is next. The `<h1>` keeps its place while the run
 * loads, so focus moved to it after navigation stays there.
 */

const STATE_TONES: Readonly<Record<ExecutionView['state'], StateTone>> = {
  DRAFT: 'neutral',
  READY: 'waiting',
  RUNNING: 'waiting',
  WAITING: 'waiting',
  BLOCKED: 'turn',
  PAUSED: 'neutral',
  COMPLETED: 'done',
  COMPLETED_WITH_EXCEPTION: 'restricted',
  FAILED: 'refused',
  CANCELLED: 'neutral',
  TERMINATED: 'refused',
};

function IssueChip({ issueId }: { issueId: string }): React.JSX.Element {
  const key = useQuery({
    queryKey: ['jira-issue-key', issueId] as const,
    queryFn: async () => (await getJiraIssueKey(issueId)) ?? null,
    staleTime: Infinity,
    retry: false,
  });
  const issueKey = key.data ?? undefined;
  if (issueKey === undefined) {
    return (
      <span className="pos-chip" data-testid="run-issue">
        <Msg id="pos.execution.header.issue" />
      </span>
    );
  }
  return (
    <a
      className="pos-chip"
      href={`/browse/${issueKey}`}
      data-testid="run-issue"
      onClick={(event) => {
        event.preventDefault();
        void openJiraIssue(issueKey).catch(() => undefined);
      }}
    >
      <span className="pos-code">{issueKey}</span>
    </a>
  );
}

function StartedBy({ accountId }: { accountId: string }): React.JSX.Element {
  return <Msg id="pos.execution.header.startedBy" values={{ name: useAccountName(accountId) }} />;
}

function NextUp({ checklist }: { checklist: Checklist }): React.JSX.Element | null {
  const humanize = useHumanize();
  const { next, then } = checklist;
  if (next === undefined) return null;
  const mine = next.status === 'turn' || next.status === 'review';
  return (
    <span className="pos-progress__next" data-testid="run-next">
      <Msg id="pos.execution.progress.next" />{' '}
      {mine ? (
        <strong>
          <Msg id="pos.execution.progress.you" />
        </strong>
      ) : null}
      {mine ? (
        <Msg id="pos.execution.progress.yourStep" values={{ step: humanize(next.key) }} />
      ) : (
        humanize(next.key)
      )}
      {then === undefined ? null : (
        <Msg id="pos.execution.progress.then" values={{ step: humanize(then.key) }} />
      )}
    </span>
  );
}

export function RunHeader({
  title,
  run,
  explanation,
  checklist,
  starter,
}: {
  title: PageTitle;
  run: ExecutionView | undefined;
  explanation: PermissionFilteredExplanation | undefined;
  checklist: Checklist | undefined;
  starter: string | undefined;
}): React.JSX.Element {
  const intl = useIntl();
  const t = useT();
  const humanize = useHumanize();
  const label = run === undefined ? null : contextLabelId(run, explanation);
  const note =
    run === undefined || checklist === undefined
      ? ({ kind: 'steps' } as const)
      : progressNote(run, checklist);
  return (
    <header className="pos-pagehead" data-testid="run-header">
      <div className="pos-pagehead__main">
        <nav className="pos-crumbs" aria-label={t('pos.execution.crumbs')}>
          <Link to={buildDeepLink('executions', {})}>
            <Msg id="pos.route.executions.title" />
          </Link>
        </nav>
        <div className="pos-pagehead__title">
          <h1 className="pos-page-title" tabIndex={-1}>
            {run === undefined ? (
              <Msg
                id={title.id}
                {...(title.values === undefined ? {} : { values: title.values })}
              />
            ) : (
              humanize(run.procedure.key)
            )}
          </h1>
          {run === undefined ? null : (
            <Lozenge tone={STATE_TONES[run.state]}>
              {formatStatusLabel(intl, 'execution', run.state)}
            </Lozenge>
          )}
        </div>
        {run === undefined ? null : (
          <>
            <div className="pos-pagehead__meta">
              {run.linkedIssueRef === undefined ? null : (
                <IssueChip issueId={run.linkedIssueRef.issueId} />
              )}
              <span>
                <Msg id="pos.execution.version" values={{ version: run.procedure.versionLabel }} />
              </span>
              {run.startedAt === undefined ? null : (
                <span>
                  {starter === undefined ? (
                    <Msg id="pos.execution.header.started" />
                  ) : (
                    <StartedBy accountId={starter} />
                  )}
                  {SEP}
                  <PosTime instant={run.startedAt} />
                </span>
              )}
              <DataOriginLabel
                origin={run.dataOrigin}
                {...(run.namespace === undefined ? {} : { namespace: run.namespace })}
              />
              {label === null ? null : (
                <span className="pos-chip" data-testid="context-label">
                  <Msg id={label} />
                </span>
              )}
            </div>
            <ScopeChip values={scopeValues(run.scopeDimensions)} />
          </>
        )}
      </div>
      {checklist === undefined || checklist.total === 0 ? null : (
        <div className="pos-pagehead__aside pos-progress" data-testid="run-progress">
          <ProgressRing done={checklist.done} total={checklist.total} size={44} hideValue />
          <span className="pos-progress__text">
            <span className="pos-progress__count">
              {note.kind === 'followUps' ? (
                <Msg id="pos.execution.progress.decisionRecorded" values={{ count: note.count }} />
              ) : (
                <Msg
                  id="pos.execution.progress.stepsDone"
                  values={{ done: checklist.done, total: checklist.total }}
                />
              )}
            </span>
            <NextUp checklist={checklist} />
          </span>
        </div>
      )}
    </header>
  );
}
