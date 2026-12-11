import { DEFAULT_PAGE_LIMIT, QueryEnvelope } from '@procedureos/contracts';
import type {
  AuditEventInput,
  AuditWriter,
  AuthorizationService,
  Clock,
  Instant,
  Ok,
  Page,
  PageRequest,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { z } from 'zod';
import { mapPgError, toKernelError } from '../db/pg-errors.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';
import { EMPTY_FLAG_SNAPSHOT } from '../flags/snapshot.js';
import type { FlagReader } from '../flags/snapshot.js';
import type { ResolvedResource } from '../pipeline/definition-checks.js';
import { fieldError, fieldErrorsFromZod } from '../pipeline/field-errors.js';
import { stripClientIdentityFields } from '../pipeline/identity-fields.js';
import { StageRejection, validationFailed } from '../pipeline/rejection.js';
import { checkPrincipalPolicy } from '../pipeline/stages/s05-principal.js';
import { gateFlag } from '../pipeline/stages/s06-flag.js';
import { resolveResource } from '../pipeline/stages/s08-resource.js';
import { authorizeCommand } from '../pipeline/stages/s09-authorize.js';
import { CursorError } from './cursor.js';
import type { CursorBinding, CursorCodec, CursorValue } from './cursor.js';
import type { ListPage, OptionalTenantContext, QueryContext } from './define-query.js';
import type { AnyQueryDefinition, QueryRegistry } from './registry.js';

export type QueryBusOptions = {
  readonly registry: Pick<QueryRegistry, 'get'>;
  readonly db: Pick<Database, 'withReadTx' | 'withTenantTx'>;
  readonly flags: FlagReader;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly cursors: CursorCodec;
  readonly audit: Pick<AuditWriter, 'append'>;
  readonly clock: Clock;
  readonly authorizeTimeoutMs?: number;
  /** Counts `pos_kernel_invariant_violations_total{invariant}`; `security` also logs it. */
  readonly onInvariant?: (invariant: string, security: boolean) => void;
};

export type QueryRequest = {
  /** The query name from the route (`/v1/query/:name`). */
  readonly routeName: string;
  /** The parsed JSON body; S0 already enforced size and structure limits. */
  readonly body: unknown;
  /** `tenantId: null` for an unbound installation, which reaches `OPTIONAL` queries only. */
  readonly ctx: TrustedContext | OptionalTenantContext;
  /** Called with the paths of client-supplied identity fields S3 discarded (a security signal). */
  readonly onIdentityFieldsStripped?: (paths: readonly string[]) => void;
};

/** GET queries take no page. */
const NO_PAGE: ListPage = Object.freeze({
  limit: 0,
  fetch: 0,
  after: null,
  sort: Object.freeze({ keys: Object.freeze([]), direction: 'asc' }),
});

const isCursorValue = (value: unknown): value is CursorValue =>
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

const isBound = (ctx: TrustedContext | OptionalTenantContext): ctx is TrustedContext =>
  ctx.tenantId !== null;

/** The handler context of an `OPTIONAL`-binding query, which runs without a transaction. */
function optionalQueryContext(trusted: OptionalTenantContext, now: Instant) {
  return {
    trusted,
    now,
    flags: EMPTY_FLAG_SNAPSHOT,
    get tx(): Tx {
      throw new KernelInvariantError('query.no_tx', 'OPTIONAL-binding queries have no transaction');
    },
  } satisfies QueryContext<'OPTIONAL'>;
}

/**
 * Read paths (S02-DR-034–038, design §5.6): S3–S6 as for commands, then a READ ONLY transaction
 * with the tenant bound, S8 resource, S9 authorization and the handler. LIST results are paged by
 * keyset with signed cursors; `auditRead` queries append one `READ` row in a separate transaction
 * once the read succeeded. Throws {@link StageRejection} or {@link KernelError}; database defects
 * such as a write attempt (`25006`) become `INTERNAL_ERROR` and are reported to `onInvariant`.
 */
export class QueryBus {
  readonly #options: QueryBusOptions;

  constructor(options: QueryBusOptions) {
    this.#options = options;
  }

  async execute(request: QueryRequest): Promise<Ok<unknown>> {
    try {
      return await this.#execute(request);
    } catch (error) {
      throw this.#classify(error);
    }
  }

  async #execute(request: QueryRequest): Promise<Ok<unknown>> {
    const { routeName, body, ctx } = request;
    const definition = this.#options.registry.get(routeName);
    if (definition === undefined) {
      throw new StageRejection('S3', 'NOT_FOUND', { reason: 'UNKNOWN_QUERY' });
    }
    const { envelope: candidate, stripped } = stripClientIdentityFields(body, {
      bodyKey: 'params',
      allowList: definition.identityFieldAllowList,
    });
    if (stripped.length > 0) request.onIdentityFieldsStripped?.(stripped);
    const parsed = QueryEnvelope.safeParse(candidate);
    if (!parsed.success) {
      throw validationFailed('S3', fieldErrorsFromZod(parsed.error.issues, candidate));
    }
    const envelope = parsed.data;
    if (envelope.query !== definition.name) {
      throw validationFailed('S3', [fieldError(['query'], 'COMMAND_MISMATCH')]);
    }
    if (definition.kind === 'GET' && envelope.page !== undefined) {
      throw validationFailed('S3', [fieldError(['page'], 'UNRECOGNIZED_KEY')]);
    }

    const params = definition.params.safeParse(envelope.params);
    if (!params.success) {
      throw validationFailed(
        'S4',
        fieldErrorsFromZod(params.error.issues, envelope.params, ['params']),
      );
    }

    if (definition.tenantBinding === 'OPTIONAL') {
      checkPrincipalPolicy(definition, ctx);
      const context = optionalQueryContext(ctx, this.#options.clock.now());
      const output: unknown = await definition.handler(context, params.data, NO_PAGE);
      const result = this.#checked(definition, definition.result, output);
      return { ok: true, result, correlationId: ctx.correlationId };
    }
    // The HTTP layer authenticates with the query's binding, so an unbound caller never gets here.
    if (!isBound(ctx)) {
      throw new KernelInvariantError('query.unbound_context', `${definition.name} needs a tenant`);
    }

    const binding: CursorBinding = { query: definition.name, ctx, params: envelope.params };
    const page =
      definition.kind === 'LIST' ? this.#page(definition, envelope.page, binding) : NO_PAGE;

    checkPrincipalPolicy(definition, ctx);
    const flags = await gateFlag(definition, ctx, this.#options.flags);
    const now = this.#options.clock.now();

    const { output, resource } = await this.#options.db.withReadTx(
      ctx,
      async (tx) => {
        const target = await resolveResource(definition, tx, params.data, ctx);
        await authorizeCommand({
          definition,
          ctx,
          resource: target,
          authz: this.#options.authz,
          tx,
          ...(this.#options.authorizeTimeoutMs === undefined
            ? {}
            : { timeoutMs: this.#options.authorizeTimeoutMs }),
        });
        const out: unknown = await definition.handler(
          { trusted: ctx, tx, now, flags },
          params.data,
          page,
        );
        return { output: out, resource: target };
      },
      { timeoutMs: definition.timeoutMs },
    );

    const result =
      definition.kind === 'LIST'
        ? this.#listResult(definition, output, page, binding)
        : this.#checked(definition, definition.result, output);
    if (definition.auditRead) await this.#auditRead(ctx, definition, resource);
    return { ok: true, result, correlationId: ctx.correlationId };
  }

  #page(
    definition: AnyQueryDefinition,
    request: PageRequest | undefined,
    binding: CursorBinding,
  ): ListPage {
    const sort = definition.sort ?? NO_PAGE.sort;
    const limit = request?.limit ?? DEFAULT_PAGE_LIMIT;
    let after: readonly CursorValue[] | null = null;
    if (request?.cursor !== undefined) {
      try {
        after = this.#options.cursors.decode(request.cursor, binding);
      } catch (error) {
        if (!(error instanceof CursorError)) throw error;
        throw validationFailed('S4', [fieldError(['page', 'cursor'], error.problem)]);
      }
      if (after.length !== sort.keys.length + 1) {
        throw validationFailed('S4', [fieldError(['page', 'cursor'], 'CURSOR_INVALID')]);
      }
    }
    return { limit, fetch: limit + 1, after, sort };
  }

  #listResult(
    definition: AnyQueryDefinition,
    output: unknown,
    page: ListPage,
    binding: CursorBinding,
  ): Page<unknown> {
    if (!Array.isArray(output) || output.length > page.fetch) {
      throw new KernelInvariantError(
        'query.invalid_page',
        `${definition.name} must return at most ${String(page.fetch)} items`,
      );
    }
    const items = output
      .slice(0, page.limit)
      .map((item: unknown) => this.#checked(definition, definition.result, item));
    const last = items.at(-1);
    if (output.length <= page.limit || last === undefined) return { items };
    const key = definition.cursorKey(last);
    if (key.length !== page.sort.keys.length + 1 || !key.every(isCursorValue)) {
      throw new KernelInvariantError(
        'query.invalid_cursor_key',
        `${definition.name} cursor key must be its sort values then id`,
      );
    }
    return { items, nextCursor: this.#options.cursors.encode(binding, key) };
  }

  #checked(definition: AnyQueryDefinition, schema: z.ZodType, value: unknown): unknown {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new KernelInvariantError(
        'query.invalid_result',
        `${definition.name} returned a result outside its schema`,
      );
    }
    return parsed.data;
  }

  async #auditRead(
    ctx: TrustedContext,
    definition: AnyQueryDefinition,
    resource: ResolvedResource | undefined,
  ): Promise<void> {
    const ref = resource?.ref;
    const input: AuditEventInput = {
      kind: 'READ',
      action: definition.name,
      ...(ref === undefined || ref.kind === 'TENANT'
        ? {}
        : { aggregate: { type: ref.kind.toLowerCase(), id: ref.id } }),
    };
    await this.#options.db.withTenantTx(ctx, {}, (tx) => this.#options.audit.append(tx, input));
  }

  #classify(error: unknown): unknown {
    if (error instanceof StageRejection || error instanceof KernelError) return error;
    const mapped = mapPgError(error);
    if (mapped.invariant !== undefined) {
      this.#options.onInvariant?.(mapped.invariant, mapped.security);
    }
    return toKernelError(error);
  }
}
