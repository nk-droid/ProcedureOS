import { formatInstant } from '@procedureos/contracts';
import type {
  BlockReason,
  ExecutionFacts,
  ExecutionPrincipalRef,
  ExecutionSummary,
  ExecutionView,
  ListExecutionsParams,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { RunId } from '@procedureos/runtime-core';
import type { RuntimeTables } from './schema.js';

const db = (tx: Tx) => moduleDb<RuntimeTables>(tx);

/** What `getExecution` adds to the run state: the issue link and the decision and checkpoint summaries. */
export type RunExtras = {
  readonly linkedIssueRef: ExecutionView['linkedIssueRef'];
  readonly currentDecision: ExecutionView['currentDecision'];
  readonly lastCheckpoint: ExecutionView['lastCheckpoint'];
  /** The context snapshot the current decision was evaluated over (not part of the view). */
  readonly snapshotId?: string;
  readonly scopeDimensions?: ExecutionView['scopeDimensions'];
};

type Decision = NonNullable<ExecutionView['currentDecision']>;
type Checkpoint = NonNullable<ExecutionView['lastCheckpoint']>;
type Summary = ExecutionSummary;

/** `(updatedAt, runId)` of the last item of the previous page. */
export type RunKeyset = readonly [updatedAt: string, runId: string];

/**
 * Who takes part in a run besides its initiator and requester (S03 design §4.4 `PARTICIPATING`):
 * S11's assignment holders and the eligible members of its open pools, and S12's evidence
 * reviewers. Composition binds it over the work, evidence and iam modules, so the runtime reads
 * none of their tables (S00 architecture §6 rule 1).
 */
export type RunParticipation = {
  /** The run's other participants. */
  participantsOf(tx: Tx, tenantId: TenantId, runId: string): Promise<readonly string[]>;
  /** The runs `accountId` takes part in as {@link participantsOf} counts it (initiator aside). */
  runIdsOf(tx: Tx, tenantId: TenantId, accountId: string): Promise<readonly string[]>;
};

/** The issue a run was started from, when its stored reference names one. */
function linkedIssueOf(stored: unknown): { readonly issueId: string } | undefined {
  const issueId = (stored as { issueId?: unknown } | null | undefined)?.issueId;
  return typeof issueId === 'string' ? { issueId } : undefined;
}

/** Which runs `listRuns` returns: the whole register, or the runs one account takes part in. */
export type RunVisibility =
  { readonly kind: 'ALL' } | { readonly kind: 'PARTICIPANT'; readonly accountId: string };

/**
 * Read models of the runtime queries (T10-025, S10 design §4.2). Reads run in the caller's
 * read-only tenant transaction, so RLS hides other tenants' rows (INV-01); every read also names
 * the tenant. Nothing here selects variable values or activating facts (no raw fact values).
 */
export class RuntimeQueryRepository {
  readonly #participation: RunParticipation | undefined;

  /** Without `participation` a run's participants are its initiator and requester only. */
  constructor(options: { readonly participation?: RunParticipation } = {}) {
    this.#participation = options.participation;
  }

  /**
   * S9 facts of a run as an `EXECUTION` resource, or `null` when the tenant has no such run. Its
   * participants are its initiator and requester, then whoever `participation` adds: assignees,
   * pool members and evidence reviewers. Procedure owners and per-procedure policies are S09's and
   * stay empty until its facts loader joins them.
   */
  async executionFacts(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionFacts | null> {
    const row = await db(tx)
      .selectFrom('execution_runs')
      .select([
        'id',
        'procedure_id',
        'procedure_version_id',
        'initiated_by',
        'requester_account_id',
      ])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .executeTakeFirst();
    if (row === undefined) return null;
    const initiator = (row.initiated_by as ExecutionPrincipalRef).accountId ?? '';
    const requester = row.requester_account_id ?? initiator;
    const others =
      this.#participation === undefined
        ? []
        : await this.#participation.participantsOf(tx, tenantId, row.id);
    return {
      runId: row.id,
      procedureId: row.procedure_id,
      versionId: row.procedure_version_id,
      requesterAccountId: requester,
      initiatorAccountId: initiator,
      ownerAccountIds: [],
      participantAccountIds: [...new Set([initiator, requester, ...others])].filter(
        (id) => id !== '',
      ),
      procedureOwnerAccountIds: [],
      policies: {},
    };
  }

  async runExists(tx: Tx, tenantId: TenantId, runId: string): Promise<boolean> {
    const row = await db(tx)
      .selectFrom('execution_runs')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .executeTakeFirst();
    return row !== undefined;
  }

  async runExtras(
    tx: Tx,
    tenantId: TenantId,
    runId: RunId,
    currentDecisionId: string | null,
  ): Promise<RunExtras> {
    const run = await db(tx)
      .selectFrom('execution_runs')
      .select('linked_issue_ref')
      .where('tenant_id', '=', tenantId)
      .where('id', '=', runId)
      .executeTakeFirst();
    const decision =
      currentDecisionId === null
        ? undefined
        : await db(tx)
            .selectFrom('decision_evaluations')
            .select([
              'id',
              'route',
              'matched_rule_ids',
              'permitted_dispositions',
              'evaluation_time',
              'snapshot_id',
            ])
            .where('tenant_id', '=', tenantId)
            .where('run_id', '=', runId)
            .where('id', '=', currentDecisionId)
            .executeTakeFirst();
    const checkpoint = await db(tx)
      .selectFrom('execution_checkpoints')
      .select([
        'id',
        'kind',
        'checked_at',
        'freshness_ok',
        'coverage_ok',
        'freshness_tolerance_seconds',
      ])
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runId)
      .orderBy('checked_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    return {
      linkedIssueRef: linkedIssueOf(run?.linked_issue_ref),
      ...(decision?.snapshot_id ? { snapshotId: decision.snapshot_id } : {}),
      currentDecision:
        decision === undefined
          ? undefined
          : {
              decisionId: decision.id as Decision['decisionId'],
              route: decision.route,
              matchedRuleIds: decision.matched_rule_ids,
              permittedDispositions:
                decision.permitted_dispositions as Decision['permittedDispositions'],
              evaluatedAt: formatInstant(decision.evaluation_time),
            },
      lastCheckpoint:
        checkpoint === undefined
          ? undefined
          : {
              checkpointId: checkpoint.id as Checkpoint['checkpointId'],
              kind: checkpoint.kind as Checkpoint['kind'],
              checkedAt: formatInstant(checkpoint.checked_at),
              freshnessOk: checkpoint.freshness_ok,
              coverageOk: checkpoint.coverage_ok,
              ...(checkpoint.freshness_tolerance_seconds === null
                ? {}
                : { toleranceSeconds: checkpoint.freshness_tolerance_seconds }),
            },
    };
  }

  /**
   * Runs by `(updatedAt DESC, runId DESC)` after `after`, at most `limit`. `updated_at` compares at
   * millisecond precision, the precision of the cursor's instant. A `PARTICIPANT` visibility keeps
   * only the runs the account takes part in, as {@link executionFacts} counts participants; the
   * filter is part of the statement, ahead of the keyset and the limit, so pages stay full.
   */
  async listRuns(
    tx: Tx,
    tenantId: TenantId,
    params: ListExecutionsParams,
    after: RunKeyset | null,
    limit: number,
    visibility: RunVisibility = { kind: 'ALL' },
  ): Promise<ExecutionSummary[]> {
    const runIds =
      visibility.kind === 'ALL' || this.#participation === undefined
        ? []
        : [...(await this.#participation.runIdsOf(tx, tenantId, visibility.accountId))];
    let query = db(tx)
      .selectFrom('execution_runs as r')
      .leftJoin('decision_evaluations as d', (join) =>
        join.onRef('d.tenant_id', '=', 'r.tenant_id').onRef('d.id', '=', 'r.current_decision_id'),
      )
      .select((eb) => [
        'r.id',
        'r.procedure_id',
        'r.procedure_key',
        'r.procedure_version_id',
        'r.version_label',
        'r.state',
        'r.block_reasons',
        'r.data_origin',
        'r.namespace',
        'r.qualification_scope_version_id',
        'r.linked_issue_ref',
        'r.started_at',
        'r.completed_at',
        'd.route',
        eb.fn<Date>('date_trunc', [eb.val('milliseconds'), eb.ref('r.updated_at')]).as('updated'),
      ])
      .where('r.tenant_id', '=', tenantId);
    if (visibility.kind === 'PARTICIPANT') {
      const { accountId } = visibility;
      query = query.where((eb) =>
        eb.or([
          eb('r.requester_account_id', '=', accountId),
          eb('r.initiated_by', '@>', JSON.stringify({ accountId })),
          ...(runIds.length === 0 ? [] : [eb('r.id', 'in', runIds)]),
        ]),
      );
    }
    if (params.state !== undefined) query = query.where('r.state', 'in', params.state);
    if (params.procedureKey !== undefined) {
      query = query.where('r.procedure_key', '=', params.procedureKey);
    }
    if (params.scopeVersionId !== undefined) {
      query = query.where('r.qualification_scope_version_id', '=', params.scopeVersionId);
    }
    if (params.dataOrigin !== undefined)
      query = query.where('r.data_origin', '=', params.dataOrigin);
    if (params.namespace !== undefined) query = query.where('r.namespace', '=', params.namespace);
    if (params.updatedAfter !== undefined) {
      query = query.where('r.updated_at', '>', new Date(params.updatedAfter));
    }
    if (after !== null) {
      const [updatedAt, runId] = after;
      const at = new Date(updatedAt);
      query = query.where((eb) => {
        const updated = eb.fn<Date>('date_trunc', [eb.val('milliseconds'), eb.ref('r.updated_at')]);
        return eb.or([
          eb(updated, '<', at),
          eb.and([eb(updated, '=', at), eb('r.id', '<', runId)]),
        ]);
      });
    }
    const rows = await query
      .orderBy('updated', 'desc')
      .orderBy('r.id', 'desc')
      .limit(limit)
      .execute();
    return rows.map((row) => {
      const codes = new Set((row.block_reasons as readonly BlockReason[]).map((r) => r.code));
      const issue = linkedIssueOf(row.linked_issue_ref);
      return {
        runId: row.id as Summary['runId'],
        procedure: {
          id: row.procedure_id as Summary['procedure']['id'],
          key: row.procedure_key,
          versionId: row.procedure_version_id as Summary['procedure']['versionId'],
          versionLabel: row.version_label,
        },
        state: row.state as Summary['state'],
        blockReasonCodes: [...codes],
        dataOrigin: row.data_origin as Summary['dataOrigin'],
        ...(row.namespace === null ? {} : { namespace: row.namespace }),
        ...(row.qualification_scope_version_id === null
          ? {}
          : { scopeVersionId: row.qualification_scope_version_id as Summary['scopeVersionId'] }),
        ...(row.route === null ? {} : { route: row.route }),
        ...(issue === undefined ? {} : { linkedIssueRef: issue }),
        ...(row.started_at === null ? {} : { startedAt: formatInstant(row.started_at) }),
        updatedAt: formatInstant(row.updated),
        ...(row.completed_at === null ? {} : { completedAt: formatInstant(row.completed_at) }),
      };
    });
  }
}
