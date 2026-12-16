import { useState } from 'react';
import type { PrefixedId, RecordQualificationDecisionResult } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { DecisionForm } from './DecisionForm.js';
import { QualificationRecord } from './QualificationRecord.js';

/*
 * The execution workspace's qualification tab (T17-028 thin): the control owner's decision action
 * while the run waits for it, and the recorded decision. After a reload the run view still names
 * the recorded decision (`finalDecisionAck`); the full record view needs the S13 read model, which
 * is not served yet, so the detail shown is the one the command answered with.
 */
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
          const decisionStep = view.activeSteps.find((step) => step.nodeType === 'decision');
          if (record !== undefined) return <QualificationRecord record={record} run={view} />;
          if (view.finalDecisionAck !== undefined) {
            return (
              <p data-testid="qualification-acknowledged">
                <Msg id="pos.qualdecision.acknowledged" />{' '}
                <PosTime instant={view.finalDecisionAck.at} showZone />{' '}
                <code className="pos-code">{view.finalDecisionAck.qualificationRecordId}</code>
              </p>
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
