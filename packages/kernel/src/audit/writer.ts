import type {
  AuditEventId,
  AuditEventInput,
  AuditKind,
  AuditRefs,
  AuditResult,
  AuditWriter,
  Clock,
  CorrelationId,
  DataOrigin,
  ErrorCode,
  IdGenerator,
  Instant,
  Principal,
  Sha256,
  StateRef,
  Surface,
  TenantId,
  Tx,
  Workspace,
  WorkspaceOperator,
} from '@procedureos/contracts';
import { principalRef } from '../context/principal-ref.js';
import { txClient, txContext, txTenant } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import {
  HASHED_AUDIT_COLUMNS,
  OPTIONAL_HASHED_AUDIT_COLUMNS,
  auditEventHash,
} from './event-hash.js';
import type { AuditPayloadRegistry, AuditPayloadRejection } from './payload-registry.js';

export type AuditWriterOptions = {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly payloads: AuditPayloadRegistry;
  /** Local, dev and test: a rejected payload throws. Otherwise it is omitted and reported. */
  readonly strictPayloads: boolean;
  /** Counts `pos_audit_payload_rejected_total{reason}` for omitted payloads. */
  readonly onPayloadRejected?: (action: string, reason: AuditPayloadRejection) => void;
  /** SYSTEM events of platform tasks without a tenant are logged here instead of written. */
  readonly onPlatformEvent?: (action: string) => void;
};

/** Fields shared by every row the kernel writes. */
type CommonInput = {
  readonly action: string;
  readonly result?: AuditResult;
  readonly errorCode?: ErrorCode;
  readonly aggregate?: { readonly type: string; readonly id: string; readonly revision?: number };
  readonly before?: StateRef | null;
  readonly after?: StateRef;
  readonly refs?: AuditRefs;
  readonly payload?: unknown;
  /** Default: the clock reading at append time. */
  readonly occurredAt?: Instant;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string;
};

export type AuthzRecord = {
  readonly evaluatedPrincipal: string;
  readonly policyVersionId: string;
  readonly viaDelegationId?: string;
  /** Reason codes only. */
  readonly reasons?: readonly string[];
};

/** The kernel's `COMMAND` row for a command that ran (`action` is the command name). */
export type CommandAuditInput = CommonInput & {
  readonly commandId?: string;
  readonly controlled?: boolean;
  readonly authz?: AuthzRecord;
  readonly requestHash?: Sha256;
};

/** The kernel's `REJECTION` row for a command refused after authentication. */
export type RejectionAuditInput = {
  readonly action: string;
  readonly commandId?: string;
  /** Pipeline stage that refused, `S2`–`S14`. */
  readonly stage: string;
  readonly errorCode: ErrorCode;
  /** `ERROR` for failures (defects, outages) rather than refusals; default `REJECTED`. */
  readonly result?: Exclude<AuditResult, 'SUCCEEDED'>;
  readonly requestHash?: Sha256;
  /** The command's target: its resource, or the first `expected` aggregate. */
  readonly aggregate?: { readonly type: string; readonly id: string };
  readonly fieldErrors?: readonly { readonly path: string; readonly code: string }[];
  /** An S9 refusal's decision (S02-AC-009); its reasons take precedence over `authzReasons`. */
  readonly authz?: AuthzRecord;
  readonly authzReasons?: readonly string[];
  readonly occurredAt?: Instant;
};

/** Options of {@link KernelAuditWriter.appendMany}. */
export type AppendManyOptions = {
  /** One instant for every row, e.g. the command's single `now`; default: the clock at append. */
  readonly occurredAt?: Instant;
};

/** `SYSTEM` (or ops `ADMIN`) rows written by kernel tasks (S02-DR-078). */
export type SystemAuditInput = CommonInput & {
  readonly kind?: 'SYSTEM' | 'ADMIN';
  /** Default: the transaction's tenant. Without either, the event is logged, not written. */
  readonly tenantId?: TenantId;
  readonly jobKey: string;
  readonly onBehalfOf?: string;
  readonly correlationId: CorrelationId;
  readonly causationId?: string;
};

type Row = Record<string, unknown>;
type Actor = {
  readonly principal: Principal;
  readonly surface: Surface | 'LIFECYCLE';
  readonly correlationId: CorrelationId;
  readonly causationId?: string | undefined;
  /** SAMPLE: the row is synthetic and names the real account operating the persona. */
  readonly workspace?: Workspace | undefined;
  readonly operator?: WorkspaceOperator | undefined;
};

const COLUMNS = [...HASHED_AUDIT_COLUMNS, ...OPTIONAL_HASHED_AUDIT_COLUMNS, 'event_hash'] as const;
const JSON_COLUMNS: ReadonlySet<string> = new Set([
  'before_ref',
  'after_ref',
  'subject_refs',
  'field_errors',
  'payload',
]);
/** Rows per INSERT; 39 parameters each stays well under PostgreSQL's 65 535. */
const CHUNK = 500;

