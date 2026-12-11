import { useCallback, useEffect, useState } from 'react';
import type { Ok, SystemStatus } from '@procedureos/contracts';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { Msg } from '../../app/i18n/Msg.js';
import { QueryErrorState } from '../../app/ui/ErrorState.js';
import { CorrelationId } from '../../app/ui/CorrelationId.js';
import { LoadingState } from '../../app/ui/states.js';
import { shortSha } from './system-status.js';

type State =
  | { readonly kind: 'loading' }
  | { readonly kind: 'loaded'; readonly ok: Ok<SystemStatus> }
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Control-plane status (IF-02 round trip, S01-DR-044) on the landing page: server-computed and
 * tenant-data free. No authorization logic in the UI (S00 §6 rule 5).
 */
export function SystemStatusCard(): React.JSX.Element {
  const client = usePosClient();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    client.query('getSystemStatus', {}).then(
      (ok) => {
        if (active) setState({ kind: 'loaded', ok });
      },
      (error: unknown) => {
        if (active) setState({ kind: 'failed', error });
      },
    );
    return () => {
      active = false;
    };
  }, [client, attempt]);

  return (
    <section className="pos-section" aria-labelledby="pos-system-status">
      <h2 id="pos-system-status" className="pos-section__title">
        <Msg id="pos.system.title" />
      </h2>
      <SystemStatusBody state={state} onRetry={retry} />
    </section>
  );
}

function SystemStatusBody({
  state,
  onRetry,
}: {
  state: State;
  onRetry: () => void;
}): React.JSX.Element {
  switch (state.kind) {
    case 'loading':
      return <LoadingState labelId="pos.system.loading" />;
    case 'failed':
      return <QueryErrorState error={state.error} onRetry={onRetry} />;
    case 'loaded': {
      const status = state.ok.result;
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
          <CorrelationId correlationId={state.ok.correlationId} />
        </>
      );
    }
  }
}
