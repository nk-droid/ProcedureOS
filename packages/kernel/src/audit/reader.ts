import {
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  formatInstant,
  parseInstant,
} from '@procedureos/contracts';
import type {
  AgentKind,
  AuditCoverage,
  AuditEventId,
  AuditEventView,
  AuditFilter,
  AuditKind,
  AuditObjectRef,
  AuditPage,
  AuditReader,
  AuditResult,
  CorrelationId,
  DataOrigin,
  ErrorCode,
  PageRequest,
  PrefixedId,
  PrincipalType,
  Sha256,
  StateRef,
  Surface,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { txClient, txContext, txTenant } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { fieldError } from '../pipeline/field-errors.js';
import { validationFailed } from '../pipeline/rejection.js';
import { CursorError } from '../query/cursor.js';
import type { CursorBinding, CursorCodec, CursorValue } from '../query/cursor.js';
import type { ListPage } from '../query/define-query.js';
import { keysetSql } from '../query/keyset.js';
import { HASHED_AUDIT_COLUMNS, OPTIONAL_HASHED_AUDIT_COLUMNS } from './event-hash.js';

export type AuditReaderOptions = {
  /** Signs and checks page cursors (S02-DR-036). */
  readonly cursors: CursorCodec;
};

/** At most this many values in one list filter. */
export const MAX_AUDIT_FILTER_VALUES = 50;

/** The `AuditReader` methods; each binds its cursors to its own name. */
export type AuditReadMethod = 'byAggregate' | 'byCorrelation' | 'byExecution' | 'query';

/** One statement of {@link auditReadSql}. */
export type AuditReadSql = { readonly text: string; readonly params: readonly unknown[] };

type AuditRow = {
  readonly id: string;
  readonly seq: string;
  readonly tenant_id: string;
  readonly occurred_at: Date;
  readonly recorded_at: Date;
  readonly kind: string;
  readonly action: string;
  readonly result: string;
  readonly error_code: string | null;
  readonly rejection_stage: string | null;
  readonly principal_type: string;
  readonly principal_ref: string;
  readonly on_behalf_of: string | null;
  readonly agent: string | null;
  readonly tool_key: string | null;
  readonly surface: string;
  readonly controlled: boolean;
  readonly evaluated_principal: string | null;
  readonly authz_policy_version_id: string | null;
  readonly via_delegation_id: string | null;
  readonly authz_reasons: string[] | null;
  readonly command: string | null;
  readonly command_id: string | null;
  readonly aggregate_type: string | null;
  readonly aggregate_id: string | null;
  readonly aggregate_revision: string | null;
  readonly before_ref: StateRef | null;
  readonly after_ref: StateRef | null;
  readonly execution_id: string | null;
  readonly procedure_id: string | null;
  readonly procedure_version_id: string | null;
  readonly subject_refs: AuditObjectRef[];
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly request_hash: string | null;
  readonly field_errors: { path: string; code: string }[] | null;
  readonly payload: unknown;
  readonly payload_schema: string | null;
  readonly data_origin: string;
  readonly namespace: string | null;
  readonly operator_ref: string | null;
  readonly event_hash: string;
  /** `occurred_at` to the microsecond, for cursors. */
  readonly occurred_key: string;
};

const COLUMNS = [
  'seq',
  'recorded_at',
  'event_hash',
  ...HASHED_AUDIT_COLUMNS,
  ...OPTIONAL_HASHED_AUDIT_COLUMNS,
] as const;

/** Events are ordered by `occurred_at`, then `seq` (unique) as the tiebreaker. */
const SORT = { keys: ['occurredAt'], direction: 'asc' } as const;
const KEY_COLUMNS = ['occurred_at', 'seq'] as const;
const OCCURRED_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const SEQ = /^[1-9]\d{0,18}$/;

/** Equality filters: filter key, then column. */
const SCALAR_FILTERS = [
  ['correlationId', 'correlation_id'],
  ['executionId', 'execution_id'],
  ['procedureId', 'procedure_id'],
  ['procedureVersionId', 'procedure_version_id'],
  ['principalRef', 'principal_ref'],
] as const;

/** Any-of filters: filter key, then column. */
const LIST_FILTERS = [
  ['actions', 'action'],
  ['kinds', 'kind'],
  ['results', 'result'],
  ['errorCodes', 'error_code'],
] as const;

const SCALAR_KEYS: ReadonlySet<string> = new Set(SCALAR_FILTERS.map(([key]) => key));
const LIST_KEYS: ReadonlySet<string> = new Set(LIST_FILTERS.map(([key]) => key));

function badFilter(message: string): KernelInvariantError {
  return new KernelInvariantError('audit.reader_filter', message);
}

function checkText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw badFilter(`${name} must be a string of 1 to 256 characters`);
  }
  return value;
}

function checkRef(value: unknown, name: string): AuditObjectRef {
  if (typeof value !== 'object' || value === null) throw badFilter(`${name} must be {type, id}`);
  const { type, id } = value as Record<string, unknown>;
  return { type: checkText(type, `${name}.type`), id: checkText(id, `${name}.id`) };
}

