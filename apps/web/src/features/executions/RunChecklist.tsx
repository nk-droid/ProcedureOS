import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ExecutionView } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { Link } from '../../app/routing/Router.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { StepGroup, StepRow } from '../../app/ui/StepRow.js';
import { BLOCK_REASON_LABELS } from './labels.js';
import { ROW_LABELS, ROW_TONES, isPastDecision } from './checklist.js';
import type { Checklist, ChecklistRow, ChecklistStage } from './checklist.js';
import { EXECUTION_SLOTS } from './slots.js';

/*
 * "What this needs" (Run workspace, first tab): the checklist rows by stage, each a `StepRow` in
 * people's words. The viewer's own step opens with its task card (the participant slot) and, for
 * an evidence step, the way to the evidence form; nothing else repeats per row.
 */

const STAGE_TITLES: Readonly<Record<ChecklistStage, MessageId>> = {
  before: 'pos.execution.stage.before',
  decision: 'pos.execution.stage.decision',
  after: 'pos.execution.stage.after',
};

function RowDetail({ row }: { row: ChecklistRow }): React.ReactNode {
  const humanize = useHumanize();
  const { obligation, step } = row;
  if (row.stage === 'after' && row.status === 'later') {
    return <Msg id="pos.execution.row.followUpCase" />;
  }
  if ((row.status === 'done' || row.status === 'waived') && obligation?.satisfiedAt !== undefined) {
    return <PosTime instant={obligation.satisfiedAt} />;
  }
  const reason = step?.blockReasons[0];
  if (reason !== undefined) return <Msg id={BLOCK_REASON_LABELS[reason.code]} />;
  if (row.status === 'waiting' && obligation?.approvalRoleKey !== undefined) {
    return (
      <Msg
        id="pos.execution.row.waitingFor"
        values={{ role: humanize(obligation.approvalRoleKey) }}
      />
    );
  }
  if (row.status === 'waiting' && row.turn?.kind === 'review') {
    return row.turn.roleKey === undefined ? (
      <Msg id="pos.execution.row.waitingForReviewer" />
    ) : (
      <Msg id="pos.execution.row.waitingForReview" values={{ role: humanize(row.turn.roleKey) }} />
    );
  }
  if (row.turn?.kind === 'other') return <Msg id="pos.execution.row.waitingForAssignee" />;
  if (step?.dueAt !== undefined && row.status !== 'later') {
    return (
      <>
        <Msg id="pos.task.due" /> <PosTime instant={step.dueAt} />
      </>
    );
  }
  return null;
}

/** Approvals and the decision are made on the Approvals tab; someone else's row links there. */
function RowLink({ run, row }: { run: ExecutionView; row: ChecklistRow }): React.ReactNode {
  if (row.step === undefined || ['done', 'waived', 'turn'].includes(row.status)) return null;
  const label: MessageId | undefined =
    row.stage === 'decision'
      ? 'pos.execution.row.openDecision'
      : row.step.nodeType === 'approval'
        ? 'pos.execution.row.openApproval'
        : undefined;
  if (label === undefined) return null;
  return (
    <>
      {' '}
      <Link to={buildDeepLink('execution', { runId: run.runId }, { tab: 'approvals' })}>
        <Msg id={label} />
      </Link>
    </>
  );
}

/** The viewer's own approval or decision: one button to the tab where it is made. */
function DecideButton({ run, row }: { run: ExecutionView; row: ChecklistRow }): React.JSX.Element {
  return (
    <p className="pos-step__actions">
      <Link
        to={buildDeepLink('execution', { runId: run.runId }, { tab: 'approvals' })}
        className="pos-button pos-button--primary"
      >
        <Msg
          id={row.stage === 'decision' ? 'pos.overview.work.decide' : 'pos.overview.work.approve'}
        />
      </Link>
    </p>
  );
}

