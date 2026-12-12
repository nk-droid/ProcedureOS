import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useIntl } from 'react-intl';
import type { AddRoleMappingMemberPayload, GetRoleMappingResult } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { inputTimeZone, wallTimeToInstant } from '../../../app/i18n/zonedTime.js';
import { fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { MappingField } from './MappingFields.js';
import { mappingFieldErrorMessage } from './mappingModel.js';
import { PrincipalPicker } from './PrincipalPicker.js';
import type { Candidate } from './PrincipalPicker.js';
import type { Notice } from './RoleAssignments.js';

/*
 * Adds a person or an Atlassian group to a role mapping (S03 `addRoleMappingMember`,
 * `roles.manage`) for `[validFrom, validUntil)`. Only a group can carry the decision grant that
 * lets its members decide for the mapping (S03-DR-039), so the choice appears for groups only. The
 * validity is typed in the page's timezone and sent as UTC instants. `principal` names the member,
 * an identity field the command schema declares, so it passes the payload guard for this command
 * only (S17-DR-007). The server decides eligibility; its refusals show at the fields they name.
 */

const PAYLOAD_PREFIX = 'payload.';

type FormField = 'principal' | 'memberDecisionGrant' | 'validFrom' | 'validUntil';
type FormErrors = Readonly<Partial<Record<FormField, MessageId>>>;

export function AddMappingMemberForm({
  mapping,
}: {
  mapping: GetRoleMappingResult;
}): React.JSX.Element {
  const t = useT();
  const intl = useIntl();
  const grantId = useId();
  const timeZone = inputTimeZone(intl.timeZone);
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [decisionGrant, setDecisionGrant] = useState(false);
  const [validFrom, setValidFrom] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [clientErrors, setClientErrors] = useState<FormErrors>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const sentName = useRef('');

  const add = useCommand('addRoleMappingMember', {
    onSuccess: (ok) => {
      setNotice({
        id:
          ok?.result.created === false
            ? 'pos.admin.mappings.add.already'
            : 'pos.admin.mappings.add.done',
        values: { name: sentName.current, mapping: mapping.name },
      });
      setText('');
      setSelected(null);
      setDecisionGrant(false);
      setValidFrom('');
      setValidUntil('');
    },
  });

  const serverErrors =
    add.phase === 'REJECTED' && add.error !== undefined
      ? (fieldErrorsUnder(
          add.error.fieldErrors,
          PAYLOAD_PREFIX,
          mappingFieldErrorMessage,
        ) as FormErrors)
      : {};
  const errors: FormErrors = { ...serverErrors, ...clientErrors };
  const group = selected?.principal.type === 'GROUP';

  /** A new intent after a definite answer; an unknown outcome keeps its intent key. */
  const changed = (): void => {
    setClientErrors({});
    setNotice(null);
    if (add.phase === 'REJECTED' || add.phase === 'SUCCEEDED') add.reset();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (selected === null || add.submitting) return;
    const from = validFrom === '' ? undefined : wallTimeToInstant(validFrom, timeZone);
    const until = validUntil === '' ? undefined : wallTimeToInstant(validUntil, timeZone);
    const invalid: FormErrors = {
      ...(from === null ? { validFrom: 'pos.admin.mappings.error.invalidTime' } : {}),
      ...(until === null
        ? { validUntil: 'pos.admin.mappings.error.invalidTime' }
        : until !== undefined && typeof from === 'string' && Date.parse(until) <= Date.parse(from)
          ? { validUntil: 'pos.admin.mappings.error.notAfterFrom' }
          : {}),
    };
    setClientErrors(invalid);
    if (Object.keys(invalid).length > 0) return;
    const payload: AddRoleMappingMemberPayload = {
      mappingKey: mapping.key,
      principal: selected.principal,
      ...(group && decisionGrant ? { memberDecisionGrant: true } : {}),
      ...(typeof from === 'string' ? { validFrom: from } : {}),
      ...(typeof until === 'string' ? { validUntil: until } : {}),
    };
    sentName.current = selected.name;
    setNotice(null);
    add.submit({ payload, allowFields: ['principal'] });
  };

  return (
    <form
      className="pos-form pos-assign"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.admin.mappings.add.label', { mapping: mapping.name })}
      aria-busy={add.submitting}
    >
      <PrincipalPicker
        text={text}
        onTextChange={(value) => {
          setText(value);
          setSelected(null);
          changed();
        }}
        selected={selected}
        onSelect={(candidate) => {
          setSelected(candidate);
          changed();
        }}
        error={errors.principal}
      />
      {group ? (
        <div className="pos-field">
          <label className="pos-candidates__option" htmlFor={grantId}>
            <input
              id={grantId}
              type="checkbox"
              name="memberDecisionGrant"
              checked={decisionGrant}
              aria-describedby={`${grantId}-hint`}
              {...(errors.memberDecisionGrant === undefined ? {} : { 'aria-invalid': true })}
              onChange={(event) => {
                setDecisionGrant(event.target.checked);
                changed();
              }}
            />{' '}
            <Msg id="pos.admin.mappings.add.decisionGrant" />
          </label>
          <p id={`${grantId}-hint`} className="pos-field__hint">
            <Msg id="pos.admin.mappings.add.decisionGrant.hint" />
          </p>
          {errors.memberDecisionGrant === undefined ? null : (
            <p className="pos-field__error" data-testid="pos-field-error">
              <Msg id={errors.memberDecisionGrant} />
            </p>
          )}
        </div>
      ) : null}
      <MappingField
        label="pos.admin.mappings.add.validFrom"
        hint={<Msg id="pos.admin.mappings.add.validity.hint" values={{ timeZone }} />}
        error={errors.validFrom}
      >
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            type="datetime-local"
            name="validFrom"
            value={validFrom}
            onChange={(event) => {
              setValidFrom(event.target.value);
              changed();
            }}
          />
        )}
      </MappingField>
      <MappingField label="pos.admin.mappings.add.validUntil" error={errors.validUntil}>
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            type="datetime-local"
            name="validUntil"
            value={validUntil}
            onChange={(event) => {
              setValidUntil(event.target.value);
              changed();
            }}
          />
        )}
      </MappingField>
      <CommandFeedback command={add} headingLevel={5} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={selected === null || add.submitting || undefined}
        >
          <Msg
            id={add.submitting ? 'pos.admin.mappings.add.adding' : 'pos.admin.mappings.add.submit'}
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
