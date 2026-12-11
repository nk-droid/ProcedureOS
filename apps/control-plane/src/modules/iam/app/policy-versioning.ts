import { gzipSync } from 'node:zlib';
import { AuthorizationPolicyChanged } from '@procedureos/contracts';
import type {
  CorrelationId,
  IdGenerator,
  Instant,
  OutboxEventInput,
  PolicyChangeCause,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { buildPolicySnapshot, digestPolicySnapshot } from '../domain/policy-snapshot.js';
import {
  loadPolicyRows,
  lockTenantPolicy,
  notifyPolicyChanged,
  versionHash,
  writePolicyVersion,
} from '../infra/policy-repository.js';

export type PolicyVersioningDeps = {
  readonly ids: IdGenerator;
  /**
   * The kernel `OutboxWriter`, or a command handler's `emit` (the S13 stage writes the event in
   * the same transaction).
   */
  readonly outbox: { enqueue(tx: Tx, event: OutboxEventInput): Promise<unknown> };
};

/** One IAM change, inside the caller's tenant transaction. */
export type PolicyChange = {
  readonly tenantId: TenantId;
  readonly cause: PolicyChangeCause;
  /** Operation name of the command (or provisioning step) that changed the policy. */
  readonly command: string;
  readonly correlationId: CorrelationId;
  /** `evaluatedPrincipal` of the caller. */
  readonly createdBy: string;
  /** The handler's single `now`. */
  readonly now: Instant;
};

export type PolicyVersionRef = {
  readonly policyVersionId: PrefixedId<'apv'>;
  readonly versionNo: number;
  /** False when the policy was unchanged and the current version stands. */
  readonly created: boolean;
};

/**
 * Records the tenant's policy after an IAM change (S03 design §5.5, S03-DR-047): locks the tenant
 * row, snapshots the active rows and, unless the hash equals the current version's, inserts the
 * next gap-free version, advances the tenant pointer, emits `AuthorizationPolicyChanged` and
 * notifies `pos_policy_changed` on commit.
 */
export async function bumpPolicyVersion(
  tx: Tx,
  deps: PolicyVersioningDeps,
  change: PolicyChange,
): Promise<PolicyVersionRef> {
  const pointer = await lockTenantPolicy(tx, change.tenantId);
  const rows = await loadPolicyRows(tx, change.tenantId, pointer.templateVersion);
  const digest = digestPolicySnapshot(buildPolicySnapshot(rows));

  if (
    pointer.versionId !== null &&
    (await versionHash(tx, change.tenantId, pointer.versionId)) === digest.hash
  ) {
    return { policyVersionId: pointer.versionId, versionNo: pointer.versionNo, created: false };
  }

  const policyVersionId = deps.ids.next('apv');
  const versionNo = pointer.versionNo + 1;
  await writePolicyVersion(
    tx,
    {
      id: policyVersionId,
      tenantId: change.tenantId,
      versionNo,
      contentHash: digest.hash,
      content: digest.inline ? digest.canonical : null,
      contentGzip: digest.inline ? null : gzipSync(digest.canonical),
      cause: change.cause,
      causedByCommand: change.command,
      correlationId: change.correlationId,
      createdBy: change.createdBy,
    },
    pointer.revision,
    change.now,
  );
  await deps.outbox.enqueue(tx, {
    eventType: AuthorizationPolicyChanged.type,
    schemaVersion: AuthorizationPolicyChanged.schemaVersion,
    aggregate: { type: 'tenant', id: change.tenantId, revision: 0 },
    data: { policyVersionId, versionNo, cause: change.cause },
    occurredAt: change.now,
    tenantId: change.tenantId,
  });
  await notifyPolicyChanged(tx, change.tenantId, versionNo);
  return { policyVersionId, versionNo, created: true };
}
