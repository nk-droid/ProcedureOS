import { NOW, uid } from '../../__tests__/harness.js';
import { RUN_ID, runView } from '../../executions/__tests__/data.js';

export { RUN_ID };
export const STEP_ID = uid('stp', '01JQLF1');
export const SCOPE_ID = uid('qsc', '01JSCP1');
export const HASH = `sha256:${'c'.repeat(64)}`;

export function qualificationRun(overrides: Record<string, unknown> = {}) {
  return runView({
    revisions: { execution: 7, context: 1, decision: 2, obligation: 5 },
    scope: { scopeVersionId: SCOPE_ID, scopeHash: HASH },
    activeSteps: [
      {
        stepId: STEP_ID,
        nodeId: 'qualificationDecision',
        nodeType: 'service_action',
        state: 'READY',
        blockReasons: [],
      },
    ],
    ...overrides,
  });
}

export const UNTIL = '2026-12-23T23:59:59.000Z';

export const recorded = {
  recordId: uid('qlr', '01JQLR1'),
  disposition: 'QUALIFIED_WITH_RESTRICTIONS',
  effectiveFrom: NOW,
  validUntil: UNTIL,
  restrictions: [
    {
      id: uid('qrs', '01JQRS1'),
      kind: 'PERMITTED_USE',
      isCondition: false,
      owner: { type: 'USER', accountId: 'acct-control-owner' },
      validUntil: UNTIL,
    },
    {
      id: uid('qrs', '01JQRS2'),
      kind: 'RECEIVING_INSPECTION_REQUIRED',
      isCondition: false,
      owner: { type: 'USER', accountId: 'acct-quality-owner' },
      validUntil: UNTIL,
    },
    {
      id: uid('qrs', '01JQRS3'),
      kind: 'EFFECTIVENESS_FOLLOW_UP',
      isCondition: true,
      owner: { type: 'USER', accountId: 'acct-quality-owner' },
      validUntil: UNTIL,
      dueAt: '2026-12-20T10:00:00.000Z',
    },
  ],
  authorityMode: 'INTERNAL_RECORD',
  externalStatus: 'NOT_APPLICABLE',
  boundaryLabel: 'Internal ProcedureOS decision record — no external system was changed',
  decisionBasisHash: HASH,
};

/** What `getQualificationStatus` serves for the recorded decision above, after a reload. */
export const statusView = {
  asOf: NOW,
  dataOrigin: 'LIVE',
  scope: {
    scopeVersionId: SCOPE_ID,
    scopeHash: HASH,
    label: 'Acme Metals / Site 1 / Plant 2 / Bracket rev C',
    supplier: 'Acme Metals',
    supplierSite: 'Site 1',
    receivingPlant: 'Plant 2',
    subject: { kind: 'COMPONENT_REVISION', id: 'Bracket', revision: 'C' },
  },
  current: {
    recordId: recorded.recordId,
    disposition: 'QUALIFIED_WITH_RESTRICTIONS',
    effectiveDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
    isCurrent: true,
    issuedAt: NOW,
    effectiveFrom: NOW,
    validUntil: UNTIL,
    effectiveUntil: null,
    daysRemaining: 7,
    restrictions: [
      {
        restrictionId: 'qrs-1',
        kind: 'PERMITTED_USE',
        parameters: {},
        status: 'ACTIVE',
        validUntil: UNTIL,
        owner: { type: 'USER', id: 'acct-control-owner' },
      },
      {
        restrictionId: 'qrs-3',
        kind: 'EFFECTIVENESS_FOLLOW_UP',
        parameters: {},
        status: 'ACTIVE',
        validUntil: UNTIL,
        owner: { type: 'USER', id: 'acct-quality-owner' },
      },
    ],
    conditions: [
      {
        restrictionId: 'qrs-3',
        kind: 'EFFECTIVENESS_FOLLOW_UP',
        owner: { type: 'USER', id: 'acct-quality-owner' },
        dueAt: '2026-12-20T10:00:00.000Z',
        breachPolicy: 'RESTRICT_FURTHER',
        status: 'ACTIVE',
      },
    ],
    procedureVersionId: uid('pv', '01JPV01'),
    runId: RUN_ID,
    decisionId: uid('dec', '01JDEC1'),
    decidedBy: { type: 'USER', id: 'acct-control-owner' },
  },
  authority: {
    mode: 'INTERNAL_RECORD',
    boundaryLabel: 'Internal ProcedureOS decision record — no external system was changed',
    externalStatus: 'NOT_APPLICABLE',
    lastConfirmedAt: null,
  },
};
