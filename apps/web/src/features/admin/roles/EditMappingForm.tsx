import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ROLE_MAPPING_AGGREGATE } from '@procedureos/contracts';
import type { GetRoleMappingResult } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import { fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { MappingFields } from './MappingFields.js';
import {
  editErrors,
  editedValues,
  mappingFieldErrorMessage,
  updatePatchOf,
  valuesOf,
} from './mappingModel.js';
import type { MappingEdits, MappingFieldMessages, MappingValues } from './mappingModel.js';

/*
 * Edits a role mapping (S03 `updateRoleMapping`, `roles.manage`, the mapping's revision in
 * `expected`). While the user edits, the values they started from stay pinned with their revision,
 * so a background refetch cannot move the base under them. A stale revision keeps every edit and
 * waits for the user to refresh and save again (S17-DR-026).
 */

const PAYLOAD_PREFIX = 'payload.';

type Base = {
  readonly id: GetRoleMappingResult['id'];
  readonly revision: number;
  readonly values: MappingValues;
};

const baseOf = (mapping: GetRoleMappingResult): Base => ({
  id: mapping.id,
  revision: mapping.revision,
  values: valuesOf(mapping),
});

export function EditMappingForm({
  mapping,
  refresh,
  refreshing,
}: {
  mapping: GetRoleMappingResult;
  refresh: () => Promise<GetRoleMappingResult | undefined>;
  refreshing: boolean;
}): React.JSX.Element {
  const t = useT();
  const [pinned, setPinned] = useState<Base | null>(null);
  const [edits, setEdits] = useState<MappingEdits>({});
  const [clientErrors, setClientErrors] = useState<MappingFieldMessages>({});
  const [noChanges, setNoChanges] = useState(false);
  const sentRevision = useRef<number | null>(null);
  const base = pinned ?? baseOf(mapping);
  const shown = editedValues(base.values, edits);

  const save = useCommand('updateRoleMapping', {
    // An unknown outcome took effect when the mapping's revision moved past the one sent.
    reconcile: async () => {
      const latest = await refresh();
      const sent = sentRevision.current;
      return latest !== undefined && sent !== null && latest.revision > sent;
    },
    onSuccess: () => {
      setEdits({});
      setPinned(null);
    },
  });

  const serverErrors =
    save.phase === 'REJECTED' && save.error !== undefined
      ? (fieldErrorsUnder(
          save.error.fieldErrors,
          PAYLOAD_PREFIX,
          mappingFieldErrorMessage,
        ) as MappingFieldMessages)
      : {};
  const errors: MappingFieldMessages = { ...serverErrors, ...clientErrors };

  const edit = (next: MappingEdits): void => {
    if (pinned === null) setPinned(base);
    setEdits((current) => ({ ...current, ...next }));
    setClientErrors({});
    setNoChanges(false);
    if (save.phase === 'SUCCEEDED' || save.view?.state === 'FIELD_ERRORS') save.reset();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (save.submitting) return;
    const patch = updatePatchOf(base.values, edits);
    if (Object.keys(patch).length === 0) {
      setNoChanges(true);
      return;
    }
    const invalid = editErrors(edits);
    setClientErrors(invalid);
    if (Object.keys(invalid).length > 0) return;
    sentRevision.current = base.revision;
    save.submit({
      payload: { key: mapping.key, ...patch },
      expected: [{ aggregate: ROLE_MAPPING_AGGREGATE, id: base.id, revision: base.revision }],
    });
  };

  // Stale revision: re-read, keep every edit, and leave saving to the user.
  const onRefresh = (): void => {
    void refresh().then((latest) => {
      if (latest !== undefined) setPinned(baseOf(latest));
      save.reset();
    });
  };

  return (
    <form
      className="pos-form pos-mapping-form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.admin.mappings.edit.label', { name: mapping.name })}
      aria-busy={save.submitting}
    >
      <MappingFields
        values={shown}
        errors={errors}
        permissionsHint="pos.admin.mappings.permissions.resetHint"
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
      <CommandFeedback
        command={save}
        headingLevel={5}
        onRefresh={onRefresh}
        refreshing={refreshing}
      />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={save.submitting || undefined}
        >
          <Msg id={save.submitting ? 'pos.admin.mappings.saving' : 'pos.admin.mappings.save'} />
        </button>
        <p role="status" className="pos-form__status">
          {save.phase === 'SUCCEEDED' ? <Msg id="pos.admin.mappings.saved" /> : null}
          {noChanges ? <Msg id="pos.admin.mappings.noChanges" /> : null}
        </p>
      </div>
    </form>
  );
}
