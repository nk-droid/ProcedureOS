import { NOW, uid } from '../../__tests__/harness.js';
import { RUN_ID, runView } from '../../executions/__tests__/data.js';

export { RUN_ID, runView };
export const STEP_ID = uid('stp', '01JSTP1');

const FIELD = {
  sensitivity: 'INTERNAL',
  labelKey: 'x',
} as const;

export const FORM_DEFINITION = {
  schemaVersion: '1',
  fields: [
    {
      ...FIELD,
      key: 'containmentSummary',
      type: 'TEXT',
      labelDefault: 'Containment summary',
      helpDefault: 'What was isolated, and where.',
      required: true,
    },
    {
      ...FIELD,
      key: 'lotsQuarantined',
      type: 'INTEGER',
      labelDefault: 'Lots quarantined',
      required: true,
    },
    {
      ...FIELD,
      key: 'disposition',
      type: 'ENUM',
      labelDefault: 'Disposition',
      required: false,
      constraints: { values: ['SCRAP', 'REWORK'] },
    },
    {
      ...FIELD,
      key: 'attested',
      type: 'ATTESTATION',
      labelDefault: 'I attest the containment is complete',
      required: true,
      attestation: { statementKey: 's', statementVersion: '1' },
    },
  ],
} as const;

export function taskDetail(overrides: Record<string, unknown> = {}) {
  return {
    stepId: STEP_ID,
    runId: RUN_ID,
    nodeId: 'containmentReview',
    nodeType: 'human_task',
    state: 'IN_PROGRESS',
    stepRevision: 4,
    title: 'Record the containment actions',
    instructions: 'Confirm affected lots are quarantined.',
    dueAt: NOW,
    form: {
      formId: uid('frm', '01JFRM1'),
      definitionHash: `sha256:${'b'.repeat(64)}`,
      definition: FORM_DEFINITION,
    },
    actions: { complete: { allowed: true }, decide: { allowed: false } },
    ...overrides,
  };
}

export const completeResult = {
  stepId: STEP_ID,
  state: 'COMPLETED',
  runState: 'RUNNING',
  revisions: { execution: 4, context: 1, decision: 1, obligation: 1 },
};
