import type {
  ControlledActionKind,
  HoldQuery,
  HoldReasonCode,
  HoldTargetKind,
  HoldTargetRef,
  Instant,
  PrefixedId,
  Tx,
} from '@procedureos/contracts';
import {
  PROCEDURE_ID,
  RUN_ID,
  VERSION_ID,
  assertNoNetworkIo,
  at,
  check,
  checkEqual,
  runPortContract,
  testId,
} from './harness.js';
import type { PortCaseResult, PortContractCase, PortTargetFactory } from './harness.js';

/** A hold the target places before the case queries (S14 owns how). */
export type HoldSeed = {
  readonly targetKind: HoldTargetKind;
  readonly procedureId: PrefixedId<'prc'>;
  /** `PROCEDURE_VERSIONS`: the versions held. */
  readonly procedureVersionIds?: readonly PrefixedId<'pv'>[];
  /** `EXECUTION_RUN`: the run held. */
  readonly runId?: PrefixedId<'run'>;
  readonly actionKinds: readonly ControlledActionKind[];
  readonly reasonCode: HoldReasonCode;
  readonly allowsEvidenceCollection: boolean;
  readonly effectiveFrom: Instant;
  readonly effectiveUntil: Instant | null;
};

export type HoldQueryContractTarget = {
  readonly port: HoldQuery;
  readonly tx: Tx;
  placeHold(seed: HoldSeed): Promise<PrefixedId<'hld'>>;
};

const TARGET: HoldTargetRef = {
  runId: RUN_ID,
  nodeId: 'review',
  procedureId: PROCEDURE_ID,
  procedureVersionId: VERSION_ID,
};

const versionHold = (overrides: Partial<HoldSeed> = {}): HoldSeed => ({
  targetKind: 'PROCEDURE_VERSIONS',
  procedureId: PROCEDURE_ID,
  procedureVersionIds: [VERSION_ID],
  actionKinds: ['STEP_COMPLETION'],
  reasonCode: 'MATERIAL_CHANGE_PENDING_DISPOSITION',
  allowsEvidenceCollection: false,
  effectiveFrom: at(-3600),
  effectiveUntil: null,
  ...overrides,
});

const ids = (holds: readonly { holdId: string }[]) => holds.map((h) => h.holdId).sort();

const query = (t: HoldQueryContractTarget, action: ControlledActionKind, when: Instant = at()) =>
  t.port.activeHolds(t.tx, TARGET, action, when);

const ACTIONS: readonly ControlledActionKind[] = [
  'EXECUTION_START',
  'STEP_COMPLETION',
  'APPROVAL_DECISION',
  'QUALIFICATION_DECISION',
  'EXTERNAL_APPLICATION',
];

export const HOLD_QUERY_CASES: readonly PortContractCase<HoldQueryContractTarget>[] = [
  {
    id: 'hold-query/none-active',
    async run(t) {
      checkEqual(await query(t, 'STEP_COMPLETION'), [], 'holds with none placed');
    },
  },
  {
    id: 'hold-query/matches-action',
    async run(t) {
      const holdId = await t.placeHold(versionHold());
      const holds = await query(t, 'STEP_COMPLETION');
      checkEqual(ids(holds), [holdId], 'active holds');
      const [hold] = holds;
      check(hold !== undefined, 'hold returned');
      check(hold.actionKinds.includes('STEP_COMPLETION'), 'hold lists the queried action');
      check(hold.revision >= 1, 'hold revision is at least 1');
      check(hold.reasonMessageKey.startsWith('pos.'), 'reasonMessageKey is a message key');
      checkEqual(hold.reasonCode, 'MATERIAL_CHANGE_PENDING_DISPOSITION', 'reasonCode');
      checkEqual(hold.effectiveUntil, null, 'effectiveUntil');
    },
  },
  {
    id: 'hold-query/all-controlled-matches-every-action',
    async run(t) {
      const holdId = await t.placeHold(versionHold({ actionKinds: ['ALL_CONTROLLED'] }));
      for (const action of ACTIONS) checkEqual(ids(await query(t, action)), [holdId], action);
    },
  },
  {
    id: 'hold-query/other-action-excluded',
    async run(t) {
      await t.placeHold(versionHold({ actionKinds: ['APPROVAL_DECISION'] }));
      checkEqual(await query(t, 'STEP_COMPLETION'), [], 'holds for another action');
    },
  },
  {
    id: 'hold-query/effective-window',
    async run(t) {
      await t.placeHold(versionHold({ effectiveFrom: at(60) }));
      await t.placeHold(versionHold({ effectiveFrom: at(-120), effectiveUntil: at(-60) }));
      const until = await t.placeHold(versionHold({ effectiveUntil: at() }));
      checkEqual(await query(t, 'STEP_COMPLETION'), [], 'future, expired and ending-now holds');
      checkEqual(ids(await query(t, 'STEP_COMPLETION', at(-1))), [until], 'hold before its end');
    },
  },
  {
    id: 'hold-query/other-target-excluded',
    async run(t) {
      await t.placeHold(versionHold({ procedureId: testId('prc', 2), procedureVersionIds: [] }));
      await t.placeHold(versionHold({ procedureVersionIds: [testId('pv', 2)] }));
      await t.placeHold(
        versionHold({
          targetKind: 'EXECUTION_RUN',
          procedureVersionIds: [],
          runId: testId('run', 2),
        }),
      );
      checkEqual(await query(t, 'STEP_COMPLETION'), [], 'holds on other targets');
    },
  },
  {
    id: 'hold-query/run-hold',
    async run(t) {
      const holdId = await t.placeHold(
        versionHold({ targetKind: 'EXECUTION_RUN', procedureVersionIds: [], runId: RUN_ID }),
      );
      const holds = await query(t, 'STEP_COMPLETION');
      checkEqual(ids(holds), [holdId], 'run hold');
      checkEqual(holds[0]?.matchBasis, 'RUN', 'matchBasis');
      checkEqual(holds[0]?.targetKind, 'EXECUTION_RUN', 'targetKind');
    },
  },
  {
    id: 'hold-query/evidence-collection-flag',
    async run(t) {
      await t.placeHold(versionHold({ allowsEvidenceCollection: true }));
      const [hold] = await query(t, 'STEP_COMPLETION');
      checkEqual(hold?.allowsEvidenceCollection, true, 'allowsEvidenceCollection');
    },
  },
  {
    id: 'hold-query/no-network-io',
    async run(t) {
      await t.placeHold(versionHold());
      await assertNoNetworkIo(() => query(t, 'STEP_COMPLETION'));
    },
  },
];

export function runHoldQueryContract(
  factory: PortTargetFactory<HoldQueryContractTarget>,
): Promise<PortCaseResult[]> {
  return runPortContract(HOLD_QUERY_CASES, factory);
}
