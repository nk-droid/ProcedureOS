import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { RUNTIME_AGGREGATES } from '@procedureos/contracts';
import type { CompleteStepResult, ExecutionRevisions, PrefixedId } from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import type { TaskDetailView } from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { FormRenderer } from './FormRenderer.js';
import { formErrors, initialValues, toInputs } from './formModel.js';
import type { FieldValue, FormValues } from './formModel.js';

/*
 * The participant's task (T17-022 thin): what the step is, its form, submit, and the closed state.
 * Whether the caller may act is the server's answer (`actions.complete`), shown with its reason;
 * the screen holds no authorization rule. Technical identifiers sit behind "Technical details"
 * (S17-AC-011). The form keeps what the user typed through every rejection.
 */

/**
 * An evidence-collection step: while it is `collecting`, "Add evidence" comes first and completing
 * the step is the quieter button; once the evidence is `accepted`, completing it is the main one.
 */
type EvidenceStep = 'collecting' | 'accepted';

const CLOSED_STATES = ['COMPLETED', 'SKIPPED', 'WAIVED', 'CANCELLED', 'FAILED'];

function ClosedState({ result }: { result?: CompleteStepResult }): React.JSX.Element {
  return (
    <p role="status" data-testid="task-closed">
      <Msg id="pos.task.closed" />
      {result === undefined ? null : (
        <>
          {' '}
          <Msg id="pos.task.closed.run" />{' '}
          <StatusBadge domain="execution" value={result.runState} />
        </>
      )}
    </p>
  );
}

function TechnicalDetails({ task }: { task: TaskDetailView }): React.JSX.Element {
  return (
    <details className="pos-details" data-testid="task-technical">
      <summary>
        <Msg id="pos.task.technical" />
      </summary>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.task.technical.node" />
        </dt>
        <dd>
          <code className="pos-code">{task.nodeId}</code>
        </dd>
        <dt>
          <Msg id="pos.task.technical.step" />
        </dt>
        <dd>
          <code className="pos-code">{task.stepId}</code>
        </dd>
        <dt>
          <Msg id="pos.task.technical.revision" />
        </dt>
        <dd>{task.stepRevision}</dd>
      </dl>
    </details>
  );
}

