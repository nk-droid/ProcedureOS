import { useId } from 'react';
import type { ReactNode } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionSummary, Ok, Page } from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import type { DataBoundaryProps } from '../../app/state/DataBoundary.js';
import { useSampleState } from '../../app/sample/useSample.js';
import { regionOf } from '../../app/state/region.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { SEP } from '../../app/ui/Sep.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { ClaimAdministrationCard } from '../onboarding/ClaimAdministrationCard.js';
import { RunIssue } from '../executions/RunIssue.js';
import { SampleSection } from '../sample/SampleSection.js';
import { RunsSopChange } from '../sources/SopChangeNotice.js';
import { SystemStatusCard } from '../system/SystemStatusCard.js';
import { WaitingForYou } from './WaitingForYou.js';
import './overview.css';

/*
 * Landing page (`/overview`): what waits for the viewer, then counts and recent runs from the list queries the Library, Runs and
 * Sources screens already use, each card loading on its own so one failure leaves the rest. While
 * the workspace is empty it offers the three first steps. While the tenant has no administrator it
 * also offers the claim (interim slice of T17-033).
 */

const RECENT_RUNS = 5;
const FINISHED = new Set(['COMPLETED', 'COMPLETED_WITH_EXCEPTION']);
const NOT_ACTIVE = new Set(['FAILED', 'CANCELLED', 'TERMINATED']);

type Listing<T> = DataBoundaryProps<Ok<Page<T>>>['query'];

/** A count; reads "50+" when more pages exist than the one loaded. */
function Count({ page }: { page: Page<unknown> }): React.JSX.Element {
  return page.nextCursor === undefined ? (
    <>{page.items.length}</>
  ) : (
    <Msg id="pos.overview.stat.atLeast" values={{ count: page.items.length }} />
  );
}

type StatProps<T> = {
  readonly title: ReactNode;
  readonly to: string;
  readonly query: Listing<T>;
  readonly children: (page: Page<T>) => { value: ReactNode; hint: ReactNode };
};

function StatCard<T>({ title, to, query, children }: StatProps<T>): React.JSX.Element {
  return (
    <DataBoundary query={query} target="area" headingLevel={3} loadingLabel={title}>
      {(ok) => {
        const { value, hint } = children(ok.result);
        return (
          <Link to={to} className="pos-home__stat">
            <h3 className="pos-home__stat-title">{title}</h3>
            <p className="pos-home__stat-value">{value}</p>
            <p className="pos-home__stat-hint">{hint}</p>
          </Link>
        );
      }}
    </DataBoundary>
  );
}

function RunRow({ run }: { run: ExecutionSummary }): React.JSX.Element {
  const humanize = useHumanize();
  return (
    <li className="pos-home__run">
      <span className="pos-home__run-name">
        <Link to={buildDeepLink('execution', { runId: run.runId })}>
          {humanize(run.procedure.key)}
        </Link>{' '}
        <Msg id="pos.execution.version" values={{ version: run.procedure.versionLabel }} />{' '}
        {run.linkedIssueRef === undefined ? null : (
          <RunIssue issueId={run.linkedIssueRef.issueId} />
        )}
      </span>
      <StatusBadge domain="execution" value={run.state} />
      <span className="pos-home__run-meta">
        {run.route === undefined ? null : <>{humanize(run.route) + SEP}</>}
        <PosTime instant={run.updatedAt} variant="relative" />
      </span>
    </li>
  );
}