/**
 * The filter as the reader uses it: known keys only, values checked. Callers validate client input
 * first, so a malformed filter is a defect ({@link KernelInvariantError}).
 */
function normalizeFilter(filter: AuditFilter): AuditFilter {
  const out: Record<string, unknown> = {};
  // Untyped callers may pass `undefined` for an absent filter.
  for (const [key, value] of Object.entries(filter as Readonly<Record<string, unknown>>)) {
    if (value === undefined) continue;
    if (key === 'aggregate' || key === 'subject') {
      out[key] = checkRef(value, key);
    } else if (key === 'occurredFrom' || key === 'occurredUntil') {
      if (typeof value !== 'string' || !parseInstant(value).ok) {
        throw badFilter(`${key} must be an instant`);
      }
      out[key] = value;
    } else if (LIST_KEYS.has(key)) {
      if (!Array.isArray(value) || value.length === 0 || value.length > MAX_AUDIT_FILTER_VALUES) {
        throw badFilter(`${key} needs 1 to ${String(MAX_AUDIT_FILTER_VALUES)} values`);
      }
      out[key] = [...new Set(value.map((v, i) => checkText(v, `${key}[${String(i)}]`)))];
    } else if (SCALAR_KEYS.has(key)) {
      out[key] = checkText(value, key);
    } else {
      throw badFilter(`unknown filter ${key}`);
    }
  }
  return out;
}

/**
 * The statement behind every read: the tenant predicate RLS also enforces, the filters, then the
 * keyset on `(occurred_at, seq)`. `after` is a decoded cursor key; `fetch` is the page size plus
 * one. Kernel-internal; exported for the `EXPLAIN` tests.
 */
export function auditReadSql(
  tenantId: TenantId,
  filter: AuditFilter,
  after: readonly CursorValue[] | null,
  fetch: number,
): AuditReadSql {
  const params: unknown[] = [tenantId];
  const param = (value: unknown) => {
    params.push(value);
    return `$${String(params.length)}`;
  };
  const where = ['tenant_id = $1'];
  if (filter.aggregate !== undefined) {
    where.push(`aggregate_type = ${param(filter.aggregate.type)}`);
    where.push(`aggregate_id = ${param(filter.aggregate.id)}`);
  }
  for (const [key, column] of SCALAR_FILTERS) {
    const value = filter[key];
    if (value !== undefined) where.push(`${column} = ${param(value)}`);
  }
  for (const [key, column] of LIST_FILTERS) {
    const values: readonly string[] | undefined = filter[key];
    if (values === undefined) continue;
    // One value stays an equality, so an index on the column can return rows in order.
    const [only] = values;
    where.push(
      values.length === 1 && only !== undefined
        ? `${column} = ${param(only)}`
        : `${column} = ANY(${param(values)}::text[])`,
    );
  }
  if (filter.occurredFrom !== undefined) {
    where.push(`occurred_at >= ${param(filter.occurredFrom)}::timestamptz`);
  }
  if (filter.occurredUntil !== undefined) {
    where.push(`occurred_at < ${param(filter.occurredUntil)}::timestamptz`);
  }
  if (filter.subject !== undefined) {
    // jsonb `@>` is not leakproof, so under RLS the GIN index on subject_refs cannot serve it: it
    // filters the rows the other predicates select. Callers should bound it (run, time range).
    where.push(`subject_refs @> ${param(JSON.stringify([filter.subject]))}::jsonb`);
  }
  const page: ListPage = { limit: fetch - 1, fetch, after, sort: SORT };
  const first = params.length + 1;
  const keyset = keysetSql(page, KEY_COLUMNS, first);
  if (keyset.where !== null) {
    params.push(...keyset.params);
    // The cursor's lower bound again as a plain range, so earlier partitions are pruned.
    where.push(`occurred_at >= $${String(first)}::timestamptz`, keyset.where);
  }
  const text =
    `SELECT ${COLUMNS.join(', ')}, ` +
    `to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_key ` +
    `FROM kernel.audit_events WHERE ${where.join(' AND ')} ` +
    `ORDER BY ${keyset.orderBy} LIMIT ${param(fetch)}`;
  return { text, params };
}

