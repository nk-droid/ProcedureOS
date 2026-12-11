import type { Ok, SystemStatus } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import { UpdatedLabel } from '../../app/query/UpdatedLabel.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { QueryErrorState } from '../../app/ui/ErrorState.js';
import { CorrelationId } from '../../app/ui/CorrelationId.js';
import { LoadingState } from '../../app/ui/states.js';
import { shortSha } from './system-status.js';

/**
 * Control-plane status (IF-02 round trip, S01-DR-044) on the landing page: server-computed and
 * tenant-data free. No authorization logic in the UI (S00 §6 rule 5).
 */
export function SystemStatusCard(): React.JSX.Element {
  const query = usePosQuery('getSystemStatus', {});
  const retry = (): void => {
    void query.refetch();
  };
  return (
    <section className="pos-section" aria-labelledby="pos-system-status">
      <h2 id="pos-system-status" className="pos-section__title">
        <Msg id="pos.system.title" />
      </h2>
      {query.isSuccess ? (
        <SystemStatusDetails ok={query.data} updatedAt={query.dataUpdatedAt} />
      ) : query.isError && !query.isFetching ? (
        <QueryErrorState error={query.error} onRetry={retry} />
      ) : (
        <LoadingState labelId="pos.system.loading" />
      )}
    </section>
  );
}

function SystemStatusDetails({
  ok,
  updatedAt,
}: {
  ok: Ok<SystemStatus>;
  updatedAt: number;
}): React.JSX.Element {
  const status = ok.result;
  return (
    <>
      <p>
        <Msg id="pos.system.verified" />
      </p>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.system.environment" />
        </dt>
        <dd>{status.environment}</dd>
        <dt>
          <Msg id="pos.system.version" />
        </dt>
        <dd>{status.version}</dd>
        <dt>
          <Msg id="pos.system.build" />
        </dt>
        <dd>
          <code className="pos-code">{shortSha(status.buildSha)}</code>
        </dd>
        <dt>
          <Msg id="pos.system.surface" />
        </dt>
        <dd>{status.invocation.surface}</dd>
        <dt>
          <Msg id="pos.system.principal" />
        </dt>
        <dd>{status.invocation.principalType}</dd>
        <dt>
          <Msg id="pos.system.serverTime" />
        </dt>
        <dd>{status.serverTime}</dd>
      </dl>
      <UpdatedLabel updatedAt={updatedAt} />
      <CorrelationId correlationId={ok.correlationId} />
    </>
  );
}