function GetStarted(): React.JSX.Element {
  const headingId = useId();
  const steps = [
    {
      to: buildDeepLink('sources', {}),
      label: <Msg id="pos.overview.start.import" />,
      hint: <Msg id="pos.overview.start.import.hint" />,
    },
    {
      to: buildDeepLink('procedures', {}),
      label: <Msg id="pos.overview.start.create" />,
      hint: <Msg id="pos.overview.start.create.hint" />,
    },
    {
      to: buildDeepLink('executions', {}),
      label: <Msg id="pos.overview.start.run" />,
      hint: <Msg id="pos.overview.start.run.hint" />,
    },
  ];
  return (
    <section className="pos-home__card" aria-labelledby={headingId}>
      <div className="pos-home__card-head">
        <h2 id={headingId} className="pos-home__card-title">
          <Msg id="pos.overview.start.title" />
        </h2>
      </div>
      <ol className="pos-home__list">
        {steps.map((step) => (
          <li key={step.to} className="pos-home__step">
            <Link to={step.to}>{step.label}</Link>
            <p className="pos-home__step-hint">{step.hint}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function OverviewScreen({ title }: ScreenProps): React.JSX.Element {
  const procedures = usePosQuery('listProcedures', {}, { page: { limit: 50 } });
  const runs = usePosQuery('listExecutions', {}, { page: { limit: 50 } });
  const sources = usePosQuery('listSources', {}, { page: { limit: 50 } });
  const sample = useSampleState().mode === 'sample';
  const recentId = useId();
  const statsId = useId();
  const allEmpty = [procedures, runs, sources].every(
    (query) => query.data?.result.items.length === 0,
  );
  const settings = usePosQuery('getTenantSettings', {});
  // A new install: nobody holds a role yet, so every list would be refused. Lead with the sample.
  const unclaimed =
    settings.data?.result.administrationClaimable === true &&
    [procedures, runs, sources].every((query) => {
      const { state } = regionOf<unknown>(query, { target: 'area' });
      return state === 'DENIED' || state === 'LOADING';
    });
  // Keyed, so claiming keeps its confirmation on screen when the order changes back.
  const claimCard = <ClaimAdministrationCard key="claim" quiet={unclaimed} />;
  const sampleCard = (
    <SampleSection
      key="sample"
      liveIsEmpty={unclaimed || procedures.data?.result.items.length === 0}
    />
  );
  return (
    <>
      <PageHeader title={title} />
      <p className="pos-page-intro">
        <Msg id="pos.overview.intro" />
      </p>
      {unclaimed ? [sampleCard, claimCard] : [claimCard, sampleCard]}
      {unclaimed ? null : (
        <>
          {runs.data === undefined ? null : (
            <>
              <WaitingForYou runs={runs.data.result.items} />
              <RunsSopChange runs={runs.data.result.items} />
            </>
          )}
          <section className="pos-home__stats" aria-labelledby={statsId}>
            <h2 id={statsId} className="pos-visually-hidden">
              <Msg id="pos.overview.stats" />
            </h2>
            <StatCard
              title={<Msg id="pos.overview.stat.procedures.title" />}
              to={buildDeepLink('procedures', {})}
              query={procedures}
            >
              {(page) => ({
                value: (
                  <Count
                    page={{
                      ...page,
                      items: page.items.filter((item) => item.latestPublishedSemver !== null),
                    }}
                  />
                ),
                hint: (
                  <Msg
                    id="pos.overview.stat.procedures.hint"
                    values={{ total: page.items.length }}
                  />
                ),
              })}
            </StatCard>
            <StatCard
              title={<Msg id="pos.overview.stat.runs.title" />}
              to={buildDeepLink('executions', {})}
              query={runs}
            >
              {(page) => ({
                value: (
                  <Count
                    page={{
                      ...page,
                      items: page.items.filter(
                        (run) => !FINISHED.has(run.state) && !NOT_ACTIVE.has(run.state),
                      ),
                    }}
                  />
                ),
                hint: (
                  <Msg
                    id="pos.overview.stat.runs.hint"
                    values={{ done: page.items.filter((run) => FINISHED.has(run.state)).length }}
                  />
                ),
              })}
            </StatCard>
            <StatCard
              title={<Msg id="pos.overview.stat.sources.title" />}
              to={buildDeepLink('sources', {})}
              query={sources}
            >
              {(page) => ({
                value: <Count page={page} />,
                hint: <Msg id="pos.overview.stat.sources.hint" />,
              })}
            </StatCard>
          </section>
          {allEmpty ? (
            <GetStarted />
          ) : (
            <section className="pos-home__card" aria-labelledby={recentId}>
              <div className="pos-home__card-head">
                <h2 id={recentId} className="pos-home__card-title">
                  <Msg id="pos.overview.recent.title" />
                </h2>
                <Link to={buildDeepLink('executions', {})}>
                  <Msg id="pos.overview.recent.all" />
                </Link>
              </div>
              <DataBoundary
                query={runs}
                target="area"
                headingLevel={3}
                isEmpty={(ok) => ok.result.items.length === 0}
                empty={
                  <p className="pos-home__empty">
                    <Msg id="pos.overview.recent.empty" />
                  </p>
                }
              >
                {(ok) => (
                  <ul className="pos-home__list">
                    {ok.result.items.slice(0, RECENT_RUNS).map((run) => (
                      <RunRow key={run.runId} run={run} />
                    ))}
                  </ul>
                )}
              </DataBoundary>
            </section>
          )}
        </>
      )}
      {/* The sample's people may not read the server's status; it is the site's, not the sample's. */}
      {sample ? null : <SystemStatusCard />}
    </>
  );
}
