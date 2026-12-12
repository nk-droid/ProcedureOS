import { useId } from 'react';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import {
  CONTROLLED_PERMISSIONS,
  PERMISSION_KEYS,
  ROLE_MAPPING_PURPOSES,
} from '@procedureos/contracts';
import type { PermissionKey, RoleMappingPurpose } from '@procedureos/contracts';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import {
  MAPPING_DESCRIPTION_MAX_LENGTH,
  MAPPING_NAME_MAX_LENGTH,
  toggledPermission,
} from './mappingModel.js';
import type { MappingFieldMessages, MappingValues } from './mappingModel.js';
import { PURPOSE_LABELS } from './roleText.js';

/*
 * The fields a role mapping's create and edit forms share: name, description, purpose and the
 * permissions required of whoever acts through it (S03-DR-037). Each field shows its hint and its
 * error, both announced with the control.
 */

const controlled: ReadonlySet<PermissionKey> = new Set(CONTROLLED_PERMISSIONS);

type FieldIds = {
  readonly id: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-invalid'?: true;
};

/** A labelled control with its hint and its error. */
export function MappingField({
  label,
  hint,
  error,
  children,
}: {
  label: MessageId;
  hint?: ReactNode;
  error: MessageId | undefined;
  children: (ids: FieldIds) => ReactNode;
}): React.JSX.Element {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint === undefined ? null : hintId, error === undefined ? null : errorId]
    .filter((value) => value !== null)
    .join(' ');
  return (
    <div className="pos-field">
      <label className="pos-field__label" htmlFor={id}>
        <Msg id={label} />
      </label>
      {children({
        id,
        ...(describedBy === '' ? {} : { 'aria-describedby': describedBy }),
        ...(error === undefined ? {} : { 'aria-invalid': true }),
      })}
      {hint === undefined ? null : (
        <p id={hintId} className="pos-field__hint">
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p id={errorId} className="pos-field__error" data-testid="pos-field-error">
          <Msg id={error} />
        </p>
      )}
    </div>
  );
}

export type MappingFieldsProps = {
  readonly values: MappingValues;
  readonly errors: MappingFieldMessages;
  /** Extra guidance under the permissions, e.g. that a purpose change resets them. */
  readonly permissionsHint?: MessageId;
  readonly onName: (value: string) => void;
  readonly onDescription: (value: string) => void;
  readonly onPurpose: (value: RoleMappingPurpose) => void;
  readonly onPermissions: (value: readonly PermissionKey[]) => void;
};

export function MappingFields({
  values,
  errors,
  permissionsHint,
  onName,
  onDescription,
  onPurpose,
  onPermissions,
}: MappingFieldsProps): React.JSX.Element {
  const intl = useIntl();
  const permissionsId = useId();
  return (
    <>
      <MappingField
        label="pos.admin.mappings.name"
        hint={<Msg id="pos.admin.mappings.name.hint" />}
        error={errors.name}
      >
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            type="text"
            name="name"
            maxLength={MAPPING_NAME_MAX_LENGTH}
            autoComplete="off"
            value={values.name}
            onChange={(event) => {
              onName(event.target.value);
            }}
          />
        )}
      </MappingField>
      <MappingField label="pos.admin.mappings.description" error={errors.description}>
        {(ids) => (
          <textarea
            {...ids}
            className="pos-input"
            name="description"
            rows={2}
            maxLength={MAPPING_DESCRIPTION_MAX_LENGTH}
            value={values.description}
            onChange={(event) => {
              onDescription(event.target.value);
            }}
          />
        )}
      </MappingField>
      <MappingField
        label="pos.admin.mappings.purpose"
        hint={<Msg id="pos.admin.mappings.purpose.hint" />}
        error={errors.purpose}
      >
        {(ids) => (
          <select
            {...ids}
            className="pos-input"
            name="purpose"
            value={values.purpose}
            onChange={(event) => {
              const purpose = ROLE_MAPPING_PURPOSES.find((value) => value === event.target.value);
              if (purpose !== undefined) onPurpose(purpose);
            }}
          >
            {ROLE_MAPPING_PURPOSES.map((purpose) => (
              <option key={purpose} value={purpose}>
                {intl.formatMessage({ id: PURPOSE_LABELS[purpose] })}
              </option>
            ))}
          </select>
        )}
      </MappingField>
      <fieldset
        className="pos-field pos-permissions"
        aria-describedby={
          errors.requiredPermissions === undefined
            ? `${permissionsId}-hint`
            : `${permissionsId}-hint ${permissionsId}-error`
        }
      >
        <legend className="pos-field__label">
          <Msg id="pos.admin.mappings.permissions" />
        </legend>
        <p className="pos-permissions__chosen" data-testid="pos-mapping-permissions">
          {values.requiredPermissions.length === 0 ? (
            <Msg id="pos.admin.mappings.details.none" />
          ) : (
            values.requiredPermissions.map((key) => (
              <code key={key} className="pos-code pos-permissions__key">
                {key}
              </code>
            ))
          )}
        </p>
        <p id={`${permissionsId}-hint`} className="pos-field__hint">
          <Msg id="pos.admin.mappings.permissions.hint" />
          {permissionsHint === undefined ? null : (
            <>
              {' '}
              <Msg id={permissionsHint} />
            </>
          )}
        </p>
        {errors.requiredPermissions === undefined ? null : (
          <p
            id={`${permissionsId}-error`}
            className="pos-field__error"
            data-testid="pos-field-error"
          >
            <Msg id={errors.requiredPermissions} />
          </p>
        )}
        <details className="pos-permissions__picker">
          <summary>
            <Msg
              id="pos.admin.mappings.permissions.choose"
              values={{ count: values.requiredPermissions.length }}
            />
          </summary>
          <ul className="pos-permissions__list">
            {PERMISSION_KEYS.map((key) => (
              <li key={key}>
                <label className="pos-candidates__option">
                  <input
                    type="checkbox"
                    name="requiredPermissions"
                    value={key}
                    checked={values.requiredPermissions.includes(key)}
                    onChange={(event) => {
                      onPermissions(
                        toggledPermission(values.requiredPermissions, key, event.target.checked),
                      );
                    }}
                  />{' '}
                  <code className="pos-code">{key}</code>
                  {controlled.has(key) ? (
                    <>
                      {' '}
                      <span className="pos-role__tag">
                        <Msg id="pos.admin.mappings.permissions.controlled" />
                      </span>
                    </>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
        </details>
      </fieldset>
    </>
  );
}