function only(ids: readonly AuditEventId[]): AuditEventId {
  const [id] = ids;
  if (id === undefined)
    throw new KernelInvariantError('audit.insert_no_row', 'INSERT returned no row');
  return id;
}

/** The workspace fields of a transaction's context, when it has them. */
function workspaceOf(context: ReturnType<typeof txContext>): Pick<Actor, 'workspace' | 'operator'> {
  if (context === undefined || !('workspace' in context)) return {};
  return { workspace: context.workspace, operator: context.operator };
}

function principalColumns(principal: Principal): Row {
  return {
    principal_type: principal.type,
    principal_ref: principalRef(principal),
    on_behalf_of: principal.type === 'SYSTEM_JOB' ? (principal.onBehalfOf ?? null) : null,
    agent: principal.type === 'AGENT_ON_BEHALF_OF_USER' ? principal.agent : null,
    tool_key: principal.type === 'AGENT_ON_BEHALF_OF_USER' ? principal.toolKey : null,
  };
}

function commonColumns(input: CommonInput): Row {
  const subjects = input.refs?.subjects ?? [];
  if (subjects.length > 16) {
    throw new KernelInvariantError('audit.too_many_subjects', 'at most 16 subject refs');
  }
  return {
    action: input.action,
    result: input.result ?? 'SUCCEEDED',
    error_code: input.errorCode ?? null,
    aggregate_type: input.aggregate?.type ?? null,
    aggregate_id: input.aggregate?.id ?? null,
    aggregate_revision: input.aggregate?.revision ?? null,
    before_ref: input.before ?? null,
    after_ref: input.after ?? null,
    execution_id: input.refs?.executionId ?? null,
    procedure_id: input.refs?.procedureId ?? null,
    procedure_version_id: input.refs?.procedureVersionId ?? null,
    subject_refs: subjects.map(({ type, id }) => ({ type, id })),
    controlled: false,
    data_origin: input.dataOrigin ?? 'LIVE',
    namespace: input.namespace ?? null,
  };
}

/**
 * The audit writer (S02-DR-071–073): fills tenant, principal, surface and correlation from the
 * transaction, validates payloads against the registry, binds the `aud_` ULID to `occurred_at`
 * and stores `event_hash`. Rows are inserted in the caller's transaction.
 */
export class KernelAuditWriter implements AuditWriter {
  readonly #options: AuditWriterOptions;

  constructor(options: AuditWriterOptions) {
    this.#options = options;
  }

  /** The payload schemas this writer validates against; commands register theirs here. */
  get payloads(): AuditPayloadRegistry {
    return this.#options.payloads;
  }

  /** Module port: `TRANSITION`, `SYSTEM`, `ADMIN`, `READ` and `SECURITY` rows. */
  async append(tx: Tx, input: AuditEventInput): Promise<AuditEventId> {
    return only(await this.appendMany(tx, [input]));
  }

