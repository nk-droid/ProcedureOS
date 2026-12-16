import type { DispositionRequest, QualificationGateway, Tx } from '@procedureos/contracts';
import {
  RUN_ID,
  assertNoNetworkIo,
  at,
  check,
  checkEqual,
  runPortContract,
  testId,
} from './harness.js';
import type { PortCaseResult, PortContractCase, PortTargetFactory } from './harness.js';

/** A qualification record open for a disposition, as S13 created it. */
export type OpenRecord = {
  readonly qualificationRecordId: string;
  readonly scopeVersionId: string;
  readonly scopeHash: string;
};

export type QualificationGatewayContractTarget = {
  readonly port: QualificationGateway;
  readonly tx: Tx;
  openRecord(): Promise<OpenRecord>;
};

function request(
  record: OpenRecord,
  overrides: Partial<DispositionRequest> = {},
): DispositionRequest {
  return {
    runId: RUN_ID,
    stepId: testId('stp', 7),
    qualificationRecordId: record.qualificationRecordId,
    decisionId: testId('dec', 1),
    decisionRevision: 1,
    obligationRevision: 1,
    executionRevision: 5,
    scopeVersionId: record.scopeVersionId,
    scopeHash: record.scopeHash,
    route: 'STANDARD',
    permittedDispositions: ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS', 'ON_HOLD'],
    requestedDisposition: 'QUALIFIED',
    executionGateObligationIds: [testId('obl', 1)],
    holdsChecked: { at: at(), activeHoldIds: [] },
    principal: { type: 'USER', accountId: 'account-0001' },
    at: at(),
    ...overrides,
  };
}

const validate = (t: QualificationGatewayContractTarget, req: DispositionRequest) =>
  t.port.validateDispositionRequest(t.tx, req);

const denial = (result: { allowed: boolean; reasons: readonly unknown[] }) => {
  checkEqual(result.allowed, false, 'allowed');
  check(result.reasons.length > 0, 'a denial carries reasons');
};

export const QUALIFICATION_GATEWAY_CASES: readonly PortContractCase<QualificationGatewayContractTarget>[] =
  [
    {
      id: 'qualification-gateway/permitted',
      async run(t) {
        const record = await t.openRecord();
        const result = await validate(t, request(record));
        checkEqual(result.allowed, true, 'allowed');
        checkEqual(result.code, undefined, 'code');
        checkEqual(result.disposition, 'QUALIFIED', 'disposition');
        checkEqual(result.qualificationRecordId, record.qualificationRecordId, 'record');
        check(result.restrictionCount >= 0, 'restrictionCount is not negative');
        check(Array.isArray(result.conditionHandoffs), 'conditionHandoffs listed');
      },
    },
    {
      id: 'qualification-gateway/disposition-not-permitted',
      async run(t) {
        const record = await t.openRecord();
        const result = await validate(t, request(record, { requestedDisposition: 'REVOKED' }));
        denial(result);
        checkEqual(result.code, 'DISPOSITION_NOT_PERMITTED', 'code');
      },
    },
    {
      id: 'qualification-gateway/stale-scope',
      async run(t) {
        const record = await t.openRecord();
        const result = await validate(
          t,
          request(record, { scopeHash: `sha256:${'f'.repeat(64)}` }),
        );
        denial(result);
        checkEqual(result.code, 'CONFLICT_STALE_REVISION', 'code');
      },
    },
    {
      id: 'qualification-gateway/no-network-io',
      async run(t) {
        const record = await t.openRecord();
        await assertNoNetworkIo(() => validate(t, request(record)));
      },
    },
  ];

export function runQualificationGatewayContract(
  factory: PortTargetFactory<QualificationGatewayContractTarget>,
): Promise<PortCaseResult[]> {
  return runPortContract(QUALIFICATION_GATEWAY_CASES, factory);
}
