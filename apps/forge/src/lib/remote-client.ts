import api from '@forge/api';
import type { Result } from '@procedureos/contracts';

/**
 * The single place that performs Forge-function → control-plane calls (S01 design §2.7).
 * Forge attaches the FIT; this client adds `x-pos-correlation-id` when one is provided and
 * never forwards identity fields in bodies (the control plane derives identity from the FIT).
 * [VERIFY: SPK-01 Q02] `invokeRemote` availability and shape for each function type.
 */
export const REMOTE_KEY = 'pos-control-plane';

export async function callControlPlane<T>(
  path: `/v1/${string}`,
  body: unknown,
  correlationId?: string,
): Promise<Result<T>> {
  const response = await api.invokeRemote(REMOTE_KEY, {
    path,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(correlationId === undefined ? {} : { 'x-pos-correlation-id': correlationId }),
    },
    body: JSON.stringify(body),
  });
  return (await response.json()) as Result<T>;
}