function TaskForm({
  task,
  revisions,
  onCompleted,
  evidenceStep,
}: {
  task: TaskDetailView;
  revisions: ExecutionRevisions;
  onCompleted: (result: CompleteStepResult) => void;
  evidenceStep: EvidenceStep | undefined;
}): React.JSX.Element {
  const t = useT();
  const definition = task.form?.definition ?? { schemaVersion: '1' as const, fields: [] };
  const [values, setValues] = useState<FormValues>(() => initialValues(definition));
  const complete = useCommand('completeStep', {
    onSuccess: (ok) => {
      if (ok !== undefined) onCompleted(ok.result);
    },
  });
  const start = useCommand('startStep');
  const rejected = complete.phase === 'REJECTED' && complete.error?.code === 'VALIDATION_FAILED';
  const errors = formErrors(definition, rejected ? complete.error.fieldErrors : []);
  const summaryId = useId();
  const canAct = task.actions.complete.allowed;
  const needsStart = task.state === 'READY';

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!canAct || needsStart || complete.submitting) return;
    complete.submit({
      payload: {
        runId: task.runId,
        stepId: task.stepId,
        inputs: toInputs(definition, values),
        expectedRevisions: {
          decisionRevision: revisions.decision,
          obligationRevision: revisions.obligation,
        },
      },
      expected: [
        { aggregate: RUNTIME_AGGREGATES.step, id: task.stepId, revision: task.stepRevision },
      ],
    });
  };

  return (
    <form
      className="pos-form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.task.form', { title: task.title })}
      aria-describedby={errors.general.length > 0 ? summaryId : undefined}
    >
      {canAct ? null : (
        <p role="note" data-testid="task-not-actionable">
          <Msg id="pos.task.cannotAct" />
          {task.actions.complete.reasonCode === undefined ? null : (
            <>
              {' '}
              <code className="pos-code">{task.actions.complete.reasonCode}</code>
            </>
          )}
        </p>
      )}
      {needsStart && canAct ? (
        <>
          <p>
            <Msg id="pos.task.needsStart" />
          </p>
          <button
            type="button"
            className="pos-button pos-button--primary"
            aria-disabled={start.submitting || undefined}
            onClick={() => {
              if (start.submitting) return;
              start.submit({
                payload: { runId: task.runId, stepId: task.stepId },
                expected: [
                  {
                    aggregate: RUNTIME_AGGREGATES.step,
                    id: task.stepId,
                    revision: task.stepRevision,
                  },
                ],
              });
            }}
          >
            <Msg id="pos.task.start" />
          </button>
          <CommandFeedback command={start} headingLevel={5} />
        </>
      ) : (
        <>
          <FormRenderer
            definition={definition}
            values={values}
            errors={errors}
            disabled={!canAct || complete.submitting}
            onChange={(key: string, value: FieldValue) => {
              setValues((previous) => ({ ...previous, [key]: value }));
            }}
          />
          {errors.general.length === 0 ? null : (
            <ul id={summaryId} role="alert" className="pos-field__error">
              {errors.general.map((id) => (
                <li key={id}>
                  <Msg id={id} />
                </li>
              ))}
            </ul>
          )}
          {rejected ? null : <CommandFeedback command={complete} headingLevel={5} />}
          {rejected ? (
            <p role="alert" className="pos-field__error">
              <Msg id="pos.task.validationSummary" />
            </p>
          ) : null}
          <div className="pos-form__actions">
            <button
              type="submit"
              className={
                evidenceStep === 'collecting' ? 'pos-button' : 'pos-button pos-button--primary'
              }
              aria-disabled={!canAct || complete.submitting || undefined}
            >
              <Msg
                id={
                  complete.submitting
                    ? 'pos.task.submitting'
                    : evidenceStep !== undefined
                      ? 'pos.task.markComplete'
                      : 'pos.task.submit'
                }
              />
            </button>
          </div>
        </>
      )}
    </form>
  );
}

export function TaskCard({
  stepId,
  revisions,
  closedResult,
  onCompleted,
  inRow = false,
  evidenceStep,
}: {
  /** Shown inside a checklist row, which already carries the title, state and details. */
  inRow?: boolean;
  evidenceStep?: EvidenceStep;
  stepId: PrefixedId<'stp'>;
  revisions: ExecutionRevisions;
  closedResult?: CompleteStepResult;
  onCompleted: (result: CompleteStepResult) => void;
}): React.JSX.Element {
  const headingId = useId();
  const task = usePosQuery('getTaskDetail', { stepId });
  return (
    <section
      className={inRow ? 'pos-task--row' : 'pos-card'}
      {...(inRow ? {} : { 'aria-labelledby': headingId })}
      data-testid="participant-task"
      data-step={stepId}
    >
      <DataBoundary query={task} target="resource" headingLevel={4}>
        {(ok) => {
          const detail = ok.result;
          const closed = closedResult !== undefined || CLOSED_STATES.includes(detail.state);
          return (
            <>
              {inRow ? null : (
                <>
                  <h4 id={headingId} className="pos-source__title">
                    {detail.title}
                  </h4>
                  <p className="pos-source__meta">
                    <StatusBadge domain="step" value={detail.state} />
                    {detail.dueAt === undefined ? null : (
                      <>
                        {' '}
                        <Msg id="pos.task.due" /> <PosTime instant={detail.dueAt} />
                      </>
                    )}
                  </p>
                </>
              )}
              {detail.instructions === undefined ? null : <p>{detail.instructions}</p>}
              {closed ? (
                <ClosedState {...(closedResult === undefined ? {} : { result: closedResult })} />
              ) : (
                <TaskForm
                  key={detail.stepRevision}
                  task={detail}
                  revisions={revisions}
                  onCompleted={onCompleted}
                  evidenceStep={evidenceStep}
                />
              )}
              {inRow ? null : <TechnicalDetails task={detail} />}
            </>
          );
        }}
      </DataBoundary>
    </section>
  );
}
