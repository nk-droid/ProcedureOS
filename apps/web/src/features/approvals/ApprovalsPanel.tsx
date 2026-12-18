import { useId, useRef, useState } from 'react';
import type { ApprovalOutcome, ExecutionView, PrefixedId } from '@procedureos/contracts';
import type { DecideApprovalResult } from '@procedureos/contracts/work';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { SEP } from '../../app/ui/Sep.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { useAccountName } from '../../app/ui/useAccountName.js';
import { DecisionDialog, OUTCOME_LABELS } from './DecisionDialog.js';

/*
 * The approvals tab (T17-024 thin): the run's approval requests with the decide action, and the
 * decision records (who, when, outcome, comment where the viewer may read it). SINGLE approvals
 * only. The decide button is not hidden by what the screen thinks the caller may do: the server's
 * `actions.decide` is shown as a note, and the server refuses (SoD, permission, already decided)
 * with a reason the dialog shows.
 */

/** The decider by Jira display name: the record carries the account ID, never shown raw. */
function Actor({ display }: { display: string }): React.JSX.Element {
  return <>{useAccountName(display)}</>;
}

function ApprovalCard({
  stepId,
  run,
}: {
  stepId: PrefixedId<'stp'>;
  run: ExecutionView;
}): React.JSX.Element {
  const headingId = useId();
  const humanize = useHumanize();
  const task = usePosQuery('getTaskDetail', { stepId });
  const [open, setOpen] = useState(false);
  const [decided, setDecided] = useState<
    { result: DecideApprovalResult; outcome: ApprovalOutcome } | undefined
  >(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    setOpen(false);
    queueMicrotask(() => trigger.current?.focus());
  };
  return (
    <section
      className="pos-card"
      aria-labelledby={headingId}
      data-testid="approval-request"
      data-step={stepId}
    >
      <DataBoundary query={task} target="resource" headingLevel={4}>
        {(ok) => {
          const detail = ok.result;
          const approval = detail.approval;
          const resolved = decided !== undefined || approval?.resolved === true;
          return (
            <>
              <h4 id={headingId} className="pos-source__title">
                {detail.title}
              </h4>
              <p className="pos-source__meta">
                <Lozenge
                  tone={resolved ? 'done' : detail.actions.decide.allowed ? 'turn' : 'waiting'}
                >
                  <Msg
                    id={
                      resolved
                        ? 'pos.approvals.state.decided'
                        : detail.actions.decide.allowed
                          ? 'pos.approvals.state.turn'
                          : 'pos.approvals.state.waiting'
                    }
                  />
                </Lozenge>
                {approval === undefined ? null : (
                  <>
                    {' '}
                    <Msg
                      id="pos.approvals.needsRole"
                      values={{ role: humanize(approval.roleKey) }}
                    />
                  </>
                )}
                {detail.dueAt === undefined ? null : (
                  <>
                    {' '}
                    <Msg id="pos.task.due" /> <PosTime instant={detail.dueAt} />
                  </>
                )}
              </p>
              {decided === undefined ? null : (
                <p role="status" data-testid="approval-decided">
                  <Msg
                    id={
                      decided.result.nodeResolved
                        ? 'pos.approvals.decided.resolved'
                        : 'pos.approvals.decided.pending'
                    }
                    values={{ outcome: decided.outcome }}
                  />
                </p>
              )}
              {resolved || approval === undefined ? (
                resolved && decided === undefined ? (
                  <p data-testid="approval-resolved">
                    <Msg id="pos.approvals.resolved" />
                  </p>
                ) : null
              ) : (
                <>
                  {detail.actions.decide.allowed ? null : (
                    <p className="pos-field__hint" data-testid="approval-advisory">
                      <Msg id="pos.approvals.advisory" />
                    </p>
                  )}
                  {detail.actions.decide.allowed ||
                  detail.actions.decide.reasonCode === undefined ? null : (
                    <TechnicalDetails>
                      <code className="pos-code">{detail.actions.decide.reasonCode}</code>
                    </TechnicalDetails>
                  )}
                  {open ? (
                    <DecisionDialog
                      task={detail}
                      revisions={run.revisions}
                      onClose={close}
                      onDecided={(result, outcome) => {
                        setDecided({ result, outcome });
                        setOpen(false);
                      }}
                      onRefresh={() => {
                        void task.refetch();
                      }}
                      refreshing={task.isFetching}
                    />
                  ) : (
                    <button
                      ref={trigger}
                      type="button"
                      className="pos-button pos-button--primary"
                      onClick={() => {
                        setOpen(true);
                      }}
                    >
                      <Msg id="pos.approvals.decide" />
                    </button>
                  )}
                </>
              )}
            </>
          );
        }}
      </DataBoundary>
    </section>
  );
}

function History({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const headingId = useId();
  const history = usePosQuery('getApprovalHistory', { runId });
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="approval-history">
      <h4 id={headingId} className="pos-section__title">
        <Msg id="pos.approvals.history.title" />
      </h4>
      <DataBoundary
        query={history}
        target="resource"
        isEmpty={(ok) => ok.result.items.length === 0}
        headingLevel={5}
        empty={
          <EmptyState
            headingLevel={5}
            title={<Msg id="pos.approvals.history.empty.title" />}
            description={<Msg id="pos.approvals.history.empty" />}
          />
        }
      >
        {(ok) => (
          <ul className="pos-list">
            {ok.result.items.map((record) => (
              <li
                key={record.approvalRecordId}
                className="pos-card"
                data-record={record.approvalRecordId}
                data-outcome={record.outcome}
              >
                <p className="pos-approval-line">
                  <strong>
                    <Actor display={record.actorDisplay} />
                  </strong>
                  {record.outcome === undefined ? null : (
                    <>
                      {SEP}
                      <Lozenge tone={record.outcome === 'APPROVE' ? 'done' : 'refused'}>
                        <Msg id={OUTCOME_LABELS[record.outcome]} />
                      </Lozenge>
                    </>
                  )}
                  {SEP}
                  <PosTime instant={record.decidedAt} showZone />
                </p>
                {record.commentVisible && record.comment !== undefined ? (
                  <p data-testid="approval-comment">{record.comment}</p>
                ) : record.commentVisible ? null : (
                  <p className="pos-field__hint">
                    <Msg id="pos.approvals.comment.hidden" />
                  </p>
                )}
                <TechnicalDetails>
                  <code className="pos-code">{record.countState}</code>
                </TechnicalDetails>
              </li>
            ))}
          </ul>
        )}
      </DataBoundary>
    </section>
  );
}

export function ApprovalsPanel({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element | null {
  const run = usePosQuery('getExecution', { runId });
  const view = run.data?.result;
  if (view === undefined) return null;
  const steps = view.activeSteps.filter((step) => step.nodeType === 'approval');
  return (
    <div data-testid="approvals">
      {steps.length === 0 ? (
        <EmptyState
          headingLevel={4}
          title={<Msg id="pos.approvals.none.title" />}
          description={<Msg id="pos.approvals.none" />}
        />
      ) : (
        steps.map((step) => <ApprovalCard key={step.stepId} stepId={step.stepId} run={view} />)
      )}
      <History runId={runId} />
    </div>
  );
}
