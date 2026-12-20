import { useEffect, useId, useRef } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type {
  ExecutionTimelineEntry,
  ExecutionView,
  PermissionFilteredExplanation,
  PrefixedId,
} from '@procedureos/contracts';
import { EmptyState, NotAvailableState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePolling } from '../../app/query/polling.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { PosQueryData } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import type { PageTitle } from '../../app/routing/routes.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { Disclosure, TechnicalDetails } from '../../app/ui/Disclosure.js';
import { RunSopChange } from '../sources/SopChangeNotice.js';
import { BlockReasons } from './BlockReasons.js';
import { buildChecklist } from './checklist.js';
import type { Checklist } from './checklist.js';
import { DecisionTracePanel } from './DecisionTracePanel.js';
import { EvidencePanel } from './EvidencePanel.js';
import { RunChecklist } from './RunChecklist.js';
import { RunHeader } from './RunHeader.js';
import { RunPeople, WhyThisRoute, runStarter } from './RunRail.js';
import { TimelinePanel } from './TimelinePanel.js';
import { TERMINAL_STATES } from './labels.js';
import { EXECUTION_SLOTS } from './slots.js';
import { useStepTurns } from './useStepTurns.js';

/*
 * The run workspace (T17-021; Run workspace design): one job, the next action. The header names
 * the procedure, state, Jira issue and progress ("N of M done", who is next); the first tab is the
 * checklist by stage with the viewer's own step open; the right rail says why the run took its
 * route, who acted, and (once) what a viewer without source access does not see. Evidence,
 * approvals and the audit timeline are the other tabs; IDs, hashes and codes sit in "Technical
 * details" and the full decision trace behind its own disclosure. Everything shown is the
 * server's: the screen decides no state and no authorization. Tabs are links, so a tab survives a
 * reload and can be shared.
 */

const TABS = ['steps', 'evidence', 'approvals', 'timeline'] as const;
type Tab = (typeof TABS)[number];

const TAB_LABELS: Readonly<Record<Tab, MessageId>> = {
  steps: 'pos.execution.tab.steps',
  evidence: 'pos.execution.tab.evidence',
  approvals: 'pos.execution.tab.approvals',
  timeline: 'pos.execution.tab.timeline',
};

const isTab = (value: string | undefined): value is Tab => TABS.some((tab) => tab === value);

