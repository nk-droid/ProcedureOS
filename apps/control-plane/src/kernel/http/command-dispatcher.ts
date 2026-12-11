import { KernelInvariantError } from '@procedureos/kernel';
import type { CommandBus, CommandRegistry } from '@procedureos/kernel';
import type { RouteDispatcher } from './dispatch.js';

/** Marks a stored response answered again for a repeated idempotency key (S02-DR-042). */
export const IDEMPOTENT_REPLAY_HEADER = 'x-pos-idempotent-replay';

export type CommandDispatcherOptions = {
  readonly registry: Pick<CommandRegistry, 'get'>;
  readonly bus: Pick<CommandBus, 'execute'>;
  /**
   * Called with the names of client-supplied identity fields the bus discarded, for
   * `pos_security_client_identity_field_ignored_total{field}` (S03-DR-003).
   */
  readonly onIdentityFieldsIgnored?: (fields: readonly string[]) => void;
};

/** `payload.accountId` → `accountId`: the counter label stays within the identity field names. */
const fieldName = (path: string): string => path.slice(path.lastIndexOf('.') + 1);

/**
 * `POST /v1/cmd/{commandName}` served by the command bus (S02 design §4.1, §5.3). Commands always
 * need a tenant. Every name reaches the bus, so an unregistered one is refused at S3 and recorded
 * as an `unknown` rejection (S02-DR-026) with the same `NOT_FOUND` answer. Rejections propagate
 * to the server's error handler, which renders the error envelope.
 */
export function commandDispatcher(options: CommandDispatcherOptions): RouteDispatcher {
  const { registry, bus, onIdentityFieldsIgnored } = options;
  return {
    describe(name) {
      const limit = registry.get(name)?.maxBodyBytes;
      return { tenantBinding: 'REQUIRED', ...(limit === undefined ? {} : { maxBodyBytes: limit }) };
    },

    async dispatch({ name, built, body, correlationId, signal, log }) {
      if (!built.bound) {
        throw new KernelInvariantError('http.command_unbound', 'commands need a bound tenant');
      }
      const response = await bus.execute({
        routeName: name,
        body,
        ctx: built.context,
        signal,
        onIdentityFieldsStripped: (fields) => {
          log.warn({ correlationId, fields }, 'security.client_identity_field');
          onIdentityFieldsIgnored?.(fields.map(fieldName));
        },
      });
      return {
        status: response.status,
        body: response.body,
        ...(response.replayed ? { headers: { [IDEMPOTENT_REPLAY_HEADER]: 'true' } } : {}),
      };
    },
  };
}
