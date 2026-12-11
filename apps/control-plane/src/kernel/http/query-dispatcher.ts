import type { QueryBus, QueryRegistry } from '@procedureos/kernel';
import type { RouteDispatcher } from './dispatch.js';

export type QueryDispatcherOptions = {
  readonly registry: Pick<QueryRegistry, 'get'>;
  readonly bus: Pick<QueryBus, 'execute'>;
  /** Body limits for queries that need less than the 64 KiB query default. */
  readonly maxBodyBytes?: ReadonlyMap<string, number>;
  /**
   * Called with the names of client-supplied identity fields the bus ignored, for
   * `pos_security_client_identity_field_ignored_total{field}` (S03-DR-003).
   */
  readonly onIdentityFieldsIgnored?: (fields: readonly string[]) => void;
};

/** `params.accountId` → `accountId`: the counter label stays within the identity field names. */
const fieldName = (path: string): string => path.slice(path.lastIndexOf('.') + 1);

/**
 * `POST /v1/query/{queryName}` served by the query bus (S02 design §4.1, §5.6). An unbound
 * installation reaches only `OPTIONAL` queries: the route authenticates with the query's binding.
 * Rejections propagate to the server's error handler, which renders the error envelope.
 */
export function queryDispatcher(options: QueryDispatcherOptions): RouteDispatcher {
  const { registry, bus, maxBodyBytes, onIdentityFieldsIgnored } = options;
  return {
    describe(name) {
      const definition = registry.get(name);
      if (definition === undefined) return undefined;
      const limit = maxBodyBytes?.get(name);
      return {
        tenantBinding: definition.tenantBinding,
        ...(limit === undefined ? {} : { maxBodyBytes: limit }),
      };
    },

    async dispatch({ name, built, body, correlationId, log }) {
      const ctx = built.bound ? built.context : { ...built.context, tenantId: null };
      const result = await bus.execute({
        routeName: name,
        body,
        ctx,
        onIdentityFieldsStripped: (fields) => {
          log.warn({ correlationId, fields }, 'security.client_identity_field');
          onIdentityFieldsIgnored?.(fields.map(fieldName));
        },
      });
      return { status: 200, body: result };
    },
  };
}
