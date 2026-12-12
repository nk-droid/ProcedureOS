import { useId, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { MAX_ROLE_MAPPING_MEMBERS_LISTED, ROLE_MEMBER_AGGREGATE } from '@procedureos/contracts';
import type { GetRoleMappingResult, RoleMappingMemberView } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { MEMBER_REASON_MAX_LENGTH } from './mappingModel.js';
import type { Notice } from './RoleAssignments.js';
import { PRINCIPAL_TYPE_LABELS } from './roleText.js';

/*
 * A role mapping's members (from `getRoleMapping`, oldest first; removed ones on request) and
 * their removal (`removeRoleMappingMember`, `roles.manage`, the member's revision in `expected`,
 * a reason for the audit log).
 */

const SINCE_MESSAGE: MessageId = 'pos.admin.roles.assignments.since';
const REMOVED_AT_MESSAGE: MessageId = 'pos.admin.mappings.members.removedAt';

const memberName = (member: RoleMappingMemberView): string =>
  member.displayName ?? member.principal.id;

export function MappingMembers({
  mapping,
  showRemoved,
  onShowRemoved,
  refresh,
  refreshing,
}: {
  mapping: GetRoleMappingResult;
  showRemoved: boolean;
  onShowRemoved: (show: boolean) => void;
  refresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const headingId = useId();
  const [notice, setNotice] = useState<Notice | null>(null);
  return (
    <section className="pos-mapping__members" aria-labelledby={headingId}>
      <h4 id={headingId} className="pos-section__title">
        <Msg id="pos.admin.mappings.members" />
      </h4>
      <label className="pos-candidates__option">
        <input
          type="checkbox"
          name="includeRemovedMembers"
          checked={showRemoved}
          onChange={(event) => {
            onShowRemoved(event.target.checked);
          }}
        />{' '}
        <Msg id="pos.admin.mappings.members.showRemoved" />
      </label>
      <p role="status" className="pos-form__status">
        {notice === null ? null : (
          <Msg id={notice.id} {...(notice.values === undefined ? {} : { values: notice.values })} />
        )}
      </p>
      {mapping.members.length === 0 ? (
        <p>
          <Msg id="pos.admin.mappings.members.empty" />
        </p>
      ) : (
        <ul className="pos-role__holders">
          {mapping.members.map((member) => (
            <MemberRow
              key={member.id}
              mapping={mapping}
              member={member}
              onRemoved={setNotice}
              refresh={refresh}
              refreshing={refreshing}
            />
          ))}
        </ul>
      )}
      {mapping.membersTruncated ? (
        <p className="pos-field__hint">
          <Msg
            id="pos.admin.mappings.members.truncated"
            values={{ count: MAX_ROLE_MAPPING_MEMBERS_LISTED }}
          />
        </p>
      ) : null}
    </section>
  );
}

function MemberRow({
  mapping,
  member,
  onRemoved,
  refresh,
  refreshing,
}: {
  mapping: GetRoleMappingResult;
  member: RoleMappingMemberView;
  onRemoved: (notice: Notice) => void;
  refresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const removed = member.status === 'REVOKED';
  return (
    <li className="pos-role__holder" data-testid="pos-mapping-member">
      <div className="pos-role__holder-main">
        <span className="pos-role__holder-name">
          {member.displayName ?? <code className="pos-code">{member.principal.id}</code>}
        </span>{' '}
        <span className="pos-role__tag">
          <Msg id={PRINCIPAL_TYPE_LABELS[member.principal.type]} />
        </span>
        {member.memberDecisionGrant ? (
          <>
            {' '}
            <span className="pos-role__tag">
              <Msg id="pos.admin.mappings.members.decisionGrant" />
            </span>
          </>
        ) : null}
        {removed ? (
          <>
            {' '}
            <span className="pos-role__tag">
              <Msg id="pos.admin.mappings.members.removed" />
            </span>
          </>
        ) : member.effective ? null : (
          <>
            {' '}
            <span className="pos-role__tag">
              <Msg id="pos.admin.roles.assignments.notInEffect" />
            </span>
          </>
        )}
      </div>
      <p className="pos-role__holder-meta">
        {member.validUntil === undefined ? (
          <FormattedMessage
            id={SINCE_MESSAGE}
            values={{ from: <PosTime instant={member.validFrom} /> }}
          />
        ) : (
          <PosTime instant={member.validFrom} variant="interval" until={member.validUntil} />
        )}
        {member.revokedAt === undefined ? null : (
          <>
            {' '}
            <FormattedMessage
              id={REMOVED_AT_MESSAGE}
              values={{ time: <PosTime instant={member.revokedAt} /> }}
            />
          </>
        )}
      </p>
      {removed ? null : confirming ? (
        <RemoveMemberConfirm
          mapping={mapping}
          member={member}
          onCancel={() => {
            setConfirming(false);
          }}
          onRemoved={onRemoved}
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

/** The confirm step of a removal: the reason goes to the audit log. */
function RemoveMemberConfirm({
  mapping,
  member,
  onCancel,
  onRemoved,
  refresh,
  refreshing,
}: {
  mapping: GetRoleMappingResult;
  member: RoleMappingMemberView;
  onCancel: () => void;
  onRemoved: (notice: Notice) => void;
  refresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const t = useT();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [missingReason, setMissingReason] = useState(false);
  const name = memberName(member);
  const remove = useCommand('removeRoleMappingMember', {
    onSuccess: () => {
      onRemoved({
        id: 'pos.admin.mappings.members.removedNotice',
        values: { name, mapping: mapping.name },
      });
    },
  });
  const confirm = (): void => {
    const trimmed = reason.trim();
    if (trimmed === '') {
      setMissingReason(true);
      return;
    }
    remove.submit({
      payload: { roleMemberId: member.id, reason: trimmed },
      expected: [{ aggregate: ROLE_MEMBER_AGGREGATE, id: member.id, revision: member.revision }],
    });
  };
  return (
    <div
      className="pos-confirm"
      role="group"
      aria-label={t('pos.admin.roles.revoke.confirm.label', { name })}
    >
      <p className="pos-confirm__question">
        <Msg id="pos.admin.mappings.members.question" values={{ name, mapping: mapping.name }} />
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
          maxLength={MEMBER_REASON_MAX_LENGTH}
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
        command={remove}
        headingLevel={5}
        onRefresh={() => {
          // Re-read the member (its revision may have moved); the reason stays typed.
          refresh();
          remove.reset();
        }}
        refreshing={refreshing}
      />
      <div className="pos-form__actions">
        <button
          type="button"
          className="pos-button pos-button--primary"
          aria-disabled={remove.submitting || undefined}
          onClick={confirm}
        >
          <Msg
            id={
              remove.submitting
                ? 'pos.admin.roles.revoke.removing'
                : 'pos.admin.mappings.members.confirm'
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
