import { useId, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { DEAD_LETTER_ITEM_AGGREGATE } from '@procedureos/contracts';
import type { DeadLetterItemView, DeadLetterStatus } from '@procedureos/contracts';
import { DataOriginLabel } from '@procedureos/ui-kit';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import type { CommandController } from '../../../app/state/useCommand.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import type { Notice } from '../roles/RoleAssignments.js';
import {
  DISCARD_REASON_MAX_LENGTH,
  ERROR_CLASS_LABELS,
  SOURCE_LABELS,
  STATUS_LABELS,
  discardReasonError,
} from './jobsModel.js';

/*
 * One dead-letter item (S02 `DeadLetterItemView`) and, while it is `OPEN`, its replay and discard
 * (S02 design §4.4, §5.10; `tenant.admin`). Both name the item's revision in `expected`: if another
 * admin changed it first the server answers `CONFLICT_STALE_REVISION`, shown with a refresh and
 * never sent again on its own; an item that cannot be replayed or discarded any more
 * (`PRECONDITION_FAILED`, its reason kept in the server log) is explained the same way.
 */

/** Re-reads the list; the items it now shows. */
export type DeadLetterRefresh = () => Promise<readonly DeadLetterItemView[] | undefined>;

type ItemProps = {
  item: DeadLetterItemView;
  refresh: DeadLetterRefresh;
  refreshing: boolean;
  onNotice: (notice: Notice) => void;
};

const CLOSED_BY_MESSAGE: MessageId = 'pos.admin.jobs.item.closedBy';

/**
 * After an unknown outcome: the list shows the item past the revision the user acted on, in a
 * status the command leads to. An item the list no longer shows stays unknown; sending again
 * reuses the intent key.
 */
async function reached(
  refresh: DeadLetterRefresh,
  item: DeadLetterItemView,
  statuses: readonly DeadLetterStatus[],
): Promise<boolean> {
  const now = (await refresh())?.find((entry) => entry.id === item.id);
  return now !== undefined && now.revision > item.revision && statuses.includes(now.status);
}

export function DeadLetterItem({
  item,
  refresh,
  refreshing,
  onNotice,
}: ItemProps): React.JSX.Element {
  const [discarding, setDiscarding] = useState(false);
  return (
    <li className="pos-role" data-testid="pos-dead-letter" data-status={item.status}>
      <h3 className="pos-section__title">
        <code className="pos-code">{item.task}</code>
      </h3>
      <p className="pos-role__meta">
        <span className="pos-role__tag" data-testid="pos-dead-letter-status">
          <Msg id={STATUS_LABELS[item.status]} />
        </span>{' '}
        <span className="pos-role__tag">
          <Msg id={SOURCE_LABELS[item.sourceKind]} />
        </span>{' '}
        <DataOriginLabel origin={item.dataOrigin} />
      </p>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.admin.jobs.item.error" />
        </dt>
        <dd>
          <code className="pos-code">{item.lastErrorCode}</code>{' '}
          <Msg id={ERROR_CLASS_LABELS[item.lastErrorClass]} />
        </dd>
        <dt>
          <Msg id="pos.admin.jobs.item.attempts" />
        </dt>
        <dd>{item.attempts}</dd>
        <dt>
          <Msg id="pos.admin.jobs.item.firstFailed" />
        </dt>
        <dd>
          <PosTime instant={item.firstFailedAt} />
        </dd>
        <dt>
          <Msg id="pos.admin.jobs.item.lastFailed" />
        </dt>
        <dd>
          <PosTime instant={item.lastFailedAt} />
        </dd>
        <dt>
          <Msg id="pos.admin.jobs.item.replays" />
        </dt>
        <dd>{item.replayCount}</dd>
        {item.resolvedAt === undefined ? null : (
          <>
            <dt>
              <Msg id="pos.admin.jobs.item.closed" />
            </dt>
            <dd>
              {item.resolvedBy === undefined ? (
                <PosTime instant={item.resolvedAt} />
              ) : (
                <FormattedMessage
                  id={CLOSED_BY_MESSAGE}
                  values={{
                    time: <PosTime instant={item.resolvedAt} />,
                    who: <code className="pos-code">{item.resolvedBy}</code>,
                  }}
                />
              )}
            </dd>
          </>
        )}
        {item.resolutionNote === undefined ? null : (
          <>
            <dt>
              <Msg id="pos.admin.jobs.item.discardReason" />
            </dt>
            <dd data-testid="pos-dead-letter-reason">{item.resolutionNote}</dd>
          </>
        )}
      </dl>
      <TechnicalDetails item={item} />
      {item.status !== 'OPEN' ? null : discarding ? (
        <DiscardConfirm
          item={item}
          refresh={refresh}
          refreshing={refreshing}
          onNotice={onNotice}
          onCancel={() => {
            setDiscarding(false);
          }}
        />
      ) : (
        <ReplayAction
          item={item}
          refresh={refresh}
          refreshing={refreshing}
          onNotice={onNotice}
          onDiscard={() => {
            setDiscarding(true);
          }}
        />
      )}
    </li>
  );
}

function TechnicalDetails({ item }: { item: DeadLetterItemView }): React.JSX.Element {
  const rows: readonly (readonly [MessageId, string | undefined])[] = [
    ['pos.admin.jobs.item.id', item.id],
    ['pos.admin.jobs.item.jobKey', item.jobKey],
    ['pos.admin.jobs.item.consumer', item.consumerKey],
    ['pos.admin.jobs.item.outboxEvent', item.outboxEventId],
    ['pos.admin.jobs.item.inboundEvent', item.inboundEventId],
    ['pos.admin.jobs.item.fingerprint', item.errorFingerprint],
    ['pos.admin.jobs.item.correlation', item.correlationId],
  ];
  return (
    <details className="pos-role__permissions">
      <summary>
        <Msg id="pos.admin.jobs.item.technical" />
      </summary>
      <dl className="pos-dl" data-testid="pos-dead-letter-technical">
        {rows.map(([label, value]) =>
          value === undefined ? null : <TechnicalRow key={label} label={label} value={value} />,
        )}
      </dl>
    </details>
  );
}

function TechnicalRow({ label, value }: { label: MessageId; value: string }): React.JSX.Element {
  return (
    <>
      <dt>
        <Msg id={label} />
      </dt>
      <dd>
        <code className="pos-code">{value}</code>
      </dd>
    </>
  );
}

/** Refresh after a refusal: the item's current state decides what can be done next. */
function RefusalHelp<C extends 'replayDeadLetterItem' | 'discardDeadLetterItem'>({
  command,
  refresh,
  refreshing,
}: {
  command: CommandController<C>;
  refresh: DeadLetterRefresh;
  refreshing: boolean;
}): React.JSX.Element | null {
  if (command.phase !== 'REJECTED' || command.error?.code !== 'PRECONDITION_FAILED') return null;
  return (
    <div data-testid="pos-dead-letter-refused">
      <p>
        <Msg id="pos.admin.jobs.refused" />
      </p>
      <button
        type="button"
        className="pos-button"
        aria-disabled={refreshing || undefined}
        onClick={() => {
          if (refreshing) return;
          void refresh().then(() => {
            command.reset();
          });
        }}
      >
        <Msg id="pos.admin.jobs.refresh" />
      </button>
    </div>
  );
}

function ReplayAction({
  item,
  refresh,
  refreshing,
  onNotice,
  onDiscard,
}: ItemProps & { onDiscard: () => void }): React.JSX.Element {
  const t = useT();
  const replay = useCommand('replayDeadLetterItem', {
    confirm: true,
    reconcile: () => reached(refresh, item, ['REPLAYING', 'RESOLVED']),
    onSuccess: () => {
      onNotice({ id: 'pos.admin.jobs.replay.started', values: { task: item.task } });
    },
  });
  const pending = replay.confirming || replay.submitting;
  return (
    <div className="pos-jobs__actions">
      {pending ? (
        <div
          className="pos-confirm"
          role="group"
          aria-label={t('pos.admin.jobs.replay.label', { task: item.task })}
        >
          <p className="pos-confirm__question">
            <Msg id="pos.admin.jobs.replay.question" values={{ task: item.task }} />
          </p>
          <p>
            <Msg id="pos.admin.jobs.replay.consequence" />
          </p>
          <div className="pos-form__actions">
            <button
              type="button"
              className="pos-button pos-button--primary"
              aria-disabled={replay.submitting || undefined}
              onClick={() => {
                replay.confirm();
              }}
            >
              <Msg
                id={
                  replay.submitting
                    ? 'pos.admin.jobs.replay.replaying'
                    : 'pos.admin.jobs.replay.confirm'
                }
              />
            </button>
            <button
              type="button"
              className="pos-button pos-button--subtle"
              onClick={() => {
                replay.cancel();
              }}
            >
              <Msg id="pos.admin.jobs.cancel" />
            </button>
          </div>
        </div>
      ) : (
        <div className="pos-form__actions">
          <button
            type="button"
            className="pos-button"
            onClick={() => {
              replay.submit({
                payload: { dlqId: item.id },
                expected: [
                  { aggregate: DEAD_LETTER_ITEM_AGGREGATE, id: item.id, revision: item.revision },
                ],
              });
            }}
          >
            <Msg id="pos.admin.jobs.replay" />
          </button>
          <button type="button" className="pos-button pos-button--subtle" onClick={onDiscard}>
            <Msg id="pos.admin.jobs.discard" />
          </button>
        </div>
      )}
      <CommandFeedback
        command={replay}
        headingLevel={4}
        onRefresh={() => {
          void refresh().then(() => {
            replay.reset();
          });
        }}
        refreshing={refreshing}
      />
      <RefusalHelp command={replay} refresh={refresh} refreshing={refreshing} />
    </div>
  );
}

function DiscardConfirm({
  item,
  refresh,
  refreshing,
  onNotice,
  onCancel,
}: ItemProps & { onCancel: () => void }): React.JSX.Element {
  const t = useT();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<MessageId | undefined>(undefined);
  const discard = useCommand('discardDeadLetterItem', {
    reconcile: () => reached(refresh, item, ['DISCARDED']),
    onSuccess: () => {
      onNotice({ id: 'pos.admin.jobs.discard.done', values: { task: item.task } });
    },
  });
  const serverError =
    discard.phase === 'REJECTED' && discard.error !== undefined
      ? fieldErrorsUnder(discard.error.fieldErrors, 'payload.')['reason']
      : undefined;
  const shownError = reasonError ?? serverError;
  const confirm = (): void => {
    const error = discardReasonError(reason);
    setReasonError(error);
    if (error !== undefined) return;
    discard.submit({
      payload: { dlqId: item.id, reason: reason.trim() },
      expected: [{ aggregate: DEAD_LETTER_ITEM_AGGREGATE, id: item.id, revision: item.revision }],
    });
  };
  return (
    <div
      className="pos-confirm pos-jobs__actions"
      role="group"
      aria-label={t('pos.admin.jobs.discard.label', { task: item.task })}
    >
      <p className="pos-confirm__question">
        <Msg id="pos.admin.jobs.discard.question" values={{ task: item.task }} />
      </p>
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={reasonId}>
          <Msg id="pos.admin.jobs.discard.reason" />
        </label>
        <textarea
          id={reasonId}
          name="reason"
          className="pos-input"
          rows={2}
          maxLength={DISCARD_REASON_MAX_LENGTH}
          value={reason}
          {...(shownError === undefined
            ? {}
            : { 'aria-invalid': true, 'aria-describedby': `${reasonId}-error` })}
          onChange={(event) => {
            setReason(event.target.value);
            setReasonError(undefined);
          }}
        />
        {shownError === undefined ? null : (
          <p id={`${reasonId}-error`} className="pos-field__error" data-testid="pos-field-error">
            <Msg id={shownError} />
          </p>
        )}
      </div>
      <CommandFeedback
        command={discard}
        headingLevel={4}
        onRefresh={() => {
          // Re-read the item (its revision may have moved); the reason stays typed.
          void refresh().then(() => {
            discard.reset();
          });
        }}
        refreshing={refreshing}
      />
      <RefusalHelp command={discard} refresh={refresh} refreshing={refreshing} />
      <div className="pos-form__actions">
        <button
          type="button"
          className="pos-button pos-button--primary"
          aria-disabled={discard.submitting || undefined}
          onClick={confirm}
        >
          <Msg
            id={
              discard.submitting
                ? 'pos.admin.jobs.discard.discarding'
                : 'pos.admin.jobs.discard.confirm'
            }
          />
        </button>
        <button type="button" className="pos-button pos-button--subtle" onClick={onCancel}>
          <Msg id="pos.admin.jobs.cancel" />
        </button>
      </div>
    </div>
  );
}
