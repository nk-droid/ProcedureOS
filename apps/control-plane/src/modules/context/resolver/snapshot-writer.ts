import { ContextSnapshotRecorded } from '@procedureos/contracts';
import type {
  AuditWriter,
  ContextSnapshot,
  IdGenerator,
  OutboxWriter,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import type { z } from 'zod';
import type { BuiltSnapshot } from '../domain/snapshot-builder.js';
import { insertSnapshot } from '../infra/snapshot-repository.js';

/**
 * Writes a snapshot in one transaction with its audit record and, for live and synthetic
 * non-discovery snapshots, the `ContextSnapshotRecorded` event (S05-DR-130, -133; design §5.5).
 * Sandbox snapshots emit no domain events (S05-DR-124). If any insert fails the caller's
 * transaction rolls back and nothing is persisted (E10).
 */

export const SNAPSHOT_AGGREGATE = 'context_snapshot';
export const SNAPSHOT_RECORDED_ACTION = 'context.snapshot.recorded';

type RecordedData = z.input<typeof ContextSnapshotRecorded.data>;
type EventPurpose = RecordedData['purpose'];

const EVENT_PURPOSES: ReadonlySet<string> = new Set<EventPurpose>([
  'CHECKPOINT',
  'PREVIEW',
  'ON_DEMAND',
  'BACKGROUND_REFRESH',
]);

/** Whether a snapshot emits `ContextSnapshotRecorded` (design §5.1 eligibility table). */
export function emitsRecordedEvent(snapshot: ContextSnapshot): boolean {
  return !snapshot.sandbox && EVENT_PURPOSES.has(snapshot.purpose);
}

export function recordedEventData(built: BuiltSnapshot): RecordedData {
  const s = built.snapshot;
  return {
    snapshotId: s.id,
    ...(s.runId === undefined ? {} : { runId: s.runId }),
    contractVersion: built.contractVersion,
    contractId: s.contract.id,
    purpose: s.purpose as EventPurpose,
    ...(s.checkpoint === undefined ? {} : { checkpoint: s.checkpoint }),
    state: s.state,
    coverageSummary: Object.fromEntries(s.sources.map((src) => [src.sourceKey, src.coverage])),
    hash: s.hash,
    live: s.live,
    dataOrigin: s.dataOrigin,
    ...(s.previousSnapshotId === undefined ? {} : { previousSnapshotId: s.previousSnapshotId }),
    changedFields: [...s.changedFields],
  };
}

export class SnapshotWriter {
  readonly #ids: IdGenerator;
  readonly #audit: AuditWriter;
  readonly #outbox: OutboxWriter;

  constructor(deps: { ids: IdGenerator; audit: AuditWriter; outbox: OutboxWriter }) {
    this.#ids = deps.ids;
    this.#audit = deps.audit;
    this.#outbox = deps.outbox;
  }

  async write(tx: Tx, tenantId: TenantId, built: BuiltSnapshot): Promise<ContextSnapshot> {
    const s = built.snapshot;
    await insertSnapshot(tx, tenantId, built, () => this.#ids.next('cfa'));
    const aggregate = { type: SNAPSHOT_AGGREGATE, id: s.id, revision: 1 };
    await this.#audit.append(tx, {
      kind: 'TRANSITION',
      action: SNAPSHOT_RECORDED_ACTION,
      aggregate,
      before: null,
    });
    if (emitsRecordedEvent(s)) {
      await this.#outbox.enqueue(tx, {
        eventType: ContextSnapshotRecorded.type,
        schemaVersion: ContextSnapshotRecorded.schemaVersion,
        aggregate,
        data: recordedEventData(built),
        occurredAt: built.createdAt,
        tenantId,
        dataOrigin: s.dataOrigin,
        ...(s.namespace === undefined ? {} : { namespace: s.namespace }),
      });
    }
    return s;
  }
}
