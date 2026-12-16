import { formatInstant } from '@procedureos/contracts';
import type { DataOrigin, Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import type {
  AssigneeKind,
  AssignmentClosedReason,
  AssignmentKind,
  AssignmentSource,
  AssignmentStatus,
} from '@procedureos/contracts/work';
import { moduleDb } from '@procedureos/kernel';
import type { Clock } from '@procedureos/contracts';
import type { WorkTables } from './schema.js';

const OPEN: readonly AssignmentStatus[] = ['POOL_OPEN', 'ASSIGNED', 'CLAIMED'];

export type AssignmentRecord = {
  readonly id: PrefixedId<'asg'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly nodeId: string;
  readonly attempt: number;
  readonly kind: AssignmentKind;
  readonly slotKey: string;
  readonly stageIndex: number;
  readonly assigneeKind: AssigneeKind;
  readonly assigneeAccountId: string | null;
  readonly poolRoleKey: string | null;
  readonly poolMappingKey: string | null;
  readonly status: AssignmentStatus;
  readonly claimedByAccountId: string | null;
  readonly dueAt: Instant | null;
  readonly source: AssignmentSource;
  readonly closedReason: AssignmentClosedReason | null;
  readonly revision: number;
};

export type NewAssignment = Omit<
  AssignmentRecord,
  'status' | 'claimedByAccountId' | 'closedReason' | 'revision'
> & {
  readonly status: Extract<AssignmentStatus, 'POOL_OPEN' | 'ASSIGNED'>;
  readonly supersedesAssignmentId?: PrefixedId<'asg'>;
  readonly display: Readonly<Record<string, unknown>>;
  readonly stepRevisionSeen: number;
  readonly decisionRevisionAtActivation: number;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
  readonly sandbox: boolean;
};

const db = (tx: Tx) => moduleDb<WorkTables>(tx);

type Row = {
  id: string;
  run_id: string;
  step_id: string;
  node_id: string;
  attempt: number;
  kind: string;
  slot_key: string;
  stage_index: number;
  assignee_kind: string;
  assignee_account_id: string | null;
  pool_role_key: string | null;
  pool_mapping_key: string | null;
  status: string;
  claimed_by_account_id: string | null;
  due_at: Date | null;
  source: string;
  closed_reason: string | null;
  revision: string;
};

const COLUMNS = [
  'id',
  'run_id',
  'step_id',
  'node_id',
  'attempt',
  'kind',
  'slot_key',
  'stage_index',
  'assignee_kind',
  'assignee_account_id',
  'pool_role_key',
  'pool_mapping_key',
  'status',
  'claimed_by_account_id',
  'due_at',
  'source',
  'closed_reason',
  'revision',
] as const;

const toRecord = (row: Row): AssignmentRecord => ({
  id: row.id as PrefixedId<'asg'>,
  runId: row.run_id as PrefixedId<'run'>,
  stepId: row.step_id as PrefixedId<'stp'>,
  nodeId: row.node_id,
  attempt: row.attempt,
  kind: row.kind as AssignmentKind,
  slotKey: row.slot_key,
  stageIndex: row.stage_index,
  assigneeKind: row.assignee_kind as AssigneeKind,
  assigneeAccountId: row.assignee_account_id,
  poolRoleKey: row.pool_role_key,
  poolMappingKey: row.pool_mapping_key,
  status: row.status as AssignmentStatus,
  claimedByAccountId: row.claimed_by_account_id,
  dueAt: row.due_at === null ? null : formatInstant(row.due_at),
  source: row.source as AssignmentSource,
  closedReason: row.closed_reason as AssignmentClosedReason | null,
  revision: Number(row.revision),
});

/** The account that holds an assignment: its claimant, else its named assignee. */
export const holderOf = (a: Pick<AssignmentRecord, 'claimedByAccountId' | 'assigneeAccountId'>) =>
  a.claimedByAccountId ?? a.assigneeAccountId;

/**
 * `assignments` (design §3.2, mutable without DELETE). Every change of assignee closes the old
 * row and inserts a new one, so history is kept (RUN-013). The partial unique index on open
 * slots makes activation idempotent.
 */
export class AssignmentsRepository {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  async insert(tx: Tx, tenantId: TenantId, row: NewAssignment): Promise<void> {
    await db(tx)
      .insertInto('assignments')
      .values({
        id: row.id,
        tenant_id: tenantId,
        run_id: row.runId,
        step_id: row.stepId,
        node_id: row.nodeId,
        attempt: row.attempt,
        kind: row.kind,
        slot_key: row.slotKey,
        stage_index: row.stageIndex,
        assignee_kind: row.assigneeKind,
        assignee_account_id: row.assigneeAccountId,
        pool_role_key: row.poolRoleKey,
        pool_mapping_key: row.poolMappingKey,
        status: row.status,
        due_at: row.dueAt === null ? null : new Date(row.dueAt),
        source: row.source,
        supersedes_assignment_id: row.supersedesAssignmentId ?? null,
        display: JSON.stringify(row.display),
        step_revision_seen: row.stepRevisionSeen,
        decision_revision_at_activation: row.decisionRevisionAtActivation,
        data_origin: row.dataOrigin,
        namespace: row.namespace ?? null,
        sandbox: row.sandbox,
      })
      .execute();
  }

  /** Open assignments of a step (one per slot), for replay detection. */
  async openForStep(tx: Tx, tenantId: TenantId, stepId: string): Promise<AssignmentRecord[]> {
    const rows = await db(tx)
      .selectFrom('assignments')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .where('status', 'in', OPEN)
      .orderBy('stage_index')
      .orderBy('slot_key')
      .execute();
    return rows.map(toRecord);
  }

  /** `SELECT … FOR UPDATE` on the open row of a slot; `null` when the slot has none. */
  async openForUpdate(
    tx: Tx,
    tenantId: TenantId,
    stepId: string,
    slotKey: string,
  ): Promise<AssignmentRecord | null> {
    const row = await db(tx)
      .selectFrom('assignments')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .where('slot_key', '=', slotKey)
      .where('status', 'in', OPEN)
      .forUpdate()
      .executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  /**
   * Who an assignment makes a participant of a run (S03 `PARTICIPATING`, S11 §5.1): the holders
   * of its held or completed rows, and the pools of its open pooled rows. A `REASSIGNED` or
   * `CANCELLED` row counts for nobody: its holder was moved off the step or never acted.
   */
  async participationOfRun(
    tx: Tx,
    tenantId: TenantId,
    runId: string,
  ): Promise<{ readonly holders: string[]; readonly openPoolKeys: string[] }> {
    const rows = await db(tx)
      .selectFrom('assignments')
      .select(['status', 'assignee_account_id', 'claimed_by_account_id', 'pool_mapping_key'])
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runId)
      .where('status', 'in', [...OPEN, 'COMPLETED'])
      .execute();
    const holders = new Set<string>();
    const pools = new Set<string>();
    for (const row of rows) {
      const holder = row.claimed_by_account_id ?? row.assignee_account_id;
      if (holder !== null) holders.add(holder);
      else if (row.status === 'POOL_OPEN' && row.pool_mapping_key !== null) {
        pools.add(row.pool_mapping_key);
      }
    }
    return { holders: [...holders].sort(), openPoolKeys: [...pools].sort() };
  }

  /** The tenant's pools with an open pooled row: eligibility makes their members participants. */
  async openPoolKeys(tx: Tx, tenantId: TenantId): Promise<string[]> {
    const rows = await db(tx)
      .selectFrom('assignments')
      .select('pool_mapping_key')
      .distinct()
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'POOL_OPEN')
      .where('pool_mapping_key', 'is not', null)
      .execute();
    return rows.flatMap((r) => (r.pool_mapping_key === null ? [] : [r.pool_mapping_key])).sort();
  }

  /**
   * The runs an account takes part in through assignments, as {@link participationOfRun} counts
   * them: it holds or completed a row, or a row is open to one of `poolKeys` (its pools).
   */
  async runIdsOfParticipant(
    tx: Tx,
    tenantId: TenantId,
    accountId: string,
    poolKeys: readonly string[],
  ): Promise<string[]> {
    const rows = await db(tx)
      .selectFrom('assignments')
      .select('run_id')
      .distinct()
      .where('tenant_id', '=', tenantId)
      .where((eb) =>
        eb.or([
          eb.and([
            eb('status', 'in', ['ASSIGNED', 'CLAIMED', 'COMPLETED']),
            eb(eb.fn.coalesce('claimed_by_account_id', 'assignee_account_id'), '=', accountId),
          ]),
          ...(poolKeys.length === 0
            ? []
            : [
                eb.and([
                  eb('status', '=', 'POOL_OPEN'),
                  eb('pool_mapping_key', 'in', [...poolKeys]),
                ]),
              ]),
        ]),
      )
      .execute();
    return rows.map((r) => r.run_id).sort();
  }

  async forStep(tx: Tx, tenantId: TenantId, stepId: string): Promise<AssignmentRecord[]> {
    const rows = await db(tx)
      .selectFrom('assignments')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toRecord);
  }

  /** Claims a `POOL_OPEN` or `ASSIGNED` row for `accountId` (A3/A4); false when it moved on. */
  async claim(tx: Tx, tenantId: TenantId, id: string, accountId: string): Promise<boolean> {
    const now = new Date(this.#clock.now());
    const result = await db(tx)
      .updateTable('assignments')
      .set((eb) => ({
        status: 'CLAIMED',
        claimed_by_account_id: accountId,
        claimed_at: now,
        updated_at: now,
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .where('status', 'in', ['POOL_OPEN', 'ASSIGNED'])
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  /** Closes every open row of a step with a terminal status; returns how many closed. */
  /**
   * Completes the open slot assignment the decider holds, or the slot's open pool (which the
   * decider claims as it completes it). Another user's assignment is left for the step closure to
   * cancel (`RESOLVED_BY_OTHERS`). Returns the completed assignment's ID, or `null`.
   */
  async completeSlot(
    tx: Tx,
    tenantId: TenantId,
    stepId: string,
    slotKey: string,
    accountId: string,
  ): Promise<PrefixedId<'asg'> | null> {
    const now = new Date(this.#clock.now());
    const row = await db(tx)
      .updateTable('assignments')
      .set((eb) => ({
        status: 'COMPLETED',
        claimed_by_account_id: eb.fn.coalesce('claimed_by_account_id', eb.val(accountId)),
        claimed_at: eb.fn.coalesce('claimed_at', eb.val(now)),
        closed_at: now,
        closed_reason: 'COMPLETED',
        updated_at: now,
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .where('slot_key', '=', slotKey)
      .where('status', 'in', OPEN)
      .where((eb) =>
        eb.or([
          eb('status', '=', 'POOL_OPEN'),
          eb(eb.fn.coalesce('claimed_by_account_id', 'assignee_account_id'), '=', accountId),
        ]),
      )
      .returning('id')
      .executeTakeFirst();
    return row === undefined ? null : (row.id as PrefixedId<'asg'>);
  }

  async closeOpenForStep(
    tx: Tx,
    tenantId: TenantId,
    stepId: string,
    to: Extract<AssignmentStatus, 'COMPLETED' | 'CANCELLED'>,
    reason: AssignmentClosedReason,
  ): Promise<number> {
    const now = new Date(this.#clock.now());
    const result = await db(tx)
      .updateTable('assignments')
      .set((eb) => ({
        status: to,
        closed_at: now,
        closed_reason: reason,
        updated_at: now,
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .where('status', 'in', OPEN)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}
