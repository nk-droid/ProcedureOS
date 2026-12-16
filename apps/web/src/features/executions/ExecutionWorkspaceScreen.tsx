import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionView, PrefixedId } from '@procedureos/contracts';
import { DataOriginLabel, EmptyState, NotAvailableState, StatusBadge } from '@procedureos/ui-kit';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePolling } from '../../app/query/polling.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { PosQueryData } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { BlockReasons } from './BlockReasons.js';
import { DecisionTracePanel } from './DecisionTracePanel.js';
import { EvidencePanel } from './EvidencePanel.js';
import { TimelinePanel } from './TimelinePanel.js';
import { ScopeChip } from '../issue-panel/ScopeChip.js';
import { scopeValues } from '../issue-panel/scope.js';
import { contextLabelId } from './contextLabel.js';
import { TERMINAL_STATES } from './labels.js';
import { EXECUTION_SLOTS } from './slots.js';

/*
 * The execution workspace, first view (T17-021 thin): the run header (procedure version, state,
 * route, where the context came from), why anything is blocked, the decision trace with freshness
 * and coverage, and then the tabs: steps, evidence, approvals and the audit timeline with refused
 * attempts. Everything shown is the server's: the screen decides no state and no authorization.
 * Tabs are links, so a tab survives a reload and can be shared.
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

function Steps({ run }: { run: ExecutionView }): React.JSX.Element {
  const Task = EXECUTION_SLOTS.participantTask;
  return (
    <>
      {run.activeSteps.length === 0 ? (
        <EmptyState
          headingLevel={4}
          title={<Msg id="pos.execution.steps.empty.title" />}
          description={<Msg id="pos.execution.steps.empty" />}
        />
      ) : (
        <table className="pos-table" data-testid="steps">
          <thead>
            <tr>
              <th scope="col">
                <Msg id="pos.execution.steps.col.step" />
              </th>
              <th scope="col">
                <Msg id="pos.execution.steps.col.state" />
              </th>
              <th scope="col">
                <Msg id="pos.execution.steps.col.due" />
              </th>
              <th scope="col">
                <Msg id="pos.execution.steps.col.blocked" />
              </th>
            </tr>
          </thead>
          <tbody>
            {run.activeSteps.map((step) => (
              <tr key={step.stepId} data-step={step.nodeId}>
                <th scope="row">
                  <code className="pos-code">{step.nodeId}</code> <span>{step.nodeType}</span>
                </th>
                <td>
                  <StatusBadge domain="step" value={step.state} />
                </td>
                <td>{step.dueAt === undefined ? null : <PosTime instant={step.dueAt} />}</td>
                <td>
                  <BlockReasons reasons={step.blockReasons} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {Task === undefined ? null : Task({ runId: run.runId })}
    </>
  );
}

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

function RunView({ run, tab }: { run: ExecutionView; tab: Tab }): React.JSX.Element {
  const headingId = useId();
  const t = useT();
  const decisionId = run.currentDecision?.decisionId;
  const explanation = usePosQuery(
    'getDecisionExplanation',
    { decisionId: (decisionId ?? '') as PrefixedId<'dec'> },
    { enabled: decisionId !== undefined },
  );
  const label = contextLabelId(run, explanation.data?.result);
  const counts = run.obligations;
  return (
    <>
      <section className="pos-section" aria-labelledby={headingId} data-testid="run-header">
        <h2 id={headingId} className="pos-section__title">
          {run.procedure.key}{' '}
          <Msg id="pos.execution.version" values={{ version: run.procedure.versionLabel }} />
        </h2>
        <p>
          <StatusBadge domain="execution" value={run.state} />{' '}
          <DataOriginLabel
            origin={run.dataOrigin}
            {...(run.namespace === undefined ? {} : { namespace: run.namespace })}
          />
          {label === null ? null : (
            <>
              {' '}
              <strong data-testid="context-label">
                <Msg id={label} />
              </strong>
            </>
          )}
        </p>
        <dl className="pos-dl">
          <dt>
            <Msg id="pos.execution.header.route" />
          </dt>
          <dd data-testid="header-route">
            {run.currentDecision?.route ?? <Msg id="pos.execution.header.noRoute" />}
          </dd>
          <dt>
            <Msg id="pos.execution.header.scope" />
          </dt>
          <dd>
            <ScopeChip values={scopeValues(run.scopeDimensions)} />
          </dd>
          {run.linkedIssueRef === undefined ? null : (
            <>
              <dt>
                <Msg id="pos.execution.header.issue" />
              </dt>
              <dd>{run.linkedIssueRef.issueId}</dd>
            </>
          )}
          <dt>
            <Msg id="pos.execution.header.obligations" />
          </dt>
          <dd>
            <Msg
              id="pos.execution.header.obligationCounts"
              values={{
                active: counts.active,
                review: counts.requiresReview,
                satisfied: counts.satisfied,
              }}
            />
          </dd>
          {run.startedAt === undefined ? null : (
            <>
              <dt>
                <Msg id="pos.execution.header.started" />
              </dt>
              <dd>
                <PosTime instant={run.startedAt} showZone />
              </dd>
            </>
          )}
        </dl>
        {run.blockReasons.length === 0 ? null : (
          <div data-testid="run-blocked">
            <h3 className="pos-section__title">
              <Msg id="pos.execution.blocked.title" />
            </h3>
            <BlockReasons reasons={run.blockReasons} />
          </div>
        )}
      </section>
      <DecisionTracePanel run={run} explanation={explanation.data?.result} />
      <nav aria-label={t('pos.execution.tabs')} className="pos-tabnav">
        <ul className="pos-tabs">
          {TABS.map((id) => (
            <li key={id}>
              <Link
                to={buildDeepLink('execution', { runId: run.runId }, { tab: id })}
                current={id === tab}
                className="pos-button pos-button--subtle"
              >
                <Msg id={TAB_LABELS[id]} />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {tab === 'steps' ? <Steps run={run} /> : null}
      {tab === 'evidence' ? <EvidencePanel runId={run.runId} /> : null}
      {tab === 'approvals' ? <Approvals runId={run.runId} /> : null}
      {tab === 'timeline' ? <TimelinePanel runId={run.runId} /> : null}
    </>
  );
}

function Workspace({ runId, tab }: { runId: PrefixedId<'run'>; tab: Tab }): React.JSX.Element {
  const polling = usePolling<PosQueryData<'getExecution'>>({
    isTerminal: (ok) => TERMINAL_STATES.includes(ok.result.state),
  });
  const run = usePosQuery('getExecution', { runId }, { refetchInterval: polling.refetchInterval });
  return (
    <DataBoundary query={run} target="resource" headingLevel={2}>
      {(ok) => <RunView run={ok.result} tab={tab} />}
    </DataBoundary>
  );
}

export function ExecutionWorkspaceScreen({ link, title }: ScreenProps): React.JSX.Element {
  const runId = link.route === 'execution' ? link.params.runId : undefined;
  const requested = link.route === 'execution' ? link.query.tab : undefined;
  return (
    <>
      <PageHeader title={title} />
      {runId === undefined ? (
        <NotAvailableState headingLevel={2} />
      ) : (
        <Workspace runId={runId} tab={isTab(requested) ? requested : 'steps'} />
      )}
    </>
  );
}
