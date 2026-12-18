import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { ErrorState, StaleState } from '@procedureos/ui-kit';
import type { StateHeadingLevel } from '@procedureos/ui-kit';
import type { CommandName } from '../bridge/operations.js';
import { Msg } from '../i18n/Msg.js';
import type { MessageId } from '../i18n/messages.js';
import { useRequiredRoleName } from '../ui/ErrorState.js';
import { refusalCopy, refusalReasons } from './refusalCopy.js';
import type { CommandController } from './useCommand.js';

/*
 * What a command's outcome looks like after the user acted (design §5.1.2, §7). Every panel here
 * follows a user action, so it is announced. None of them uses a success tone: an unknown or
 * pending outcome is not a success (S17-DR-027).
 */

type FeedbackProps<C extends CommandName> = {
  command: CommandController<C>;
  headingLevel?: StateHeadingLevel;
};

/**
 * No answer arrived (timeout, network, unreadable response). The command may have been applied,
 * so the UI re-reads the aggregate (`check`) and only ever sends the same intent again (`retry`,
 * same intent key); the form keeps the user's input.
 */
export function OutcomeUnknown<C extends CommandName>({
  command,
  headingLevel = 3,
}: FeedbackProps<C>): React.JSX.Element {
  return (
    <ErrorState
      tone="warning"
      announce
      headingLevel={headingLevel}
      title={<Msg id="pos.state.outcomeUnknown.title" />}
      message={<Msg id="pos.command.outcomeUnknown" />}
      remediation={
        command.checking ? (
          <span role="status">
            <Msg id="pos.command.checking" />
          </span>
        ) : undefined
      }
      {...(command.view?.correlationId === undefined
        ? {}
        : { correlationId: command.view.correlationId })}
      actions={
        <button
          type="button"
          className="pos-button"
          onClick={() => {
            command.retry();
          }}
        >
          <Msg id="pos.command.sendAgain" />
        </button>
      }
    />
  );
}

/** `EXTERNAL_RESULT_UNKNOWN` (202): accepted, the connected product has not confirmed it yet. */
export function AcceptedPending<C extends CommandName>({
  command,
  headingLevel = 3,
}: FeedbackProps<C>): React.JSX.Element {
  return (
    <ErrorState
      tone="warning"
      announce
      headingLevel={headingLevel}
      title={<Msg id="pos.state.acceptedPending.title" />}
      message={<Msg id="pos.command.acceptedPending" />}
      {...(command.view?.correlationId === undefined
        ? {}
        : { correlationId: command.view.correlationId })}
    />
  );
}

export type CommandFeedbackProps<C extends CommandName> = FeedbackProps<C> & {
  /** Re-reads the record after a stale revision; the form keeps its input (S17-DR-026). */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Extra actions on a definite rejection. */
  actions?: ReactNode;
  /**
   * Words an owner reason (`CUSTOM:<REASON>`) of this command. A worded reason is the panel's
   * body; a reason without wording stays visible as its code under "Technical details".
   */
  reasonText?: (reason: string) => MessageId | undefined;
};

/**
 * The panel for the command's phase: rejected (mapped per §7; a stale revision offers a refresh
 * and keeps the input), outcome unknown, or accepted-pending. Nothing for idle, confirming,
 * submitting or succeeded: the caller renders those. A refusal names its rule (`refusalCopy`) and
 * the server's reason; the code, reasons and correlation ID are folded into "Technical details".
 */
export function CommandFeedback<C extends CommandName>({
  command,
  headingLevel = 3,
  onRefresh,
  refreshing = false,
  actions,
  reasonText,
}: CommandFeedbackProps<C>): React.JSX.Element | null {
  const roleName = useRequiredRoleName();
  switch (command.phase) {
    case 'IDLE':
    case 'CONFIRMING':
    case 'SUBMITTING':
    case 'SUCCEEDED':
      return null;
    case 'OUTCOME_UNKNOWN':
      return <OutcomeUnknown command={command} headingLevel={headingLevel} />;
    case 'ACCEPTED_PENDING':
      return <AcceptedPending command={command} headingLevel={headingLevel} />;
    case 'REJECTED':
      break;
  }
  const { error, view } = command;
  if (error === undefined || view === undefined) return null;
  if (view.state === 'STALE' && onRefresh !== undefined) {
    return (
      <StaleState
        kind={error.code === 'DECISION_SUPERSEDED' ? 'CONTEXT_STALE' : 'RECORD_CHANGED'}
        onRefresh={onRefresh}
        refreshing={refreshing}
        inputKept
        announce
        headingLevel={headingLevel}
      />
    );
  }
  const copy = refusalCopy(command.name, error);
  const reasons = refusalReasons(error);
  const worded = [
    ...new Set(
      reasons.flatMap((reason) => {
        const id = reasonText?.(reason);
        return id === undefined ? [] : [id];
      }),
    ),
  ];
  const role = view.state === 'PERMISSION_DENIED' ? roleName(error) : undefined;
  return (
    <ErrorState
      tone={view.state === 'ERROR' ? 'danger' : 'warning'}
      announce
      headingLevel={headingLevel}
      title={<Msg id={copy?.titleId ?? view.titleId} />}
      message={
        worded.length > 0 ? (
          <span data-testid="refusal-reason">
            {worded.map((id, index) => (
              <Fragment key={id}>
                {index === 0 ? null : ' '}
                <Msg id={id} />
              </Fragment>
            ))}
          </span>
        ) : (
          <>
            <Msg id={copy?.messageId ?? view.messageId} />
            {role === undefined ? null : (
              <>
                {' '}
                <Msg id="pos.state.permissionDenied.requiredRole" values={{ role }} />
              </>
            )}
          </>
        )
      }
      {...(view.remediationId === undefined
        ? {}
        : { remediation: <Msg id={view.remediationId} /> })}
      {...(view.correlationId === undefined ? {} : { correlationId: view.correlationId })}
      details={
        <code className="pos-code" data-testid="refusal-code">
          {[error.code, ...reasons].join(' · ')}
        </code>
      }
      {...(actions === undefined ? {} : { actions })}
    />
  );
}
