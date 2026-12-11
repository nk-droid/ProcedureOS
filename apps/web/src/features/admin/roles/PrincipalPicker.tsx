import { useEffect, useId, useState } from 'react';
import type { RolePrincipal, SearchPrincipalsResult } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { PRINCIPAL_TYPE_LABELS } from './roleText.js';

/*
 * Finds a person or an Atlassian group with S03 `searchPrincipals` (`roles.manage`): the tenant
 * directory, plus Atlassian searched as the caller. Role assignment and role-mapping membership
 * both pick their grantee here; the caller owns the typed text and the selection.
 */

/** `searchPrincipals` accepts 2–64 characters. */
export const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 64;
export const SEARCH_DEBOUNCE_MS = 300;

export type Candidate = {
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

export type PrincipalPickerProps = {
  readonly text: string;
  /** The user typed: the caller clears its selection. */
  readonly onTextChange: (text: string) => void;
  readonly selected: Candidate | null;
  readonly onSelect: (candidate: Candidate) => void;
  /** A server field error about the chosen principal. */
  readonly error?: MessageId | undefined;
};

export function PrincipalPicker({
  text,
  onTextChange,
  selected,
  onSelect,
  error,
}: PrincipalPickerProps): React.JSX.Element {
  const searchId = useId();
  const hintId = `${searchId}-hint`;
  const errorId = `${searchId}-error`;
  const query = useDebounced(text.trim(), SEARCH_DEBOUNCE_MS);
  const searching = query.length >= MIN_QUERY_LENGTH;
  const search = usePosQuery('searchPrincipals', { query }, { enabled: searching });
  return (
    <>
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
          aria-describedby={error === undefined ? hintId : `${hintId} ${errorId}`}
          {...(error === undefined ? {} : { 'aria-invalid': true })}
          value={text}
          onChange={(event) => {
            onTextChange(event.target.value);
          }}
        />
        <p id={hintId} className="pos-field__hint">
          <Msg id="pos.admin.roles.assign.searchHint" />
        </p>
        {error === undefined ? null : (
          <p id={errorId} className="pos-field__error" data-testid="pos-field-error">
            <Msg id={error} />
          </p>
        )}
      </div>
      {searching ? (
        <DataBoundary query={search} target="area" headingLevel={4}>
          {(ok) => <Candidates result={ok.result} selected={selected} onSelect={onSelect} />}
        </DataBoundary>
      ) : null}
    </>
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
