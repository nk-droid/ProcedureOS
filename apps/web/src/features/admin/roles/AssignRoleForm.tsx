import { useState } from 'react';
import type { FormEvent } from 'react';
import type { RoleView } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { PrincipalPicker } from './PrincipalPicker.js';
import type { Candidate } from './PrincipalPicker.js';
import type { Notice } from './RoleAssignments.js';
import { useRoleName } from './roleText.js';

/*
 * Assigns a role to a person or an Atlassian group found with S03 `searchPrincipals`
 * (`PrincipalPicker`). `assignRole` names the grantee in `principal`, an identity field the
 * command schema itself declares, so it is allowed through the payload guard for this command
 * only (S17-DR-007). The server decides eligibility and separation of duties; its refusals show
 * here.
 */

export function AssignRoleForm({ role }: { role: RoleView }): React.JSX.Element {
  const t = useT();
  const roleName = useRoleName();
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const assign = useCommand('assignRole', {
    onSuccess: (ok) => {
      const name = selected?.name ?? '';
      setNotice({
        id:
          ok?.result.created === false
            ? 'pos.admin.roles.assign.already'
            : 'pos.admin.roles.assign.done',
        values: { name, role: roleName(role) },
      });
      setSelected(null);
      setText('');
    },
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (selected === null) return;
    setNotice(null);
    assign.submit({
      payload: { roleKey: role.key, principal: selected.principal },
      allowFields: ['principal'],
    });
  };

  return (
    <form
      className="pos-form pos-assign"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.admin.roles.assign.label', { role: roleName(role) })}
    >
      <PrincipalPicker
        text={text}
        onTextChange={(value) => {
          setText(value);
          setSelected(null);
          if (assign.phase !== 'SUBMITTING' && assign.phase !== 'IDLE') assign.reset();
        }}
        selected={selected}
        onSelect={(candidate) => {
          setSelected(candidate);
          if (assign.phase !== 'SUBMITTING' && assign.phase !== 'IDLE') assign.reset();
        }}
      />
      <CommandFeedback command={assign} headingLevel={4} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={selected === null || assign.submitting || undefined}
        >
          <Msg
            id={
              assign.submitting
                ? 'pos.admin.roles.assign.assigning'
                : 'pos.admin.roles.assign.submit'
            }
          />
        </button>
        <p role="status" className="pos-form__status">
          {notice === null ? null : (
            <Msg
              id={notice.id}
              {...(notice.values === undefined ? {} : { values: notice.values })}
            />
          )}
        </p>
      </div>
    </form>
  );
}
