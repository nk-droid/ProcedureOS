import { formatInstant } from '@procedureos/contracts';
import type { DataOrigin, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import type { StepInputRecord } from '@procedureos/contracts/work';
import { moduleDb } from '@procedureos/kernel';
import type { WorkTables } from './schema.js';

export type NewStepInput = {
  readonly id: PrefixedId<'sin'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly nodeId: string;
  readonly attempt: number;
  readonly assignmentId: PrefixedId<'asg'> | null;
  readonly formId: PrefixedId<'frm'>;
  readonly formDefinitionHash: string;
  /** Non-restricted values. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Envelope-encrypted RESTRICTED values; R1 forms hold none (null). */
  readonly restrictedPayload: Uint8Array | null;
  readonly payloadHash: string;
  readonly outputs: Readonly<Record<string, unknown>>;
  readonly fieldProvenance: Readonly<
    Record<string, { class: 'USER_PROVIDED'; aiAssisted: boolean }>
  >;
  readonly agentDraftId: string | null;
  readonly attestations: readonly {
    readonly fieldKey: string;
    readonly statementKey: string;
    readonly statementVersion: string;
    readonly attestedAt: string;
  }[];
  readonly submittedByAccountId: string;
  readonly authzPolicyVersionId: string;
  readonly decisionId: string | null;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
};

const db = (tx: Tx) => moduleDb<WorkTables>(tx);

/**
 * `step_inputs` (design §3.3, insert-only): one immutable input per step attempt, with hashes,
 * provenance and attestations. Restricted values are never returned by readers.
 */
export class StepInputsRepository {
  async insert(tx: Tx, tenantId: TenantId, input: NewStepInput): Promise<void> {
    await db(tx)
      .insertInto('step_inputs')
      .values({
        id: input.id,
        tenant_id: tenantId,
        run_id: input.runId,
        step_id: input.stepId,
        node_id: input.nodeId,
        attempt: input.attempt,
        assignment_id: input.assignmentId,
        form_id: input.formId,
        form_definition_hash: input.formDefinitionHash,
        schema_version: '1',
        payload: JSON.stringify(input.payload),
        restricted_payload:
          input.restrictedPayload === null ? null : Buffer.from(input.restrictedPayload),
        payload_hash: input.payloadHash,
        outputs: JSON.stringify(input.outputs),
        field_provenance: JSON.stringify(input.fieldProvenance),
        agent_draft_id: input.agentDraftId,
        attestations: JSON.stringify(input.attestations),
        submitted_by_account_id: input.submittedByAccountId,
        principal_type: 'USER',
        authz_policy_version_id: input.authzPolicyVersionId,
        decision_id: input.decisionId,
        decision_revision: input.decisionRevision,
        obligation_revision: input.obligationRevision,
        data_origin: input.dataOrigin,
        namespace: input.namespace ?? null,
      })
      .execute();
  }

  /** The step's recorded input without restricted values; `null` when none. */
  async getForStep(tx: Tx, tenantId: TenantId, stepId: string): Promise<StepInputRecord | null> {
    const row = await db(tx)
      .selectFrom('step_inputs')
      .select([
        'id',
        'run_id',
        'step_id',
        'node_id',
        'attempt',
        'assignment_id',
        'form_id',
        'form_definition_hash',
        'payload',
        'payload_hash',
        'submitted_by_account_id',
        'field_provenance',
        'attestations',
        'decision_revision',
        'obligation_revision',
        'created_at',
      ])
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .executeTakeFirst();
    if (row === undefined) return null;
    const provenance = row.field_provenance as Record<string, { aiAssisted?: boolean }>;
    return {
      id: row.id as PrefixedId<'sin'>,
      runId: row.run_id as PrefixedId<'run'>,
      stepId: row.step_id as PrefixedId<'stp'>,
      nodeId: row.node_id,
      attempt: row.attempt,
      ...(row.assignment_id === null
        ? {}
        : { assignmentId: row.assignment_id as PrefixedId<'asg'> }),
      formId: row.form_id as PrefixedId<'frm'>,
      formDefinitionHash: row.form_definition_hash,
      payload: row.payload as Record<string, unknown>,
      payloadHash: row.payload_hash,
      submittedByAccountId: row.submitted_by_account_id,
      aiAssisted: Object.values(provenance).some((p) => p.aiAssisted === true),
      attestations: row.attestations as StepInputRecord['attestations'],
      decisionRevision: row.decision_revision,
      obligationRevision: row.obligation_revision,
      createdAt: formatInstant(row.created_at),
    };
  }
}