function Row({ run, row }: { run: ExecutionView; row: ChecklistRow }): React.JSX.Element {
  const humanize = useHumanize();
  const Task = EXECUTION_SLOTS.participantTask;
  const own = row.status === 'turn' ? row.step : undefined;
  const mine = own !== undefined;
  // The viewer checks the evidence of someone else's step; completing it stays with that person.
  const checks = row.turn?.kind === 'check';
  const decides = own?.nodeType === 'approval' || own?.nodeType === 'service_action';
  // An ongoing condition is followed in its linked case; the app has no step that closes it.
  const tracked = row.stage === 'after' && row.status === 'later' && isPastDecision(run);
  const detail = (
    <>
      <RowDetail row={row} />
      <RowLink run={run} row={row} />
    </>
  );
  const data: Record<string, string> = {
    row: row.key,
    ...(row.obligation === undefined ? {} : { obligation: row.obligation.key }),
    ...(row.step === undefined ? {} : { step: row.step.nodeId }),
  };
  return (
    <StepRow
      tone={ROW_TONES[row.status]}
      title={humanize(row.key)}
      detail={detail}
      status={<Msg id={tracked ? 'pos.execution.row.tracked' : ROW_LABELS[row.status]} />}
      expanded={mine}
      data={data}
    >
      {decides ? <DecideButton run={run} row={row} /> : null}
      {own?.nodeType === 'evidence_collection' && row.turn?.kind === 'complete' ? (
        <p className="pos-field__hint" data-testid="evidence-accepted">
          <Msg id="pos.execution.row.evidenceAccepted" />
        </p>
      ) : own?.nodeType === 'evidence_collection' ? (
        <p className="pos-step__actions">
          <Link
            to={buildDeepLink('execution', { runId: run.runId }, { tab: 'evidence' })}
            className="pos-button pos-button--primary"
          >
            <Msg
              id={checks ? 'pos.execution.row.checkEvidence' : 'pos.execution.row.addEvidence'}
            />
          </Link>
          <span className="pos-field__hint">
            <Msg
              id={checks ? 'pos.execution.row.checkEvidenceHint' : 'pos.execution.row.evidenceHint'}
            />
          </span>
        </p>
      ) : null}
      {own === undefined || checks || decides || Task === undefined
        ? null
        : Task({
            runId: run.runId,
            stepId: own.stepId,
            ...(row.turn?.kind === 'complete' ? { evidenceAccepted: true } : {}),
          })}
    </StepRow>
  );
}

export function RunChecklist({
  run,
  checklist,
}: {
  run: ExecutionView;
  checklist: Checklist;
}): React.JSX.Element {
  const headingId = useId();
  const stages = (['before', 'decision', 'after'] as const)
    .map((stage) => ({ stage, rows: checklist.rows.filter((row) => row.stage === stage) }))
    .filter((group) => group.rows.length > 0);
  const single = stages.length === 1;
  const openBefore = checklist.rows.filter(
    (row) => row.stage === 'before' && row.status !== 'done' && row.status !== 'waived',
  ).length;
  return (
    <section
      className="pos-card pos-card--flush"
      aria-labelledby={headingId}
      data-testid="steps"
      data-grouped={checklist.grouped}
    >
      <h2 id={headingId} className="pos-visually-hidden">
        <Msg id="pos.execution.needs.title" />
      </h2>
      {stages.length === 0 ? (
        <EmptyState
          headingLevel={3}
          title={<Msg id="pos.execution.steps.empty.title" />}
          description={<Msg id="pos.execution.steps.empty" />}
        />
      ) : (
        stages.map(({ stage, rows }) => {
          const counted = rows.filter((row) => row.counts);
          const done = counted.filter(
            (row) => row.status === 'done' || row.status === 'waived',
          ).length;
          const count =
            stage === 'decision' &&
            openBefore > 0 &&
            rows.every((row) => row.status === 'later') ? (
              <Msg id="pos.execution.stage.opens" values={{ count: openBefore }} />
            ) : counted.length > 0 ? (
              <Msg id="pos.ui.progress.label" values={{ done, total: counted.length }} />
            ) : undefined;
          return (
            <StepGroup
              key={stage}
              title={<Msg id={single ? 'pos.execution.stage.active' : STAGE_TITLES[stage]} />}
              {...(count === undefined ? {} : { count })}
            >
              {rows.map((row) => (
                <Row key={row.id} run={run} row={row} />
              ))}
            </StepGroup>
          );
        })
      )}
    </section>
  );
}
