import type {
  DispositionCheck,
  DispositionRequest,
  QualificationGateway,
  Tx,
} from '@procedureos/contracts';
import type { OpenRecord } from '../contract/qualification-gateway.contract.js';

/**
 * In-memory `QualificationGateway` for S10 tests until S13 ships: a request is allowed when its
 * record is open, its scope matches and the requested disposition is permitted. Passes
 * `QUALIFICATION_GATEWAY_CASES`.
 */
export class InMemoryQualificationGateway implements QualificationGateway {
  private readonly records = new Map<string, OpenRecord>();

  openRecord(): Promise<OpenRecord> {
    const n = String(this.records.size + 1).padStart(4, '0');
    const record: OpenRecord = {
      qualificationRecordId: `qualification-${n}`,
      scopeVersionId: `scope-version-${n}`,
      scopeHash: `sha256:${n.padStart(64, '0')}`,
    };
    this.records.set(record.qualificationRecordId, record);
    return Promise.resolve(record);
  }

  validateDispositionRequest(_tx: Tx, req: DispositionRequest): Promise<DispositionCheck> {
    const base = {
      authorityMode: 'INTERNAL_RECORD',
      externalApplication: { required: false, status: 'NOT_APPLICABLE' },
      restrictionCount: 0,
      conditionHandoffs: [],
      qualificationRecordId: req.qualificationRecordId,
    } as const;
    const deny = (
      code: NonNullable<DispositionCheck['code']>,
      reason: string,
    ): DispositionCheck => ({
      ...base,
      allowed: false,
      code,
      reasons: [{ code: reason, messageKey: `pos.qualification.${reason.toLowerCase()}` }],
    });
    const record = this.records.get(req.qualificationRecordId);
    if (record === undefined) {
      return Promise.resolve(deny('DISPOSITION_NOT_PERMITTED', 'RECORD_NOT_OPEN'));
    }
    if (record.scopeVersionId !== req.scopeVersionId || record.scopeHash !== req.scopeHash) {
      return Promise.resolve(deny('CONFLICT_STALE_REVISION', 'SCOPE_CHANGED'));
    }
    if (!req.permittedDispositions.includes(req.requestedDisposition)) {
      return Promise.resolve(deny('DISPOSITION_NOT_PERMITTED', 'DISPOSITION_NOT_ON_ROUTE'));
    }
    return Promise.resolve({
      ...base,
      allowed: true,
      reasons: [],
      disposition: req.requestedDisposition,
      validFrom: req.at,
      restrictionCount: req.requestedDisposition === 'QUALIFIED_WITH_RESTRICTIONS' ? 1 : 0,
    });
  }
}