  /** Several module rows in one statement (S13 evidence batches). */
  async appendMany(
    tx: Tx,
    inputs: readonly AuditEventInput[],
    options: AppendManyOptions = {},
  ): Promise<AuditEventId[]> {
    const actor = this.#actor(tx);
    const tenantId = txTenant(tx);
    for (const input of inputs) {
      if ((input.kind as AuditKind) === 'COMMAND' || (input.kind as AuditKind) === 'REJECTION') {
        throw new KernelInvariantError('audit.kernel_kind', `${input.kind} rows are kernel-only`);
      }
    }
    const { occurredAt } = options;
    return this.#insert(
      tx,
      inputs.map((input) =>
        this.#row(
          tenantId,
          input.kind,
          actor,
          occurredAt === undefined ? input : { ...input, occurredAt },
          {},
        ),
      ),
    );
  }

  /** Kernel-internal: the `COMMAND` row (S02-DR-079 for controlled commands). */
  async appendCommand(tx: Tx, input: CommandAuditInput): Promise<AuditEventId> {
    if (input.controlled === true && input.authz === undefined) {
      throw new KernelInvariantError(
        'audit.controlled_without_authz',
        `controlled command ${input.action} has no authorization record`,
      );
    }
    const extra: Row = {
      command: input.action,
      command_id: input.commandId ?? null,
      controlled: input.controlled ?? false,
      evaluated_principal: input.authz?.evaluatedPrincipal ?? null,
      authz_policy_version_id: input.authz?.policyVersionId ?? null,
      via_delegation_id: input.authz?.viaDelegationId ?? null,
      authz_reasons: input.authz?.reasons ?? null,
      request_hash: input.requestHash ?? null,
    };
    const row = this.#row(txTenant(tx), 'COMMAND', this.#actor(tx), input, extra);
    return only(await this.#insert(tx, [row]));
  }

  /** Kernel-internal: the `REJECTION` row for a refused command. */
  async appendRejection(tx: Tx, input: RejectionAuditInput): Promise<AuditEventId> {
    const extra: Row = {
      command: input.action,
      command_id: input.commandId ?? null,
      rejection_stage: input.stage,
      request_hash: input.requestHash ?? null,
      field_errors: input.fieldErrors?.map(({ path, code }) => ({ path, code })) ?? null,
      evaluated_principal: input.authz?.evaluatedPrincipal ?? null,
      authz_policy_version_id: input.authz?.policyVersionId ?? null,
      via_delegation_id: input.authz?.viaDelegationId ?? null,
      authz_reasons: input.authz?.reasons ?? input.authzReasons ?? null,
    };
    const common: CommonInput = {
      action: input.action,
      result: input.result ?? 'REJECTED',
      errorCode: input.errorCode,
      ...(input.aggregate === undefined
        ? {}
        : { aggregate: { type: input.aggregate.type, id: input.aggregate.id } }),
      ...(input.occurredAt === undefined ? {} : { occurredAt: input.occurredAt }),
    };
    const row = this.#row(txTenant(tx), 'REJECTION', this.#actor(tx), common, extra);
    return only(await this.#insert(tx, [row]));
  }

  /**
   * Kernel-internal: `SYSTEM`/`ADMIN` rows from kernel tasks, on tenant or kernel transactions.
   * Returns `null` (and reports `onPlatformEvent`) when there is no tenant to write it for.
   */
  async appendSystem(tx: Tx, input: SystemAuditInput): Promise<AuditEventId | null> {
    const tenantId = input.tenantId ?? (txContext(tx) === undefined ? undefined : txTenant(tx));
    if (tenantId === undefined) {
      this.#options.onPlatformEvent?.(input.action);
      return null;
    }
    const actor: Actor = {
      principal: {
        type: 'SYSTEM_JOB',
        jobKey: input.jobKey,
        ...(input.onBehalfOf === undefined ? {} : { onBehalfOf: input.onBehalfOf }),
      },
      surface: 'WORKER',
      correlationId: input.correlationId,
      causationId: input.causationId,
      ...workspaceOf(txContext(tx)),
    };
    const row = this.#row(tenantId, input.kind ?? 'SYSTEM', actor, input, {});
    const [id] = await this.#insert(tx, [row]);
    return id ?? null;
  }

  #actor(tx: Tx): Actor {
    const context = txContext(tx);
    if (context === undefined) {
      throw new KernelInvariantError('audit.no_context', 'audit rows need a request transaction');
    }
    return context;
  }

  #row(tenantId: string, kind: AuditKind, actor: Actor, input: CommonInput, extra: Row): Row {
    const occurredAt = input.occurredAt ?? this.#options.clock.now();
    const row: Row = {
      id: this.#options.ids.nextAt('aud', occurredAt),
      tenant_id: tenantId,
      occurred_at: occurredAt,
      kind,
      ...principalColumns(actor.principal),
      surface: actor.surface,
      correlation_id: actor.correlationId,
      causation_id: actor.causationId ?? null,
      ...commonColumns(input),
      ...this.#payload(input.action, input.payload),
      ...extra,
    };
    if (actor.workspace === 'SAMPLE') {
      // A sample tenant holds no live data; the operator is the account acting as the persona.
      if (row['data_origin'] === 'LIVE') row['data_origin'] = 'SYNTHETIC';
      row['operator_ref'] = actor.operator?.accountId ?? null;
    }
    row['event_hash'] = auditEventHash(row);
    return row;
  }

  #payload(action: string, payload: unknown): Row {
    if (payload === undefined) return { payload: null, payload_schema: null };
    const check = this.#options.payloads.check(action, payload);
    if (check.ok) return { payload: check.payload, payload_schema: check.schema };
    if (this.#options.strictPayloads) {
      throw new KernelInvariantError(
        'audit.payload_rejected',
        `audit payload for ${action} rejected: ${check.reason}`,
      );
    }
    this.#options.onPayloadRejected?.(action, check.reason);
    return { payload: null, payload_schema: null };
  }

  async #insert(tx: Tx, rows: readonly Row[]): Promise<AuditEventId[]> {
    const ids: AuditEventId[] = [];
    for (let start = 0; start < rows.length; start += CHUNK) {
      const chunk = rows.slice(start, start + CHUNK);
      const params: unknown[] = [];
      const tuples = chunk.map((row) => {
        const placeholders = COLUMNS.map((column) => {
          const value = row[column] ?? null;
          params.push(JSON_COLUMNS.has(column) && value !== null ? JSON.stringify(value) : value);
          return `$${String(params.length)}`;
        });
        return `(${placeholders.join(', ')})`;
      });
      const result = await txClient(tx).query<{ id: AuditEventId }>(
        `INSERT INTO kernel.audit_events (${COLUMNS.join(', ')}) VALUES ${tuples.join(', ')} RETURNING id`,
        params,
      );
      ids.push(...result.rows.map((r) => r.id));
    }
    return ids;
  }
}
