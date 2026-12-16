import { useState } from 'react';
import type { PrefixedId, RecordQualificationDecisionResult } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { DecisionForm } from './DecisionForm.js';
import { QualificationRecord } from './QualificationRecord.js';
import { QualificationStatusRecord } from './QualificationStatusRecord.js';

/*
 * The execution workspace's qualification tab (T17-028 thin): the control owner's decision action
 * while the run waits for it, and the recorded decision. Straight after the command the detail is
 * the one it answered with; after a reload the run names the decision (`finalDecisionAck`) and the
 * record itself is read from S13 `getQualificationStatus`.
 */
function RecordedStatus({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const status = usePosQuery('getQualificationStatus', { runId });
  return (
    <DataBoundary query={status} target="resource" headingLevel={4}>
      {(ok) => <QualificationStatusRecord status={ok.result} />}
    </DataBoundary>
  );
}

export function QualificationPanel({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const run = usePosQuery('getExecution', { runId });
  const [record, setRecord] = useState<RecordQualificationDecisionResult | undefined>(undefined);
  return (
    <section className="pos-section" data-testid="qualification">
      <h3 className="pos-section__title">
        <Msg id="pos.qualdecision.title" />
      </h3>
      <DataBoundary query={run} target="resource" headingLevel={4}>
        {(ok) => {
          const view = ok.result;
          // The decision is the run's controlled service action; it is listed while still locked (SEQ-07).
          const decisionStep = view.activeSteps.find((step) => step.nodeType === 'service_action');
          if (record !== undefined) return <QualificationRecord record={record} run={view} />;
          if (view.finalDecisionAck !== undefined) {
            return (
              <>
                <p data-testid="qualification-acknowledged">
                  <Msg id="pos.qualdecision.acknowledged" />{' '}
                  <PosTime instant={view.finalDecisionAck.at} showZone />{' '}
                  <code className="pos-code">{view.finalDecisionAck.qualificationRecordId}</code>
                </p>
                <RecordedStatus runId={runId} />
              </>
            );
          }
          if (decisionStep === undefined) {
            return (
              <EmptyState
                headingLevel={4}
                title={<Msg id="pos.qualdecision.none.title" />}
                description={<Msg id="pos.qualdecision.none" />}
              />
            );
          }
          return <DecisionForm run={view} stepId={decisionStep.stepId} onRecorded={setRecord} />;
        }}
      </DataBoundary>
    </section>
  );
}
