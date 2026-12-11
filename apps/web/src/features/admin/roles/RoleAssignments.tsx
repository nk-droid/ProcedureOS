import { useId, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import type { RoleAssignmentView, RoleView } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import type { MessageValues } from '../../../app/i18n/Msg.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { PRINCIPAL_TYPE_LABELS, scopeLabel, useRoleName } from './roleText.js';

/*
 * A role's assignments (S03 `listRoleAssignments`, `roles.manage`) and their revocation
 * (`revokeRoleAssignment`, with the assignment's revision in `expected`). The server refuses to
 * revoke the last active administrator (`pos.iam.lastAdmin`); that refusal shows in the row.
 */

const PAGE_STEP = 50;
/** The page size cap (contracts `MAX_PAGE_LIMIT`). */
const MAX_LIMIT = 200;
const REASON_MAX_LENGTH = 500;
const SINCE_MESSAGE: MessageId = 'pos.admin.roles.assignments.since';

export type Notice = { readonly id: MessageId; readonly values?: MessageValues };

function holderName(assignment: RoleAssignmentView): string {
  return assignment.displayName ?? assignment.principal.id;
}

export function RoleAssignments({ role }: { role: RoleView }): React.JSX.Element {
  const [limit, setLimit] = useState(PAGE_STEP);
  const [notice, setNotice] = useState<Notice | null>(null);
  const assignments = usePosQuery(
    'listRoleAssignments',
    { roleKey: role.key },
    { page: { limit } },
  );
  return (
    <div className="pos-role__assignments">
      <p role="status" className="pos-form__status">
        {notice === null ? null : (
          <Msg id={notice.id} {...(notice.values === undefined ? {} : { values: notice.values })} />
        )}
      </p>
      <DataBoundary
        query={assignments}
        target="area"
        headingLevel={4}
        isEmpty={(ok) => ok.result.items.length === 0}
        empty={
          <EmptyState headingLevel={4} title={<Msg id="pos.admin.roles.assignments.empty" />} />
        }
      >
        {(ok) => (
          <>
            <ul className="pos-role__holders">
              {ok.result.items.map((assignment) => (
                <AssignmentRow
                  key={assignment.id}
                  role={role}
                  assignment={assignment}
                  onRevoked={setNotice}
                  refresh={() => {
                    void assignments.refetch();
                  }}
                  refreshing={assignments.isFetching}
                />
              ))}
            </ul>
            {ok.result.nextCursor === undefined ? null : limit < MAX_LIMIT ? (
              <button
                type="button"
                className="pos-button"
                onClick={() => {
                  setLimit((current) => Math.min(current + PAGE_STEP, MAX_LIMIT));
                }}
              >
                <Msg id="pos.admin.roles.assignments.more" />
              </button>
            ) : (
              <p className="pos-field__hint">
                <Msg id="pos.admin.roles.assignments.truncated" values={{ count: MAX_LIMIT }} />
              </p>
            )}
          </>
        )}
      </DataBoundary>
    </div>
  );
}

function AssignmentRow({
  role,
  assignment,
  onRevoked,
  refresh,
  refreshing,
}: {
  role: RoleView;
  assignment: RoleAssignmentView;
  onRevoked: (notice: Notice) => void;
  refresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const scope = scopeLabel(assignment.scope);
  return (
    <li className="pos-role__holder" data-testid="pos-role-assignment">
      <div className="pos-role__holder-main">
        <span className="pos-role__holder-name">
          {assignment.displayName ?? <code className="pos-code">{assignment.principal.id}</code>}
        </span>{' '}
        <span className="pos-role__tag">
          <Msg id={PRINCIPAL_TYPE_LABELS[assignment.principal.type]} />
        </span>
        {assignment.effective ? null : (
          <>
            {' '}
            <span className="pos-role__tag">
              <Msg id="pos.admin.roles.assignments.notInEffect" />
            </span>
          </>
        )}
      </div>
      <p className="pos-role__holder-meta">
        <Msg id={scope.id} {...(scope.values === undefined ? {} : { values: scope.values })} />{' '}
        {assignment.validUntil === undefined ? (
          <FormattedMessage
            id={SINCE_MESSAGE}
            values={{ from: <PosTime instant={assignment.validFrom} /> }}
          />
        ) : (
          <PosTime
            instant={assignment.validFrom}
            variant="interval"
            until={assignment.validUntil}
          />
        )}
      </p>
      {confirming ? (
        <RevokeConfirm
          role={role}
          assignment={assignment}
          onCancel={() => {
            setConfirming(false);
          }}
          onRevoked={onRevoked}
          refresh={refresh}
          refreshing={refreshing}
        />
      ) : (
        <button
          type="button"
          className="pos-button"
          onClick={() => {
            setConfirming(true);
          }}
        >
          <Msg id="pos.admin.roles.revoke" />
        </button>
      )}
    </li>
  );
}

/** The confirm step of a revocation: the reason goes to the audit log (S03-DR-029). */
function RevokeConfirm({
  role,
  assignment,
  onCancel,
  onRevoked,
  refresh,
  refreshing,
}: {
  role: RoleView;
  assignment: RoleAssignmentView;
  onCancel: () => void;
  onRevoked: (notice: Notice) => void;
  refresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const t = useT();
  const roleName = useRoleName();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [missingReason, setMissingReason] = useState(false);
  const name = holderName(assignment);
  const revoke = useCommand('revokeRoleAssignment', {
    onSuccess: () => {
      onRevoked({ id: 'pos.admin.roles.revoked', values: { name, role: roleName(role) } });
    },
  });
  const confirm = (): void => {
    const trimmed = reason.trim();
    if (trimmed === '') {
      setMissingReason(true);
      return;
    }
    revoke.submit({
      payload: { roleMemberId: assignment.id, reason: trimmed },
      expected: [{ aggregate: 'role_member', id: assignment.id, revision: assignment.revision }],
    });
  };
  return (
    <div
      className="pos-confirm"
      role="group"
      aria-label={t('pos.admin.roles.revoke.confirm.label', { name })}
    >
      <p className="pos-confirm__question">
        <Msg id="pos.admin.roles.revoke.question" values={{ name, role: roleName(role) }} />
      </p>
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={reasonId}>
          <Msg id="pos.admin.roles.revoke.reason" />
        </label>
        <textarea
          id={reasonId}
          name="reason"
          className="pos-input"
          rows={2}
          maxLength={REASON_MAX_LENGTH}
          value={reason}
          {...(missingReason
            ? { 'aria-invalid': true, 'aria-describedby': `${reasonId}-error` }
            : {})}
          onChange={(event) => {
            setReason(event.target.value);
            setMissingReason(false);
          }}
        />
        {missingReason ? (
          <p id={`${reasonId}-error`} className="pos-field__error" data-testid="pos-field-error">
            <Msg id="pos.validation.required" />
          </p>
        ) : null}
      </div>
      <CommandFeedback
        command={revoke}
        headingLevel={4}
        onRefresh={() => {
          // Re-read the assignment (its revision may have moved); the reason stays typed.
          refresh();
          revoke.reset();
        }}
        refreshing={refreshing}
      />
      <div className="pos-form__actions">
        <button
          type="button"
          className="pos-button pos-button--primary"
          aria-disabled={revoke.submitting || undefined}
          onClick={confirm}
        >
          <Msg
            id={
              revoke.submitting
                ? 'pos.admin.roles.revoke.removing'
                : 'pos.admin.roles.revoke.confirm'
            }
          />
        </button>
        <button type="button" className="pos-button pos-button--subtle" onClick={onCancel}>
          <Msg id="pos.admin.roles.cancel" />
        </button>
      </div>
    </div>
  );
}
