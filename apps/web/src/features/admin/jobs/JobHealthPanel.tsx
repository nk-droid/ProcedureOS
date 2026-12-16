import { useId } from 'react';
import { FormattedMessage } from 'react-intl';
import type { BackgroundJobHealth } from '@procedureos/contracts';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { useAdminRoleName } from '../AdminLayout.js';
import { ageText } from './jobsModel.js';

/*
 * The tenant's background work now (S02 `getBackgroundJobHealth`, `tenant.admin`; ADM-007): jobs
 * waiting, running and failed for good in the last 24 hours, events not yet delivered and
 * dead-letter items open or being replayed. Counts only; a caller without `tenant.admin` gets
 * `FORBIDDEN`, shown as the denied state.
 */

const MEASURED_MESSAGE: MessageId = 'pos.admin.jobs.health.measured';

export function JobHealthPanel(): React.JSX.Element {
  const adminRole = useAdminRoleName();
  const headingId = useId();
  const health = usePosQuery('getBackgroundJobHealth', {});
  return (
    <section className="pos-section pos-jobs__health" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.admin.jobs.health" />
      </h2>
      <DataBoundary query={health} target="area" requiredRole={adminRole} headingLevel={3}>
        {(ok) => (
          <>
            <HealthFigures health={ok.result} />
            <p className="pos-role__holder-meta">
              <FormattedMessage
                id={MEASURED_MESSAGE}
                values={{ time: <PosTime instant={ok.result.measuredAt} /> }}
              />{' '}
              <button
                type="button"
                className="pos-button pos-button--subtle"
                aria-disabled={health.isFetching || undefined}
                onClick={() => {
                  if (!health.isFetching) void health.refetch();
                }}
              >
                <Msg id="pos.admin.jobs.refresh" />
              </button>
            </p>
          </>
        )}
      </DataBoundary>
    </section>
  );
}

function Age({ seconds }: { seconds: number | null }): React.JSX.Element {
  if (seconds === null) return <Msg id="pos.admin.jobs.health.nothingWaiting" />;
  const age = ageText(seconds);
  return <Msg id={age.id} values={{ count: age.count }} />;
}

function Figure({
  label,
  testId,
  children,
}: {
  label: MessageId;
  testId: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <>
      <dt>
        <Msg id={label} />
      </dt>
      <dd data-testid={testId}>{children}</dd>
    </>
  );
}

/** The counts of `getBackgroundJobHealth`; the health overview shows the same figures. */
export function HealthFigures({
  health,
}: {
  health: Pick<BackgroundJobHealth, 'jobs' | 'outbox' | 'deadLetters'>;
}): React.JSX.Element {
  const { jobs, outbox, deadLetters } = health;
  return (
    <dl className="pos-dl" data-testid="pos-job-health">
      <Figure label="pos.admin.jobs.health.pending" testId="pos-health-pending">
        {jobs.pending}
      </Figure>
      <Figure label="pos.admin.jobs.health.running" testId="pos-health-running">
        {jobs.running}
      </Figure>
      <Figure label="pos.admin.jobs.health.failed" testId="pos-health-failed">
        {jobs.failedLast24h}
      </Figure>
      <Figure label="pos.admin.jobs.health.oldestJob" testId="pos-health-oldest-job">
        <Age seconds={jobs.oldestPendingAgeSeconds} />
      </Figure>
      <Figure label="pos.admin.jobs.health.outbox" testId="pos-health-outbox">
        {outbox.pending}
      </Figure>
      <Figure label="pos.admin.jobs.health.oldestEvent" testId="pos-health-oldest-event">
        <Age seconds={outbox.oldestPendingAgeSeconds} />
      </Figure>
      <Figure label="pos.admin.jobs.health.open" testId="pos-health-open">
        {deadLetters.open}
      </Figure>
      <Figure label="pos.admin.jobs.health.replaying" testId="pos-health-replaying">
        {deadLetters.replaying}
      </Figure>
    </dl>
  );
}
