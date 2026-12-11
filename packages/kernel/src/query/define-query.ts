import { OPERATION_NAME_PATTERN, PRINCIPAL_TYPES, SURFACES } from '@procedureos/contracts';
import type {
  Instant,
  PermissionKey,
  PrincipalType,
  Surface,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { z } from 'zod';
import { DEFAULT_STATEMENT_TIMEOUT_MS, MAX_STATEMENT_TIMEOUT_MS } from '../db/tx.js';
import { FLAG_KEY_PATTERN } from '../flags/snapshot.js';
import type { FlagSnapshot } from '../flags/snapshot.js';
import {
  checkIdentityAllowList,
  checkInteger,
  checkPermission,
  checkReadPermission,
  isAuthenticatedOnly,
  isStrictObject,
  uniqueSubset,
} from '../pipeline/definition-checks.js';
import type {
  CommandPermission,
  DefinitionFailure,
  ResolvedResource,
  StrictPayload,
} from '../pipeline/definition-checks.js';
import type { ClientIdentityField } from '../pipeline/identity-fields.js';
import type { CursorValue } from './cursor.js';

export const QUERY_KINDS = ['GET', 'LIST'] as const;
export type QueryKind = (typeof QUERY_KINDS)[number];

/** `OPTIONAL` is for kernel diagnostics that must answer unbound installations (PA-S02-17). */
export const TENANT_BINDINGS = ['REQUIRED', 'OPTIONAL'] as const;
export type TenantBinding = (typeof TENANT_BINDINGS)[number];

export const SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

/** Result-item fields a LIST query orders by; `id` is always appended as the tiebreaker. */
export type QuerySort = { readonly keys: readonly string[]; readonly direction: SortDirection };

const SORT_KEY_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;

/** One page of a LIST query (S02-DR-035). */
export type ListPage = {
  readonly limit: number;
  /** Rows to fetch: `limit + 1`, so the bus can tell whether another page exists. */
  readonly fetch: number;
  /** The sort-key tuple (declared keys, then `id`) to resume after; `null` on the first page. */
  readonly after: readonly CursorValue[] | null;
  readonly sort: QuerySort;
};

/**
 * The caller of a `tenantBinding: 'OPTIONAL'` query: `tenantId` is `null` when the installation is
 * not bound to a tenant (PA-S02-17).
 */
export type OptionalTenantContext = Omit<TrustedContext, 'tenantId'> & {
  readonly tenantId: TenantId | null;
};

/** The caller a query handler sees for a tenant binding. */
export type QueryCaller<B extends TenantBinding> = B extends 'OPTIONAL'
  ? OptionalTenantContext
  : TrustedContext;

/** What a query handler receives. Handlers read only; writes fail (S02-DR-038). */
export interface QueryContext<B extends TenantBinding = 'REQUIRED'> {
  readonly trusted: QueryCaller<B>;
  /** The READ ONLY transaction; reading it throws for `tenantBinding: 'OPTIONAL'` queries. */
  readonly tx: Tx;
  readonly now: Instant;
  readonly flags: FlagSnapshot;
}

/** GET handlers return the result; LIST handlers return up to `page.fetch` items. */
export type QueryOutput<K extends QueryKind, R> = K extends 'LIST' ? readonly R[] : R;

/** What a module declares (S02-DR-034); {@link defineQuery} validates it and applies defaults. */
export type QuerySpec<
  P extends StrictPayload,
  R,
  K extends QueryKind,
  B extends TenantBinding = 'REQUIRED',
> = {
  /** lowerCamel, unique; equals the contracts constant. */
  readonly name: string;
  readonly params: P;
  readonly kind: K;
  /** GET: the response; LIST: one item. */
  readonly result: z.ZodType<R>;
  readonly permission: CommandPermission;
  /** With it, a caller denied both permissions sees `NOT_FOUND` (IAM-009). */
  readonly readPermission?: PermissionKey;
  /** Default `['USER', 'AGENT_ON_BEHALF_OF_USER']`. */
  readonly allowedPrincipals?: readonly PrincipalType[];
  readonly allowedSurfaces?: readonly Surface[];
  /** Default `REQUIRED`. `OPTIONAL` queries are GET only and have no flag, resource or audit. */
  readonly tenantBinding?: B;
  /** LIST only, and required there. */
  readonly sort?: QuerySort;
  /** Appends one `READ` audit row after a successful read (S02-DR-038). */
  readonly auditRead?: boolean;
  readonly flag?: string;
  /** `statement_timeout`; default 5,000 ms, max 30,000. */
  readonly timeoutMs?: number;
  readonly identityFieldAllowList?: readonly ClientIdentityField[];
  /** S8, as for commands; `null` → `NOT_FOUND`. */
  resource?(tx: Tx, params: z.output<P>, ctx: TrustedContext): Promise<ResolvedResource | null>;
  /** LIST: the item's sort-key values then its `id`; default reads those fields from the item. */
  cursorKey?(item: R): readonly CursorValue[];
  handler(ctx: QueryContext<B>, params: z.output<P>, page: ListPage): Promise<QueryOutput<K, R>>;
};

/** A validated query: frozen, with defaults applied. */
export type QueryDefinition<
  P extends StrictPayload = StrictPayload,
  R = unknown,
  K extends QueryKind = QueryKind,
  B extends TenantBinding = TenantBinding,
> = {
  readonly name: string;
  readonly params: P;
  readonly kind: K;
  readonly result: z.ZodType<R>;
  readonly permission: CommandPermission;
  readonly readPermission: PermissionKey | undefined;
  readonly allowedPrincipals: readonly PrincipalType[];
  readonly allowedSurfaces: readonly Surface[] | undefined;
  readonly tenantBinding: B;
  readonly sort: QuerySort | undefined;
  readonly auditRead: boolean;
  readonly flag: string | undefined;
  readonly timeoutMs: number;
  readonly identityFieldAllowList: readonly ClientIdentityField[];
  /** Queries are never controlled decisions. */
  readonly controlled: false;
  resource?(tx: Tx, params: z.output<P>, ctx: TrustedContext): Promise<ResolvedResource | null>;
  cursorKey(item: R): readonly CursorValue[];
  handler(ctx: QueryContext<B>, params: z.output<P>, page: ListPage): Promise<QueryOutput<K, R>>;
};

export class QueryDefinitionError extends Error {
  readonly query: string;

  constructor(query: string, problem: string) {
    super(`query ${query}: ${problem}`);
    this.name = 'QueryDefinitionError';
    this.query = query;
  }
}

function checkSort(fail: DefinitionFailure, kind: QueryKind, sort: unknown): QuerySort | undefined {
  if (kind === 'GET') {
    if (sort !== undefined) throw fail('sort applies to LIST queries only');
    return undefined;
  }
  if (typeof sort !== 'object' || sort === null) throw fail('a LIST query needs sort');
  const { keys, direction } = sort as { keys?: unknown; direction?: unknown };
  if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) {
    throw fail('sort.keys must be field names');
  }
  const names = keys;
  if (names.some((k) => !SORT_KEY_PATTERN.test(k) || k === 'id')) {
    throw fail('sort.keys must be field names other than id');
  }
  if (new Set(names).size !== names.length) throw fail('sort.keys has duplicates');
  if (!(SORT_DIRECTIONS as readonly unknown[]).includes(direction)) {
    throw fail('sort.direction must be asc or desc');
  }
  return Object.freeze({ keys: Object.freeze([...names]), direction: direction as SortDirection });
}

