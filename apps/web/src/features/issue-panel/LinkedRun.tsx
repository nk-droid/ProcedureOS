import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionView, IssueLinkView, PrefixedId } from '@procedureos/contracts';
import { LoadingState, StatusBadge } from '@procedureos/ui-kit';
import { useState } from 'react';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { openInWorkspace } from '../../app/routing/crossSurface.js';
import { BlockReasons } from '../executions/BlockReasons.js';
import { contextLabelId } from '../executions/contextLabel.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { ProgressSegments, type ProgressSegmentState } from '../../app/ui/Progress.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { QualificationStatusRecord } from '../qualification/QualificationStatusRecord.js';
import { ScopeChip } from './ScopeChip.js';
import { scopeValues } from './scope.js';

/** One line of next-action summary: why the run is blocked, else the step it waits on. */
function NextAction({ run }: { run: ExecutionView }): React.JSX.Element {
  const humanize = useHumanize();
  if (run.blockReasons.length > 0) {
    return (
      <div data-testid="run-blocked">
        <BlockReasons reasons={run.blockReasons} />
      </div>
    );
  }
  const step = run.activeSteps[0];
  return (
    <p data-testid="run-next">
      {step === undefined ? (
        <Msg id="pos.issuePanel.run.nothingPending" />
      ) : (
        <Msg id="pos.issuePanel.run.activeStep" values={{ step: humanize(step.nodeId) }} />
      )}
    </p>
  );
}

/** One bar per obligation: met, still open, or breached. */
function progressOf(run: ExecutionView): ProgressSegmentState[] {
  const o = run.obligations;
  const bar = (n: number, state: ProgressSegmentState): ProgressSegmentState[] =>
    Array.from({ length: n }, () => state);
  return [
    ...bar(o.satisfied + o.waived, 'done'),
    ...bar(o.breached, 'refused'),
    ...bar(o.active + o.requiresReview, 'todo'),
  ];
}

function Decision({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const status = usePosQuery('getQualificationStatus', { runId });
  return (
    <DataBoundary query={status} target="resource" headingLevel={3}>
      {(ok) => <QualificationStatusRecord status={ok.result} />}
    </DataBoundary>
  );
}

function OpenInWorkspace({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="pos-button pos-button--primary"
        onClick={() => {
          setFailed(false);
          openInWorkspace(buildDeepLink('execution', { runId })).catch(() => {
            setFailed(true);
          });
        }}
      >
        <Msg id="pos.issuePanel.run.open" />
      </button>
      {failed ? (
        <span role="alert">
          {' '}
          <Msg id="pos.issuePanel.run.openFailed" />
        </span>
      ) : null}
    </>
  );
}

/**
 * A run linked to the issue: its status, route and scope, where the context came from, what blocks
 * it or what it waits on, and a link to the workspace. Jira's own status is a labelled mirror and
 * never the run's state (RUN-015). A run the viewer cannot read is not shown as a hole: the server
 * leaves it out of the links, and one that vanished meanwhile reads as unavailable.
 */
export function LinkedRun({ link }: { link: IssueLinkView }): React.JSX.Element {
  const humanize = useHumanize();
  const run = usePosQuery('getExecution', { runId: link.runId });
  const decisionId = run.data?.result.currentDecision?.decisionId;
  const explanation = usePosQuery(
    'getDecisionExplanation',
    { decisionId: (decisionId ?? '') as PrefixedId<'dec'> },
    { enabled: decisionId !== undefined },
  );
  if (run.isPending) {
    return (
      <li className="pos-panel-run">
        <LoadingState label={<Msg id="pos.issuePanel.run.loading" />} />
      </li>
    );
  }
  if (run.isError) {
    return (
      <li className="pos-panel-run" data-testid="run-unavailable">
        <Msg id="pos.issuePanel.run.unavailable" />
      </li>
    );
  }
  const view = run.data.result;
  const label = contextLabelId(view, explanation.data?.result);
  const segments = progressOf(view);
  const enhanced = view.currentDecision?.route === 'ENHANCED';
  return (
    <li className="pos-panel-run" data-testid="linked-run" data-run-id={view.runId}>
      <p>
        <strong>{humanize(view.procedure.key)}</strong>{' '}
        <Msg id="pos.execution.version" values={{ version: view.procedure.versionLabel }} />{' '}
        <StatusBadge domain="execution" value={view.state} />
        {label === null ? null : (
          <>
            {' '}
            <strong data-testid="context-label">
              <Msg id={label} />
            </strong>
          </>
        )}
      </p>
      {segments.length === 0 ? null : <ProgressSegments segments={segments} />}
      <p data-testid="run-route">
        {view.currentDecision === undefined ? (
          <Msg id="pos.execution.header.noRoute" />
        ) : (
          <Lozenge tone={enhanced ? 'turn' : 'neutral'}>{view.currentDecision.route}</Lozenge>
        )}
      </p>
      {enhanced ? (
        <p className="pos-help">
          <Msg id="pos.issuePanel.run.enhancedHelp" />
        </p>
      ) : null}
      <ScopeChip values={scopeValues(view.scopeDimensions)} />
      <NextAction run={view} />
      {view.finalDecisionAck === undefined ? null : <Decision runId={view.runId} />}
      {link.issue?.statusName === undefined ? null : (
        <p data-testid="jira-status">
          <Msg id="pos.issuePanel.run.jiraStatus" values={{ status: link.issue.statusName }} />
        </p>
      )}
      <OpenInWorkspace runId={view.runId} />
      <TechnicalDetails>
        <code className="pos-code">{view.procedure.key}</code>
      </TechnicalDetails>
    </li>
  );
}
