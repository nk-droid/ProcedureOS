import type {
  DispositionCheck,
  DispositionRequest,
  QualificationGateway,
  QualificationPolicyEngine,
  Tx,
} from '@procedureos/contracts';
import { readStoredDecision } from '../infra/record-repository.js';

/**
 * S13's `QualificationGateway` (IF-35, T13-016). S10 calls it inside the decision step's
 * transaction, after `recordQualificationDecision` wrote the record: one indexed read through the
 * caller's `tx` (no network), then the engine re-checks the record's stored input as S10 cleared
 * the decision. An unknown record, or one whose input no longer parses, is denied.
 */
export class QualificationGatewayService implements QualificationGateway {
  constructor(private readonly engine: QualificationPolicyEngine) {}

  async validateDispositionRequest(tx: Tx, req: DispositionRequest): Promise<DispositionCheck> {
    const stored = await readStoredDecision(tx, req.qualificationRecordId);
    return this.engine.revalidate(stored, req);
  }
}
