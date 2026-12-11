import type { AuditWriter, AuthorizationService, Clock } from '@procedureos/contracts';
import { CursorCodec, QueryBus, QueryRegistry } from '@procedureos/kernel';
import type { CursorKey, Database, FlagReader, Secret } from '@procedureos/kernel';
import { queryDispatcher } from '../kernel/http/query-dispatcher.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';
import {
  GET_SYSTEM_STATUS_MAX_BODY_BYTES,
  getSystemStatusQuery,
} from '../kernel/queries/get-system-status.js';
import type { SystemInfo } from '../kernel/queries/get-system-status.js';

export type QueryCompositionDeps = {
  readonly info: SystemInfo;
  readonly db: Pick<Database, 'withReadTx' | 'withTenantTx'>;
  readonly flags: FlagReader;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly audit: Pick<AuditWriter, 'append'>;
  readonly cursorKeys: Secret<readonly CursorKey[]>;
  readonly clock: Clock;
  readonly onInvariant: (invariant: string, security: boolean) => void;
  readonly onIdentityFieldsIgnored?: (fields: readonly string[]) => void;
};

/**
 * The queries the `api` role serves (S02-DR-034): kernel diagnostics now, module queries as their
 * slices land. The registry is sealed before the server starts.
 */
export function composeQueries(deps: QueryCompositionDeps): RouteDispatcher {
  const registry = new QueryRegistry().registerKernel(getSystemStatusQuery(deps.info)).seal();
  const bus = new QueryBus({
    registry,
    db: deps.db,
    flags: deps.flags,
    authz: deps.authz,
    cursors: new CursorCodec(deps.cursorKeys, deps.clock),
    audit: deps.audit,
    clock: deps.clock,
    onInvariant: deps.onInvariant,
  });
  return queryDispatcher({
    registry,
    bus,
    maxBodyBytes: new Map([['getSystemStatus', GET_SYSTEM_STATUS_MAX_BODY_BYTES]]),
    ...(deps.onIdentityFieldsIgnored === undefined
      ? {}
      : { onIdentityFieldsIgnored: deps.onIdentityFieldsIgnored }),
  });
}
