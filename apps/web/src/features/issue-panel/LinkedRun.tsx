import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionView, IssueLinkView, PrefixedId } from '@procedureos/contracts';
import { LoadingState, StatusBadge } from '@procedureos/ui-kit';
import { useState } from 'react';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { openInWorkspace } from '../../app/routing/crossSurface.js';
import { BlockReasons } from '../executions/BlockReasons.js';
import { contextLabelId } from '../executions/contextLabel.js';
import { ScopeChip } from './ScopeChip.js';
import { LABEL_SEP, scopeValues } from './scope.js';

/** One line of next-action summary: why the run is blocked, else the step it waits on. */
function NextAction({ run }: { run: ExecutionView }): React.JSX.Element {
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
        <Msg id="pos.issuePanel.run.activeStep" values={{ step: step.nodeId }} />
      )}
    </p>
  );
}

function OpenInWorkspace({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="pos-button pos-button--subtle"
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
  return (
    <li className="pos-panel-run" data-testid="linked-run" data-run-id={view.runId}>
      <p>
        <strong>{view.procedure.key}</strong>{' '}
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
      <p data-testid="run-route">
        <Msg id="pos.execution.header.route" />
        {LABEL_SEP}
        {view.currentDecision?.route ?? <Msg id="pos.execution.header.noRoute" />}
      </p>
      <ScopeChip values={scopeValues(explanation.data?.result)} />
      <NextAction run={view} />
      {link.issue?.statusName === undefined ? null : (
        <p data-testid="jira-status">
          <Msg id="pos.issuePanel.run.jiraStatus" values={{ status: link.issue.statusName }} />
        </p>
      )}
      <OpenInWorkspace runId={view.runId} />
    </li>
  );
}
