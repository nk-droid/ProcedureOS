import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionSummary } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { Link } from '../../app/routing/Router.js';
import { useSampleState } from '../../app/sample/useSample.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { SEP } from '../../app/ui/Sep.js';
import { RunIssue } from '../executions/RunIssue.js';
import { WORK_TABS } from '../executions/openWork.js';
import type { OpenWork, OpenWorkKind } from '../executions/openWork.js';
import { useOpenWork } from '../executions/useOpenWork.js';

/*
 * "Waiting for you" on Overview: the open steps of the runs in progress that the viewer can do
 * now, each with the way to it, then what the other runs wait for and which role does it. It is
 * the server's answer about each step, so a person is never sent to a step that would refuse them.
 */

const ACTIONS: Readonly<Record<OpenWorkKind, MessageId>> = {
  submit: 'pos.overview.work.submit',
  resubmit: 'pos.overview.work.resubmit',
  check: 'pos.overview.work.check',
  complete: 'pos.overview.work.complete',
  task: 'pos.overview.work.task',
  approve: 'pos.overview.work.approve',
  decide: 'pos.overview.work.decide',
};

const WAITS: Readonly<Record<OpenWorkKind, MessageId>> = {
  submit: 'pos.overview.work.waits.submit',
  resubmit: 'pos.overview.work.waits.submit',
  check: 'pos.overview.work.waits.check',
  complete: 'pos.overview.work.waits.complete',
  task: 'pos.overview.work.waits.task',
  approve: 'pos.overview.work.waits.approve',
  decide: 'pos.overview.work.waits.decide',
};

type Entry = { readonly run: ExecutionSummary; readonly work: OpenWork };

function RunName({ run }: { run: ExecutionSummary }): React.JSX.Element {
  const humanize = useHumanize();
  return (
    <>
      {run.linkedIssueRef === undefined ? null : (
        <>
          <RunIssue issueId={run.linkedIssueRef.issueId} />{' '}
        </>
      )}
      {humanize(run.procedure.key)}
    </>
  );
}

function Mine({ run, work }: Entry): React.JSX.Element {
  const humanize = useHumanize();
  return (
    <li className="pos-home__work" data-testid="work-mine" data-kind={work.kind}>
      <span className="pos-home__run-name">
        <strong>{humanize(work.nodeId)}</strong>
        <span className="pos-home__work-run">
          <RunName run={run} />
          {work.dueAt === undefined ? null : (
            <>
              {SEP}
              <Msg id="pos.task.due" /> <PosTime instant={work.dueAt} variant="relative" />
            </>
          )}
        </span>
      </span>
      <Link
        to={buildDeepLink('execution', { runId: run.runId }, { tab: WORK_TABS[work.kind] })}
        className="pos-button pos-button--primary"
      >
        <Msg id={ACTIONS[work.kind]} />
        <span className="pos-visually-hidden">
          {SEP}
          {humanize(work.nodeId)}
        </span>
      </Link>
    </li>
  );
}

function Theirs({ run, work }: Entry): React.JSX.Element {
  const humanize = useHumanize();
  const t = useT();
  return (
    <li className="pos-home__other" data-testid="work-theirs" data-kind={work.kind}>
      <Link to={buildDeepLink('execution', { runId: run.runId })}>
        <RunName run={run} />
      </Link>
      <span className="pos-home__run-meta">
        <Msg
          id={WAITS[work.kind]}
          values={{
            step: humanize(work.nodeId),
            role:
              work.roleKey === undefined ? t('pos.overview.work.anyone') : humanize(work.roleKey),
          }}
        />
      </span>
    </li>
  );
}

export function WaitingForYou({
  runs,
}: {
  runs: readonly ExecutionSummary[];
}): React.JSX.Element | null {
  const headingId = useId();
  const state = useOpenWork(runs);
  const sample = useSampleState().mode === 'sample';
  const entries = state.runs.flatMap(({ run, work }) => work.map((item) => ({ run, work: item })));
  const mine = entries.filter(({ work }) => work.mine);
  const theirs = entries.filter(({ work }) => !work.mine);
  // Nothing is in progress, so nothing can wait.
  if (!state.loading && !state.incomplete && entries.length === 0) return null;
  return (
    <section className="pos-home__card" aria-labelledby={headingId} data-testid="waiting-for-you">
      <div className="pos-home__card-head">
        <h2 id={headingId} className="pos-home__card-title">
          <Msg id="pos.overview.work.title" />
        </h2>
      </div>
      {state.loading ? (
        <p role="status" className="pos-home__empty">
          <Msg id="pos.overview.work.loading" />
        </p>
      ) : (
        <>
          {mine.length === 0 ? (
            <p className="pos-home__empty" data-testid="work-none">
              <Msg
                id={
                  sample && theirs.length > 0
                    ? 'pos.overview.work.none.sample'
                    : 'pos.overview.work.none'
                }
              />
            </p>
          ) : (
            <ul className="pos-home__list">
              {mine.map((entry) => (
                <Mine key={entry.work.stepId} {...entry} />
              ))}
            </ul>
          )}
          {theirs.length === 0 ? null : (
            <>
              <h3 className="pos-home__work-title">
                <Msg id="pos.overview.work.others" />
              </h3>
              <ul className="pos-home__list">
                {theirs.map((entry) => (
                  <Theirs key={entry.work.stepId} {...entry} />
                ))}
              </ul>
            </>
          )}
          {state.incomplete ? (
            <p className="pos-home__step-hint">
              <Msg id="pos.overview.work.incomplete" />
            </p>
          ) : null}
          {state.unchecked > 0 ? (
            <p className="pos-home__step-hint">
              <Msg id="pos.overview.work.unchecked" values={{ count: state.unchecked }} />{' '}
              <Link to={buildDeepLink('executions', {})}>
                <Msg id="pos.overview.recent.all" />
              </Link>
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
