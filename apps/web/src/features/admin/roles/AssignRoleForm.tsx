import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { RolePrincipal, RoleView, SearchPrincipalsResult } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import type { Notice } from './RoleAssignments.js';
import { PRINCIPAL_TYPE_LABELS, useRoleName } from './roleText.js';

/*
 * Assigns a role to a person or an Atlassian group found with S03 `searchPrincipals` (the
 * tenant directory, plus Atlassian as the caller). `assignRole` names the grantee in `principal`,
 * an identity field the command schema itself declares, so it is allowed through the payload
 * guard for this command only (S17-DR-007). The server decides eligibility and separation of
 * duties; its refusals show here.
 */

/** `searchPrincipals` accepts 2–64 characters. */
export const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 64;
export const SEARCH_DEBOUNCE_MS = 300;

type Candidate = {
  readonly principal: RolePrincipal;
  readonly name: string;
  readonly inactive: boolean;
};

function candidatesOf(result: SearchPrincipalsResult): readonly Candidate[] {
  return [
    ...result.users.map((user) => ({
      principal: { type: 'USER' as const, id: user.accountId },
      name: user.displayName ?? user.accountId,
      inactive: user.active === false,
    })),
    ...result.groups.map((group) => ({
      principal: { type: 'GROUP' as const, id: group.groupId },
      name: group.displayName ?? group.groupId,
      inactive: false,
    })),
  ];
}

const keyOf = (principal: RolePrincipal): string => `${principal.type}:${principal.id}`;

function useDebounced(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);
  return debounced;
}

export function AssignRoleForm({ role }: { role: RoleView }): React.JSX.Element {
  const t = useT();
  const roleName = useRoleName();
  const searchId = useId();
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const query = useDebounced(text.trim(), SEARCH_DEBOUNCE_MS);
  const searching = query.length >= MIN_QUERY_LENGTH;
  const search = usePosQuery('searchPrincipals', { query }, { enabled: searching });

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
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={searchId}>
          <Msg id="pos.admin.roles.assign.search" />
        </label>
        <input
          id={searchId}
          className="pos-input"
          type="search"
          name="principalSearch"
          maxLength={MAX_QUERY_LENGTH}
          autoComplete="off"
          aria-describedby={`${searchId}-hint`}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setSelected(null);
            if (assign.phase !== 'SUBMITTING' && assign.phase !== 'IDLE') assign.reset();
          }}
        />
        <p id={`${searchId}-hint`} className="pos-field__hint">
          <Msg id="pos.admin.roles.assign.searchHint" />
        </p>
      </div>
      {searching ? (
        <DataBoundary query={search} target="area" headingLevel={4}>
          {(ok) => (
            <Candidates
              result={ok.result}
              selected={selected}
              onSelect={(candidate) => {
                setSelected(candidate);
                if (assign.phase !== 'SUBMITTING' && assign.phase !== 'IDLE') assign.reset();
              }}
            />
          )}
        </DataBoundary>
      ) : null}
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

function Candidates({
  result,
  selected,
  onSelect,
}: {
  result: SearchPrincipalsResult;
  selected: Candidate | null;
  onSelect: (candidate: Candidate) => void;
}): React.JSX.Element {
  const t = useT();
  const groupName = useId();
  const candidates = candidatesOf(result);
  return (
    <fieldset className="pos-candidates">
      <legend className="pos-field__label">
        <Msg id="pos.admin.roles.assign.matches" />
      </legend>
      {result.atlassian === 'UNAVAILABLE' ? (
        <p className="pos-field__hint" data-testid="pos-search-partial">
          <Msg id="pos.admin.roles.assign.atlassianUnavailable" />
        </p>
      ) : null}
      {candidates.length === 0 ? (
        <p>
          <Msg id="pos.admin.roles.assign.noMatches" />
        </p>
      ) : (
        <ul className="pos-candidates__list">
          {candidates.map((candidate) => {
            const key = keyOf(candidate.principal);
            return (
              <li key={key}>
                <label className="pos-candidates__option">
                  <input
                    type="radio"
                    name={groupName}
                    value={key}
                    checked={selected !== null && keyOf(selected.principal) === key}
                    onChange={() => {
                      onSelect(candidate);
                    }}
                  />{' '}
                  {candidate.name}{' '}
                  <span className="pos-role__tag">
                    {t(PRINCIPAL_TYPE_LABELS[candidate.principal.type])}
                  </span>
                  {candidate.inactive ? (
                    <>
                      {' '}
                      <span className="pos-role__tag">
                        <Msg id="pos.admin.roles.assign.inactive" />
                      </span>
                    </>
                  ) : null}
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}