function toView(row: AuditRow): AuditEventView {
  return {
    id: row.id as AuditEventId,
    seq: row.seq,
    tenantId: row.tenant_id as TenantId,
    occurredAt: formatInstant(row.occurred_at),
    recordedAt: formatInstant(row.recorded_at),
    kind: row.kind as AuditKind,
    action: row.action,
    result: row.result as AuditResult,
    errorCode: row.error_code as ErrorCode | null,
    rejectionStage: row.rejection_stage,
    principal: {
      type: row.principal_type as PrincipalType,
      ref: row.principal_ref,
      onBehalfOf: row.on_behalf_of,
      agent: row.agent as AgentKind | null,
      toolKey: row.tool_key,
    },
    surface: row.surface as Surface,
    controlled: row.controlled,
    evaluatedPrincipal: row.evaluated_principal,
    authzPolicyVersionId: row.authz_policy_version_id,
    viaDelegationId: row.via_delegation_id,
    authzReasons: row.authz_reasons,
    command: row.command,
    commandId: row.command_id,
    aggregate:
      row.aggregate_type === null || row.aggregate_id === null
        ? null
        : {
            type: row.aggregate_type,
            id: row.aggregate_id,
            revision: row.aggregate_revision === null ? null : Number(row.aggregate_revision),
          },
    before: row.before_ref,
    after: row.after_ref,
    refs: {
      executionId: row.execution_id as PrefixedId<'run'> | null,
      procedureId: row.procedure_id as PrefixedId<'prc'> | null,
      procedureVersionId: row.procedure_version_id as PrefixedId<'pv'> | null,
      subjects: row.subject_refs.map(({ type, id }) => ({ type, id })),
    },
    correlationId: row.correlation_id as CorrelationId,
    causationId: row.causation_id,
    requestHash: row.request_hash as Sha256 | null,
    fieldErrors: row.field_errors?.map(({ path, code }) => ({ path, code })) ?? null,
    payload: row.payload,
    payloadSchema: row.payload_schema,
    dataOrigin: row.data_origin as DataOrigin,
    namespace: row.namespace,
    ...(row.operator_ref === null ? {} : { operatorRef: row.operator_ref }),
    eventHash: row.event_hash as Sha256,
  };
}

/**
 * The audit reader (S02-DR-074, IF-07): tenant-scoped reads of `kernel.audit_events` in
 * `(occurred_at, seq)` order, paged by keyset with signed cursors (S02-DR-035/036). It filters by
 * tenant only, never by permission (S12 does). A refused cursor is a `VALIDATION_FAILED` rejection
 * at `page.cursor`, as on the query bus.
 */
export class KernelAuditReader implements AuditReader {
  readonly #cursors: CursorCodec;

  constructor(options: AuditReaderOptions) {
    this.#cursors = options.cursors;
  }

  byAggregate(tx: Tx, aggregate: AuditObjectRef, page?: PageRequest): Promise<AuditPage> {
    return this.#read(tx, 'byAggregate', { aggregate }, page);
  }

  byCorrelation(tx: Tx, correlationId: CorrelationId, page?: PageRequest): Promise<AuditPage> {
    return this.#read(tx, 'byCorrelation', { correlationId }, page);
  }

  byExecution(tx: Tx, executionId: PrefixedId<'run'>, page?: PageRequest): Promise<AuditPage> {
    return this.#read(tx, 'byExecution', { executionId }, page);
  }

  query(tx: Tx, filter: AuditFilter, page?: PageRequest): Promise<AuditPage> {
    return this.#read(tx, 'query', filter, page);
  }

  async #read(
    tx: Tx,
    method: AuditReadMethod,
    filter: AuditFilter,
    request: PageRequest | undefined,
  ): Promise<AuditPage> {
    const tenantId = txTenant(tx);
    const context = txContext(tx);
    if (context === undefined) {
      throw new KernelInvariantError('audit.reader_no_context', 'audit reads need a request tx');
    }
    const normalized = normalizeFilter(filter);
    const binding: CursorBinding = {
      query: `kernel.audit.${method}`,
      ctx: { tenantId, principal: context.principal },
      params: normalized,
    };
    const limit = request?.limit ?? DEFAULT_PAGE_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
      throw new KernelInvariantError(
        'audit.reader_limit',
        `limit must be 1 to ${String(MAX_PAGE_LIMIT)}`,
      );
    }
    const after = request?.cursor === undefined ? null : this.#decode(request.cursor, binding);
    const { text, params } = auditReadSql(tenantId, normalized, after, limit + 1);
    const { rows } = await txClient(tx).query<AuditRow>(text, [...params]);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const coverage = this.#coverage(normalized);
    if (rows.length <= limit || last === undefined) {
      return { items: items.map(toView), coverage };
    }
    const nextCursor = this.#cursors.encode(binding, [last.occurred_key, last.seq]);
    return { items: items.map(toView), nextCursor, coverage };
  }

  #decode(cursor: string, binding: CursorBinding): readonly CursorValue[] {
    let key: readonly CursorValue[];
    try {
      key = this.#cursors.decode(cursor, binding);
    } catch (error) {
      if (!(error instanceof CursorError)) throw error;
      throw validationFailed('S4', [fieldError(['page', 'cursor'], error.problem)]);
    }
    const [occurred, seq] = key;
    if (
      key.length !== KEY_COLUMNS.length ||
      typeof occurred !== 'string' ||
      !OCCURRED_KEY.test(occurred) ||
      typeof seq !== 'string' ||
      !SEQ.test(seq)
    ) {
      throw validationFailed('S4', [fieldError(['page', 'cursor'], 'CURSOR_INVALID')]);
    }
    return key;
  }

  /**
   * Placeholder for R2 archival (S02-DR-150, T02-050): nothing is archived in R1, so the hot store
   * answers every range. Archival will set `archivedBefore` from `audit_archives` when the
   * filter's time range reaches an archived month.
   */
  #coverage(_filter: AuditFilter): AuditCoverage {
    return { archivedBefore: null };
  }
}
