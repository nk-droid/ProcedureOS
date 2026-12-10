import type { Result, SystemStatus } from '@procedureos/contracts';
import { callControlPlane } from '../lib/remote-client';

/**
 * Fallback path for the IF-02 round trip: Custom UI → `invoke('getSystemStatus')` → resolver →
 * Forge Remote. The primary path is `invokeRemote` from Custom UI (S01 design §5.3).
 * No domain logic here (S00 §6 rule 4).
 */
export async function getSystemStatus(): Promise<Result<SystemStatus>> {
  return callControlPlane<SystemStatus>('/v1/query/getSystemStatus', {
    query: 'getSystemStatus',
    schemaVersion: '1',
    params: {},
  });
}
