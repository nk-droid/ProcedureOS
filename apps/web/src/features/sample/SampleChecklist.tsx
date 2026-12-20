import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { SampleTourStep } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import {
  SAMPLE_EARLY_DECISION_ISSUE,
  SAMPLE_RESTRICTED_DECISION_ISSUE,
} from '../../app/sample/sampleExamples.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { useCommand } from '../../app/state/useCommand.js';
import { StepRow } from '../../app/ui/StepRow.js';
import type { StepRowProps } from '../../app/ui/StepRow.js';
import type { SampleFlow } from './useSampleFlow.js';
import { useAiDraftAvailable } from './aiDraft.js';
import './sample.css';

/*
 * The guided checklist (judge path A3). Progress is read from the server (`getSampleTourProgress`),
 * never from clicks, and refreshes after every command acted in the sample workspace.
 */

type StepText = {
  readonly route: string;
  readonly title: MessageId;
  readonly body: MessageId;
  readonly link: MessageId;
};

const STEPS: Readonly<Record<SampleTourStep, StepText>> = {
  SEE_SOP_CLAUSES: {
    route: buildDeepLink('sources', {}),
    title: 'pos.sample.step.seeSopClauses.title',
    body: 'pos.sample.step.seeSopClauses.body',
    link: 'pos.sample.step.seeSopClauses.link',
  },
  WATCH_COMPILER_REFUSE: {
    route: buildDeepLink('procedures', {}),
    title: 'pos.sample.step.watchCompilerRefuse.title',
    body: 'pos.sample.step.watchCompilerRefuse.body',
    link: 'pos.sample.step.watchCompilerRefuse.link',
  },
  TRY_EARLY_DECISION: {
    route: buildDeepLink('executions', {}),
    title: 'pos.sample.step.tryEarlyDecision.title',
    body: 'pos.sample.step.tryEarlyDecision.body',
    link: 'pos.sample.step.tryEarlyDecision.link',
  },
  RECORD_RESTRICTED_DECISION: {
    route: buildDeepLink('executions', {}),
    title: 'pos.sample.step.recordRestrictedDecision.title',
    body: 'pos.sample.step.recordRestrictedDecision.body',
    link: 'pos.sample.step.recordRestrictedDecision.link',
  },
  IMPORT_SOP_REVISION: {
    route: buildDeepLink('sources', {}),
    title: 'pos.sample.step.importSopRevision.title',
    body: 'pos.sample.step.importSopRevision.body',
    link: 'pos.sample.step.importSopRevision.link',
  },
  DRAFT_WITH_AI: {
    route: buildDeepLink('procedures', {}),
    title: 'pos.sample.step.draftWithAi.title',
    body: 'pos.sample.step.draftWithAi.body',
    link: 'pos.sample.step.draftWithAi.link',
  },
};

export function SampleChecklist({ flow }: { flow: SampleFlow }): React.JSX.Element {
  const headingId = useId();
  const progress = usePosQuery('getSampleTourProgress', {});
  const workspace = usePosQuery('getSampleWorkspace', {});
  const aiDraftAvailable = useAiDraftAvailable();
  const sources = usePosQuery('listSources', {}, { page: { limit: 5 } });
  const firstSource = sources.data?.result.items[0]?.sourceId;
  const runs = usePosQuery('listExecutions', {}, { page: { limit: 50 } });
  const runFor = (issueId: string, tab: 'steps' | 'approvals'): string | undefined => {
    const run = runs.data?.result.items.find((item) => item.linkedIssueRef?.issueId === issueId);
    return run === undefined
      ? undefined
      : buildDeepLink('execution', { runId: run.runId }, { tab });
  };
  // Where a step starts, when the workspace says; otherwise the step's list screen.
  const routes: Readonly<Partial<Record<SampleTourStep, string | undefined>>> = {
    TRY_EARLY_DECISION: runFor(SAMPLE_EARLY_DECISION_ISSUE, 'approvals'),
    RECORD_RESTRICTED_DECISION: runFor(SAMPLE_RESTRICTED_DECISION_ISSUE, 'steps'),
    DRAFT_WITH_AI:
      firstSource === undefined ? undefined : buildDeepLink('source', { sourceId: firstSource }),
  };
  const published = workspace.data?.result.sopPageVersion === 2;
  return (
    <section
      className="pos-home__card pos-sample-card"
      aria-labelledby={headingId}
      data-testid="sample-checklist"
    >
      <div className="pos-home__card-head">
        <h2 id={headingId} className="pos-home__card-title">
          <Msg id="pos.sample.checklist.title" />
        </h2>
        {progress.data === undefined ? null : (
          <span className="pos-sample-card__count">
            <Msg
              id="pos.sample.checklist.progress"
              values={{
                done: progress.data.result.completed,
                total: progress.data.result.steps.length,
              }}
            />
          </span>
        )}
      </div>
      <p className="pos-sample-card__body">
        <Msg id="pos.sample.checklist.intro" />
      </p>
      <DataBoundary query={progress} target="area" headingLevel={3}>
        {(ok) => {
          const next = ok.result.steps.find((step) => !step.done)?.key;
          return (
            <ol className="pos-steps pos-sample-steps">
              {ok.result.steps.map((step) => {
                const soon = step.key === 'DRAFT_WITH_AI' && !step.done && !aiDraftAvailable;
                const isNext = step.key === next && !soon;
                return (
                  <ChecklistStep
                    key={step.key}
                    step={step.key}
                    done={step.done}
                    isNext={isNext}
                    soon={soon}
                    published={published}
                    route={routes[step.key]}
                  />
                );
              })}
            </ol>
          );
        }}
      </DataBoundary>
      <p className="pos-sample-card__note">
        <Msg id="pos.sample.checklist.agent" />
      </p>
      <div className="pos-sample-card__footer">
        <button type="button" className="pos-button pos-button--subtle" onClick={flow.startReset}>
          <Msg id="pos.sample.reset.action" />
        </button>
      </div>
    </section>
  );
}

