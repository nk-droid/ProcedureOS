import { useId } from 'react';
import { EmptyState, ErrorState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { IssueRef } from '../../app/surface.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { LinkedRun } from './LinkedRun.js';
import { StartFromIssue } from './StartFromIssue.js';

function Runs({ issueId }: { issueId: string }): React.JSX.Element {
  const links = usePosQuery('getIssueLinks', { jiraIssueId: issueId });
  const headingId = useId();
  return (
    <section className="pos-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.issuePanel.runs.title" />
      </h2>
      <DataBoundary
        query={links}
        target="area"
        isEmpty={(ok) => ok.result.links.length === 0}
        headingLevel={3}
        empty={
          <EmptyState
            headingLevel={3}
            title={<Msg id="pos.issuePanel.empty.title" />}
            description={<Msg id="pos.issuePanel.empty" />}
          />
        }
      >
        {(ok) => (
          <ul className="pos-panel-runs">
            {ok.result.links.map((link) => (
              <LinkedRun key={link.linkId} link={link} />
            ))}
          </ul>
        )}
      </DataBoundary>
    </section>
  );
}

/**
 * The Jira issue panel (T17-030): the runs linked to this issue with status, route and scope, and
 * a way to start a qualification from it. The issue comes from the Forge view context; the server
 * only answers with runs the viewer may read and only links an issue the viewer can browse, so
 * the ID is a lookup key, not an authority. Without an issue the panel says so and offers nothing.
 */
export function IssuePanel({ issue }: { issue: IssueRef | undefined }): React.JSX.Element {
  if (issue === undefined) {
    return (
      <main className="pos-main" data-testid="issue-panel">
        <ErrorState
          headingLevel={1}
          tone="warning"
          title={<Msg id="pos.issuePanel.noIssue.title" />}
          message={<Msg id="pos.issuePanel.noIssue" />}
        />
      </main>
    );
  }
  return <Panel issue={issue} />;
}

function Panel({ issue }: { issue: IssueRef }): React.JSX.Element {
  const links = usePosQuery('getIssueLinks', { jiraIssueId: issue.id });
  const hasRuns = (links.data?.result.links.length ?? 0) > 0;
  return (
    <main className="pos-main" data-testid="issue-panel">
      <Runs issueId={issue.id} />
      <StartFromIssue issueId={issue.id} issueKey={issue.key} primary={!hasRuns} />
    </main>
  );
}