/** Reads `sort.keys` then `id` from an item. */
function fieldCursorKey(sort: QuerySort): (item: unknown) => readonly CursorValue[] {
  const fields = [...sort.keys, 'id'];
  return (item) => {
    const record = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    return fields.map((field) => record[field] as CursorValue);
  };
}

/**
 * Declares a query once (S02-DR-034): params, result, permission and paging drive routing,
 * validation, authorization and OpenAPI. Throws {@link QueryDefinitionError}.
 */
export function defineQuery<
  P extends StrictPayload,
  R,
  K extends QueryKind,
  B extends TenantBinding = 'REQUIRED',
>(spec: QuerySpec<P, R, K, B>): QueryDefinition<P, R, K, B> {
  const name = spec.name;
  const fail: DefinitionFailure = (problem) => new QueryDefinitionError(name, problem);
  if (typeof name !== 'string' || !OPERATION_NAME_PATTERN.test(name)) {
    throw fail('name must be lowerCamel (2 to 64 characters)');
  }
  if (!isStrictObject(spec.params)) throw fail('params must be a strict object schema');
  if (!(spec.result instanceof z.ZodType)) throw fail('result must be a Zod schema');
  if (!(QUERY_KINDS as readonly unknown[]).includes(spec.kind))
    throw fail('kind must be GET or LIST');
  if (typeof spec.handler !== 'function') throw fail('handler must be a function');
  if (spec.resource !== undefined && typeof spec.resource !== 'function') {
    throw fail('resource must be a function');
  }
  if (spec.cursorKey !== undefined && typeof spec.cursorKey !== 'function') {
    throw fail('cursorKey must be a function');
  }

  const permission = checkPermission(fail, spec.permission);
  const readPermission = checkReadPermission(fail, spec.readPermission);
  const allowedPrincipals = uniqueSubset(
    fail,
    'allowedPrincipals',
    spec.allowedPrincipals ?? ['USER', 'AGENT_ON_BEHALF_OF_USER'],
    PRINCIPAL_TYPES,
  );
  const allowedSurfaces =
    spec.allowedSurfaces === undefined
      ? undefined
      : uniqueSubset(fail, 'allowedSurfaces', spec.allowedSurfaces, SURFACES);

  const tenantBinding = spec.tenantBinding ?? ('REQUIRED' as B);
  if (!(TENANT_BINDINGS as readonly unknown[]).includes(tenantBinding)) {
    throw fail('tenantBinding must be REQUIRED or OPTIONAL');
  }
  const auditRead = spec.auditRead === true;
  if (tenantBinding === 'OPTIONAL') {
    if (!isAuthenticatedOnly(permission))
      throw fail('an OPTIONAL binding needs AUTHENTICATED_ONLY');
    if (spec.kind !== 'GET') throw fail('an OPTIONAL binding is for GET queries only');
    if (spec.resource !== undefined || spec.flag !== undefined || auditRead) {
      throw fail('an OPTIONAL binding has no resource, flag or READ audit');
    }
  }

  const sort = checkSort(fail, spec.kind, spec.sort);
  const timeoutMs = spec.timeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  checkInteger(fail, 'timeoutMs', timeoutMs, 1, MAX_STATEMENT_TIMEOUT_MS);
  if (spec.flag !== undefined && !FLAG_KEY_PATTERN.test(spec.flag)) {
    throw fail('flag must be a flag key');
  }
  const identityFieldAllowList = checkIdentityAllowList(
    fail,
    spec.identityFieldAllowList ?? [],
    spec.params,
    'params',
  );

  const cursorKey =
    spec.cursorKey?.bind(spec) ?? (sort === undefined ? () => [] : fieldCursorKey(sort));
  return Object.freeze({
    name,
    params: spec.params,
    kind: spec.kind,
    result: spec.result,
    permission,
    readPermission,
    allowedPrincipals,
    allowedSurfaces,
    tenantBinding,
    sort,
    auditRead,
    flag: spec.flag,
    timeoutMs,
    identityFieldAllowList,
    controlled: false as const,
    ...(spec.resource === undefined ? {} : { resource: spec.resource.bind(spec) }),
    cursorKey,
    handler: spec.handler.bind(spec),
  });
}