function ChecklistStep({
  step,
  done,
  isNext,
  soon,
  published,
  route,
}: {
  route: string | undefined;
  step: SampleTourStep;
  done: boolean;
  isNext: boolean;
  soon: boolean;
  published: boolean;
}): React.JSX.Element {
  const publishStep = step === 'IMPORT_SOP_REVISION';
  const expanded = isNext && !done;
  const tone: StepRowProps['tone'] = done ? 'done' : isNext ? 'turn' : 'neutral';
  const status: MessageId | undefined = done
    ? undefined
    : soon
      ? 'pos.sample.step.soon'
      : isNext
        ? 'pos.sample.step.next'
        : 'pos.sample.step.todo';
  const titleLink = (
    <Link to={route ?? STEPS[step].route}>
      <Msg id={STEPS[step].title} />
    </Link>
  );
  const actionLink = (
    <Link to={route ?? STEPS[step].route} className="pos-button">
      <Msg id={STEPS[step].link} />
    </Link>
  );
  return (
    <StepRow
      tone={tone}
      expanded={expanded}
      title={expanded || soon ? <Msg id={STEPS[step].title} /> : titleLink}
      detail={
        soon ? (
          <Msg id="pos.sample.step.draftWithAi.soon" />
        ) : (
          <>
            <Msg id={STEPS[step].body} />
            {/* Out of order, the publish button sits in the row so it stays reachable. */}
            {publishStep && !done && !expanded ? (
              <span className="pos-sample-steps__inline">
                <PublishRevision published={published} />
              </span>
            ) : null}
          </>
        )
      }
      {...(status === undefined ? {} : { status: <Msg id={status} /> })}
      data={{ 'sample-step': step }}
      {...(expanded
        ? {
            actions: (
              <>
                {publishStep ? <PublishRevision published={published} /> : null}
                {actionLink}
              </>
            ),
          }
        : {})}
    />
  );
}

function PublishRevision({ published }: { published: boolean }): React.JSX.Element {
  const publish = useCommand('publishSampleSopRevision');
  if (published || publish.phase === 'SUCCEEDED') {
    return (
      <p className="pos-sample-card__note" role="status">
        <Msg id="pos.sample.step.importSopRevision.published" />
      </p>
    );
  }
  return (
    <>
      <button
        type="button"
        className="pos-button pos-button--primary"
        aria-disabled={publish.submitting || undefined}
        aria-busy={publish.submitting}
        onClick={() => {
          publish.submit({ payload: {} });
        }}
      >
        <Msg
          id={
            publish.submitting
              ? 'pos.sample.step.importSopRevision.publishing'
              : 'pos.sample.step.importSopRevision.publish'
          }
        />
      </button>
      {publish.phase === 'REJECTED' || publish.phase === 'OUTCOME_UNKNOWN' ? (
        <p className="pos-sample-card__note" role="alert">
          <Msg id="pos.sample.step.importSopRevision.failed" />
        </p>
      ) : null}
    </>
  );
}
