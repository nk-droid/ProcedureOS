import { useEffect, useState } from 'react';
import type { Result, SystemStatus } from '@procedureos/contracts';
import { fetchSystemStatus, shortSha } from './system-status.js';

type State =
  { kind: 'loading' } | { kind: 'loaded'; result: Result<SystemStatus> } | { kind: 'failed' };

/**
 * S01 placeholder (replaced by the S17 shell on 12 Dec). Renders server-computed status only —
 * no tenant data, no authorization logic (S00 §6 rule 5, S01-DR-044).
 */
export function SystemStatusCard(): React.JSX.Element {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    fetchSystemStatus().then(
      (result) => {
        if (active) setState({ kind: 'loaded', result });
      },
      () => {
        if (active) setState({ kind: 'failed' });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  if (state.kind === 'loading') return <p role="status">Checking the control plane…</p>;
  if (state.kind === 'failed') {
    return <p role="alert">The control plane could not be reached. Try again later.</p>;
  }
  const { result } = state;
  if (!result.ok) {
    return (
      <p role="alert">
        Invocation not verified ({result.error.code}). Reference: {result.error.correlationId}
      </p>
    );
  }
  const status = result.result;
  return (
    <section aria-labelledby="pos-system-status">
      <h1 id="pos-system-status">ProcedureOS</h1>
      <p>
        Invocation verified · {status.environment} · build {shortSha(status.buildSha)}
      </p>
      <dl>
        <dt>Version</dt>
        <dd>{status.version}</dd>
        <dt>Principal</dt>
        <dd>{status.invocation.principalType}</dd>
        <dt>Surface</dt>
        <dd>{status.invocation.surface}</dd>
        <dt>Server time</dt>
        <dd>{status.serverTime}</dd>
        <dt>Reference</dt>
        <dd>{result.correlationId}</dd>
      </dl>
    </section>
  );
}