function Approvals({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const Slot = EXECUTION_SLOTS.approvals;
  const Qualification = EXECUTION_SLOTS.qualification;
  return (
    <>
      {Slot === undefined ? (
        <EmptyState
          headingLevel={4}
          title={<Msg id="pos.execution.approvals.empty.title" />}
          description={<Msg id="pos.execution.approvals.empty" />}
        />
      ) : (
        Slot({ runId })
      )}
      {Qualification === undefined ? null : Qualification({ runId })}
    </>
  );
}

function RunTechnicalDetails({ run }: { run: ExecutionView }): React.JSX.Element {
  return (
    <TechnicalDetails testId="run-technical">
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.execution.technical.run" />
        </dt>
        <dd>
          <code className="pos-code">{run.runId}</code>
        </dd>
        <dt>
          <Msg id="pos.execution.technical.procedure" />
        </dt>
        <dd>
          <code className="pos-code">{run.procedure.key}</code>
        </dd>
        <dt>
          <Msg id="pos.execution.technical.version" />
        </dt>
        <dd>
          <code className="pos-code">{run.procedure.versionId}</code>
        </dd>
        <dt>
          <Msg id="pos.execution.technical.hash" />
        </dt>
        <dd>
          <code className="pos-code">{run.procedure.artifactHash}</code>
        </dd>
        {run.currentDecision === undefined ? null : (
          <>
            <dt>
              <Msg id="pos.execution.technical.route" />
            </dt>
            <dd>
              <code className="pos-code">{run.currentDecision.route}</code>
            </dd>
          </>
        )}
        {run.linkedIssueRef === undefined ? null : (
          <>
            <dt>
              <Msg id="pos.execution.technical.issue" />
            </dt>
            <dd>
              <code className="pos-code">{run.linkedIssueRef.issueId}</code>
            </dd>
          </>
        )}
        {run.activeSteps.length === 0 ? null : (
          <>
            <dt>
              <Msg id="pos.execution.technical.steps" />
            </dt>
            <dd>
              {run.activeSteps.map((step) => (
                <div key={step.stepId}>
                  <code className="pos-code">{step.nodeId}</code>{' '}
                  <code className="pos-code">{step.state}</code>
                </div>
              ))}
            </dd>
          </>
        )}
      </dl>
    </TechnicalDetails>
  );
}

function RunBody({
  run,
  tab,
  checklist,
  explanation,
  entries,
}: {
  run: ExecutionView;
  tab: Tab;
  checklist: Checklist;
  explanation: PermissionFilteredExplanation | undefined;
  entries: readonly ExecutionTimelineEntry[] | undefined;
}): React.JSX.Element {
  const t = useT();
  const blockedId = useId();
  return (
    <div className="pos-columns">
      <div>
        <RunSopChange run={run} />
        {run.blockReasons.length === 0 ? null : (
          <section className="pos-banner" aria-labelledby={blockedId} data-testid="run-blocked">
            <h2 id={blockedId} className="pos-section__title">
              <Msg id="pos.execution.blocked.title" />
            </h2>
            <BlockReasons reasons={run.blockReasons} />
          </section>
        )}
        <nav aria-label={t('pos.execution.tabs')} className="pos-tabnav">
          <ul className="pos-tabs">
            {TABS.map((id) => (
              <li key={id}>
                <Link
                  to={buildDeepLink('execution', { runId: run.runId }, { tab: id })}
                  current={id === tab}
                >
                  <Msg id={TAB_LABELS[id]} />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        {tab === 'steps' ? (
          <>
            <RunChecklist run={run} checklist={checklist} />
            <Disclosure summary={<Msg id="pos.execution.why.full" />} testId="run-trace-disclosure">
              <DecisionTracePanel run={run} explanation={explanation} />
            </Disclosure>
          </>
        ) : null}
        {tab === 'evidence' ? <EvidencePanel runId={run.runId} /> : null}
        {tab === 'approvals' ? <Approvals runId={run.runId} /> : null}
        {tab === 'timeline' ? <TimelinePanel runId={run.runId} /> : null}
        <RunTechnicalDetails run={run} />
      </div>
      <aside className="pos-rail" aria-label={t('pos.execution.rail')}>
        <WhyThisRoute run={run} explanation={explanation} />
        <RunPeople entries={entries} />
      </aside>
    </div>
  );
}

function Workspace({
  runId,
  tab,
  title,
}: {
  runId: PrefixedId<'run'>;
  tab: Tab;
  title: PageTitle;
}): React.JSX.Element {
  const polling = usePolling<PosQueryData<'getExecution'>>({
    isTerminal: (ok) => TERMINAL_STATES.includes(ok.result.state),
  });
  const run = usePosQuery('getExecution', { runId }, { refetchInterval: polling.refetchInterval });
  const view = run.data?.result;
  const decisionId = view?.currentDecision?.decisionId;
  const explanation = usePosQuery(
    'getDecisionExplanation',
    { decisionId: (decisionId ?? '') as PrefixedId<'dec'> },
    { enabled: decisionId !== undefined },
  );
  const obligations = usePosQuery(
    'getExecutionObligations',
    { runId },
    { enabled: view !== undefined },
  );
  const timeline = usePosQuery(
    'getExecutionTimeline',
    { runId, includeRejected: true },
    { enabled: view !== undefined },
  );
  // The run polls; its obligation revision says when the checklist is out of date.
  const revision = view?.revisions.obligation;
  const seen = useRef(revision);
  const { refetch } = obligations;
  useEffect(() => {
    if (revision === undefined || seen.current === revision) return;
    const first = seen.current === undefined;
    seen.current = revision;
    if (!first) void refetch();
  }, [revision, refetch]);

  const turns = useStepTurns(view);
  const checklist =
    view === undefined ? undefined : buildChecklist(view, obligations.data?.result.items, turns);
  const entries = timeline.data?.result.entries;
  return (
    <>
      <RunHeader
        title={title}
        run={view}
        explanation={explanation.data?.result}
        checklist={checklist}
        starter={entries === undefined ? undefined : runStarter(entries)}
      />
      <DataBoundary query={run} target="resource" headingLevel={2}>
        {(ok) => (
          <RunBody
            run={ok.result}
            tab={tab}
            checklist={checklist ?? buildChecklist(ok.result, undefined)}
            explanation={explanation.data?.result}
            entries={entries}
          />
        )}
      </DataBoundary>
    </>
  );
}

export function ExecutionWorkspaceScreen({ link, title }: ScreenProps): React.JSX.Element {
  const runId = link.route === 'execution' ? link.params.runId : undefined;
  const requested = link.route === 'execution' ? link.query.tab : undefined;
  if (runId === undefined) {
    return (
      <>
        <PageHeader title={title} />
        <NotAvailableState headingLevel={2} />
      </>
    );
  }
  return <Workspace runId={runId} tab={isTab(requested) ? requested : 'steps'} title={title} />;
}
