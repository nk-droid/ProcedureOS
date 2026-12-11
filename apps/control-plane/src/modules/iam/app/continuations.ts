import { MAX_PAGE_LIMIT } from '@procedureos/contracts';
import type { AuditReader, ContinuationRef, PermissionKey, Tx } from '@procedureos/contracts';
import { isAuthenticatedOnly } from '@procedureos/kernel';
import type { CommandRegistry } from '@procedureos/kernel';
import type { ContinuationEvidence } from '../domain/evaluator/principal-gate.js';

export type ContinuationSourceOptions = {
  /** S02's audit reader (IF-07), read in the caller's transaction. */
  readonly audit: Pick<AuditReader, 'query'>;
  /** The sealed command registry: the permission each command declares. */
  readonly commands: Pick<CommandRegistry, 'get'>;
};

/** Pages of a correlation's command events read while looking for the originating one. */
export const MAX_CONTINUATION_PAGES = 5;

/**
 * Finds the user command a job's continuation names (S03 design §5.3, S03-DR-044): its `COMMAND`
 * audit event, read through the audit reader in the tenant's transaction by correlation, and the
 * permission its registered definition declares. The pure principal gate decides whether that
 * authorizes the job.
 */
export class ContinuationSource {
  readonly #options: ContinuationSourceOptions;

  constructor(options: ContinuationSourceOptions) {
    this.#options = options;
  }

  async evidence(tx: Tx, ref: ContinuationRef): Promise<ContinuationEvidence> {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_CONTINUATION_PAGES; page += 1) {
      const events = await this.#options.audit.query(
        tx,
        { correlationId: ref.correlationId, kinds: ['COMMAND'] },
        { limit: MAX_PAGE_LIMIT, ...(cursor === undefined ? {} : { cursor }) },
      );
      const origin = events.items.find((event) => event.id === ref.auditEventId);
      if (origin !== undefined) {
        return { ref, origin, originPermission: this.#permissionOf(origin.command) };
      }
      if (events.nextCursor === undefined) break;
      cursor = events.nextCursor;
    }
    return { ref, origin: null, originPermission: null };
  }

  #permissionOf(command: string | null): PermissionKey | null {
    const definition = command === null ? undefined : this.#options.commands.get(command);
    if (definition === undefined || isAuthenticatedOnly(definition.permission)) return null;
    return definition.permission;
  }
}
