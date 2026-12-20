import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionSummary } from '@procedureos/contracts';
import { EmptyState, StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { Disclosure } from '../../app/ui/Disclosure.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { RunIssue } from './RunIssue.js';
import { StartExecutionForm } from './StartExecutionForm.js';

/** Execution Center (T17-021 thin): start a run and open the runs of the tenant. */

function Row({ run }: { run: ExecutionSummary }): React.JSX.Element {
  const humanize = useHumanize();
  return (
    <tr>
      <th scope="row">
        <Link to={buildDeepLink('execution', { runId: run.runId })}>
          {humanize(run.procedure.key)}
        </Link>{' '}
        <Msg id="pos.execution.version" values={{ version: run.procedure.versionLabel }} />
      </th>
      <td>
        {run.linkedIssueRef === undefined ? null : (
          <RunIssue issueId={run.linkedIssueRef.issueId} />
        )}
      </td>
      <td>
        <StatusBadge domain="execution" value={run.state} />
      </td>
      <td>{run.route === undefined ? '' : humanize(run.route)}</td>
      <td>
        <PosTime instant={run.updatedAt} />
      </td>
    </tr>
  );
}

export function ExecutionsScreen({ title }: ScreenProps): React.JSX.Element {
  const runs = usePosQuery('listExecutions', {}, { page: { limit: 50 } });
  const headingId = useId();
  return (
    <>
      <PageHeader title={title} />
      <section className="pos-section" aria-labelledby={headingId}>
        <h2 id={headingId} className="pos-visually-hidden">
          <Msg id="pos.execution.list.title" />
        </h2>
        <DataBoundary
          query={runs}
          target="area"
          isEmpty={(ok) => ok.result.items.length === 0}
          headingLevel={3}
          empty={
            <EmptyState
              headingLevel={3}
              title={<Msg id="pos.execution.list.empty.title" />}
              description={<Msg id="pos.execution.list.empty" />}
            />
          }
        >
          {(ok) => (
            <table className="pos-table">
              <thead>
                <tr>
                  <th scope="col">
                    <Msg id="pos.execution.col.run" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.execution.col.request" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.execution.col.state" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.execution.col.route" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.execution.col.updated" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {ok.result.items.map((run) => (
                  <Row key={run.runId} run={run} />
                ))}
              </tbody>
            </table>
          )}
        </DataBoundary>
      </section>
      <Disclosure summary={<Msg id="pos.execution.start.title" />} testId="start-run">
        <StartExecutionForm headingHidden />
      </Disclosure>
    </>
  );
}
