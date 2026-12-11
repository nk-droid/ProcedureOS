import type { Result, SystemStatus } from '@procedureos/contracts';
import { loadForgeBridge } from '../../app/bridge/forge.js';

/**
 * IF-02 round trip: Custom UI → control plane via Forge Remote (S01 design §5.3).
 * [VERIFY: SPK-01 Q01] bridge API name/shape; the UI relies on the envelope `ok` field because
 * the bridge may transform non-2xx statuses (OQ-08).
 */
export async function fetchSystemStatus(): Promise<Result<SystemStatus>> {
  const { invokeRemote } = await loadForgeBridge();
  const response = await invokeRemote({
    path: '/v1/query/getSystemStatus',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { query: 'getSystemStatus', schemaVersion: '1', params: {} },
  });
  return parseEnvelope(response);
}

export function parseEnvelope(response: unknown): Result<SystemStatus> {
  const body: unknown =
    typeof response === 'object' && response !== null && 'body' in response
      ? response.body
      : response;
  const parsed: unknown = typeof body === 'string' ? JSON.parse(body) : body;
  if (typeof parsed === 'object' && parsed !== null && 'ok' in parsed) {
    return parsed as Result<SystemStatus>;
  }
  throw new Error('Unexpected response from the control plane.');
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
