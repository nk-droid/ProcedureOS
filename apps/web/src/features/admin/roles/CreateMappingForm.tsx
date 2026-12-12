import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import { fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { MappingField, MappingFields } from './MappingFields.js';
import {
  EMPTY_CREATE_DRAFT,
  MAPPING_KEY_MAX_LENGTH,
  createErrors,
  createPayloadOf,
  createPermissions,
  mappingFieldErrorMessage,
} from './mappingModel.js';
import type { CreateDraft, MappingFieldMessages } from './mappingModel.js';

/*
 * Creates a role mapping (S03 `createRoleMapping`, `roles.manage`). The key is checked for its
 * form before sending; whether it is free (`CUSTOM:KEY_TAKEN`, or `CUSTOM:KEY_ARCHIVED` for a
 * key an archived mapping used) only the server knows, and says so at the key field. A refusal
 * keeps everything typed.
 */

const PAYLOAD_PREFIX = 'payload.';

export function CreateMappingForm({
  onCreated,
  onCancel,
}: {
  onCreated: (name: string) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const t = useT();
  const [draft, setDraft] = useState<CreateDraft>(EMPTY_CREATE_DRAFT);
  const [clientErrors, setClientErrors] = useState<MappingFieldMessages>({});
  const sentName = useRef('');
  const create = useCommand('createRoleMapping', {
    onSuccess: () => {
      onCreated(sentName.current);
      setDraft(EMPTY_CREATE_DRAFT);
    },
  });

  const serverErrors =
    create.phase === 'REJECTED' && create.error !== undefined
      ? (fieldErrorsUnder(
          create.error.fieldErrors,
          PAYLOAD_PREFIX,
          mappingFieldErrorMessage,
        ) as MappingFieldMessages)
      : {};
  const errors: MappingFieldMessages = { ...serverErrors, ...clientErrors };

  const edit = (next: Partial<CreateDraft>): void => {
    setDraft((current) => ({ ...current, ...next }));
    setClientErrors({});
    if (create.phase === 'REJECTED' || create.phase === 'SUCCEEDED') create.reset();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (create.submitting) return;
    const invalid = createErrors(draft);
    setClientErrors(invalid);
    if (Object.keys(invalid).length > 0) return;
    const payload = createPayloadOf(draft);
    sentName.current = payload.name;
    create.submit({ payload });
  };

  return (
    <form
      className="pos-form pos-mapping-form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.admin.mappings.create.label')}
      aria-busy={create.submitting}
    >
      <MappingField
        label="pos.admin.mappings.key"
        hint={<Msg id="pos.admin.mappings.key.hint" />}
        error={errors.key}
      >
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            type="text"
            name="key"
            maxLength={MAPPING_KEY_MAX_LENGTH}
            autoComplete="off"
            spellCheck={false}
            value={draft.key}
            onChange={(event) => {
              edit({ key: event.target.value });
            }}
          />
        )}
      </MappingField>
      <MappingFields
        values={{
          name: draft.name,
          description: draft.description,
          purpose: draft.purpose,
          requiredPermissions: createPermissions(draft),
        }}
        errors={errors}
        onName={(name) => {
          edit({ name });
        }}
        onDescription={(description) => {
          edit({ description });
        }}
        onPurpose={(purpose) => {
          edit({ purpose });
        }}
        onPermissions={(requiredPermissions) => {
          edit({ requiredPermissions });
        }}
      />
      <CommandFeedback command={create} headingLevel={4} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={create.submitting || undefined}
        >
          <Msg
            id={
              create.submitting
                ? 'pos.admin.mappings.create.creating'
                : 'pos.admin.mappings.create.submit'
            }
          />
        </button>
        <button type="button" className="pos-button pos-button--subtle" onClick={onCancel}>
          <Msg id="pos.admin.roles.cancel" />
        </button>
      </div>
    </form>
  );
}
