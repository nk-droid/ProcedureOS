import type { Ok, SystemStatus } from '@procedureos/contracts';
import { CorrelationIdChip } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { UpdatedLabel } from '../../app/query/UpdatedLabel.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { shortSha } from './system-status.js';

/**
 * Control-plane status (IF-02 round trip, S01-DR-044) on the landing page: server-computed and
 * tenant-data free. No authorization logic in the UI (S00 §6 rule 5).
 */
export function SystemStatusCard(): React.JSX.Element {
  const query = usePosQuery('getSystemStatus', {});
  return (
    <section className="pos-section" aria-labelledby="pos-system-status">
      <h2 id="pos-system-status" className="pos-section__title">
        <Msg id="pos.system.title" />
      </h2>
      <DataBoundary
        query={query}
        target="area"
        headingLevel={3}
        loadingLabel={<Msg id="pos.system.loading" />}
      >
        {(ok) => <SystemStatusDetails ok={ok} updatedAt={query.dataUpdatedAt} />}
      </DataBoundary>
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
      <CorrelationIdChip correlationId={ok.correlationId} />
    </>
  );
}
