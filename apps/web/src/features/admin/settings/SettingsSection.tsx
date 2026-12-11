import { useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useIntl } from 'react-intl';
import type { TenantSettingsFull, TenantSettingsPatch } from '@procedureos/contracts';
import { EmptyState, PermissionDeniedState } from '@procedureos/ui-kit';
import { isValidTimeZone } from '../../../app/i18n/locale.js';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { useNow } from '../../../app/ui/useNow.js';
import { useAdminRoleName } from '../AdminLayout.js';
import {
  DATE_FORMATS,
  LANGUAGES,
  ORG_NAME_MAX_LENGTH,
  TIME_FORMATS,
  baseOf,
  clientErrorsOf,
  draftOf,
  patchApplied,
  patchOf,
  timeZoneGroups,
} from './settingsModel.js';
import type {
  FieldMessages,
  SettingsBase,
  SettingsEdits,
  SettingsField,
  SettingsValues,
} from './settingsModel.js';

/*
 * Settings (T17-019, design §5.5): the organization's presentation settings over S03
 * `getTenantSettings` (full view) and `updateTenantSettings` (`tenant.settings.manage`). The
 * server validates and decides; its field errors appear at the fields. A stale revision keeps the
 * user's input and waits for them to refresh and save again (S17-DR-026).
 */

const PATCH_PREFIX = 'payload.patch.';

const DATE_FORMAT_LABELS = {
  ISO_8601: 'pos.admin.settings.dateFormat.iso',
  DMY: 'pos.admin.settings.dateFormat.dmy',
  MDY: 'pos.admin.settings.dateFormat.mdy',
  LOCALE_DEFAULT: 'pos.admin.settings.dateFormat.locale',
} as const satisfies Record<(typeof DATE_FORMATS)[number], MessageId>;

const TIME_FORMAT_LABELS = {
  H24: 'pos.admin.settings.timeFormat.h24',
  H12: 'pos.admin.settings.timeFormat.h12',
} as const satisfies Record<(typeof TIME_FORMATS)[number], MessageId>;

const LANGUAGE_LABELS = {
  en: 'pos.admin.settings.language.en',
} as const satisfies Record<(typeof LANGUAGES)[number], MessageId>;

export function SettingsSection(): React.JSX.Element {
  const settings = usePosQuery('getTenantSettings', {});
  const adminRole = useAdminRoleName();
  const refresh = async (): Promise<TenantSettingsFull | undefined> => {
    const result = await settings.refetch();
    const view = result.data?.result;
    return view?.view === 'FULL' ? view : undefined;
  };
  return (
    <>
      <p className="pos-page-intro">
        <Msg id="pos.admin.settings.intro" />
      </p>
      <DataBoundary query={settings} target="area" requiredRole={adminRole}>
        {(ok) =>
          ok.result.view === 'FULL' ? (
            <SettingsForm settings={ok.result} refresh={refresh} refreshing={settings.isFetching} />
          ) : (
            // The server sends the full document only to settings managers (S03-DR-016).
            <PermissionDeniedState requiredRole={adminRole} />
          )
        }
      </DataBoundary>
    </>
  );
}

type SaveRecord = { readonly patch: TenantSettingsPatch; readonly revision: number };

function SettingsForm({
  settings,
  refresh,
  refreshing,
}: {
  settings: TenantSettingsFull;
  refresh: () => Promise<TenantSettingsFull | undefined>;
  refreshing: boolean;
}): React.JSX.Element {
  // While the user edits, the values they started from stay pinned (with their revision), so a
  // background refetch cannot move the base under them; with no edits the form follows the server.
  const [pinned, setPinned] = useState<SettingsBase | null>(null);
  const [edits, setEdits] = useState<SettingsEdits>({});
  const [clientErrors, setClientErrors] = useState<FieldMessages>({});
  const [noChanges, setNoChanges] = useState(false);
  const sent = useRef<SaveRecord | null>(null);
  const base = pinned ?? baseOf(settings);
  const draft = draftOf(base.values, edits);

  const save = useCommand('updateTenantSettings', {
    reconcile: async () => {
      const record = sent.current;
      const now = await refresh();
      return (
        record !== null && now !== undefined && patchApplied(now, record.patch, record.revision)
      );
    },
    onSuccess: () => {
      setEdits({});
      setPinned(null);
    },
  });

  const serverErrors =
    save.phase === 'REJECTED' && save.error !== undefined
      ? (fieldErrorsUnder(save.error.fieldErrors, PATCH_PREFIX) as FieldMessages)
      : {};
  const errors: FieldMessages = { ...serverErrors, ...clientErrors };

  const edit = <F extends SettingsField>(field: F, value: SettingsValues[F]): void => {
    if (pinned === null) setPinned(base);
    setEdits((current) => ({ ...current, [field]: value }));
    setClientErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => key !== field)),
    );
    setNoChanges(false);
    if (save.phase === 'SUCCEEDED') save.reset();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (save.submitting) return;
    const patch = patchOf(base.values, edits);
    if (Object.keys(patch).length === 0) {
      setNoChanges(true);
      return;
    }
    const invalid = clientErrorsOf(patch);
    setClientErrors(invalid);
    if (Object.keys(invalid).length > 0 || base.tenantId === undefined) return;
    sent.current = { patch, revision: base.revision };
    save.submit({
      payload: { patch },
      expected: [{ aggregate: 'tenant_settings', id: base.tenantId, revision: base.revision }],
    });
  };

  // Stale revision: re-read, keep every edit, and leave saving to the user.
  const onRefresh = (): void => {
    void refresh().then((latest) => {
      if (latest !== undefined) setPinned(baseOf(latest));
      save.reset();
    });
  };

  if (base.tenantId === undefined) {
    return (
      <EmptyState
        title={<Msg id="pos.admin.settings.cannotEdit.title" />}
        description={<Msg id="pos.admin.settings.cannotEdit" />}
      />
    );
  }

  return (
    <form className="pos-form" noValidate onSubmit={onSubmit} aria-busy={save.submitting}>
      <Field
        label="pos.admin.settings.orgName"
        hint="pos.admin.settings.orgName.hint"
        error={errors.orgName}
      >
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            type="text"
            name="orgName"
            maxLength={ORG_NAME_MAX_LENGTH}
            autoComplete="organization"
            value={draft.orgName}
            onChange={(event) => {
              edit('orgName', event.target.value);
            }}
          />
        )}
      </Field>
      <Field
        label="pos.admin.settings.timezone"
        hint="pos.admin.settings.timezone.hint"
        error={errors.timezone}
        after={<TimezonePreview timeZone={draft.timezone} />}
      >
        {(ids) => (
          <select
            {...ids}
            className="pos-input"
            name="timezone"
            value={draft.timezone}
            onChange={(event) => {
              edit('timezone', event.target.value);
            }}
          >
            <TimeZoneOptions current={draft.timezone} />
          </select>
        )}
      </Field>
      <Field label="pos.admin.settings.language" error={errors.defaultLanguage}>
        {(ids) => (
          <select
            {...ids}
            className="pos-input"
            name="defaultLanguage"
            value={draft.defaultLanguage}
            onChange={(event) => {
              const value = LANGUAGES.find((language) => language === event.target.value);
              if (value !== undefined) edit('defaultLanguage', value);
            }}
          >
            {LANGUAGES.map((language) => (
              <LabelledOption key={language} value={language} label={LANGUAGE_LABELS[language]} />
            ))}
          </select>
        )}
      </Field>
      <Field label="pos.admin.settings.dateFormat" error={errors.dateFormat}>
        {(ids) => (
          <select
            {...ids}
            className="pos-input"
            name="dateFormat"
            value={draft.dateFormat}
            onChange={(event) => {
              const value = DATE_FORMATS.find((format) => format === event.target.value);
              if (value !== undefined) edit('dateFormat', value);
            }}
          >
            {DATE_FORMATS.map((format) => (
              <LabelledOption key={format} value={format} label={DATE_FORMAT_LABELS[format]} />
            ))}
          </select>
        )}
      </Field>
      <Field label="pos.admin.settings.timeFormat" error={errors.timeFormat}>
        {(ids) => (
          <select
            {...ids}
            className="pos-input"
            name="timeFormat"
            value={draft.timeFormat}
            onChange={(event) => {
              const value = TIME_FORMATS.find((format) => format === event.target.value);
              if (value !== undefined) edit('timeFormat', value);
            }}
          >
            {TIME_FORMATS.map((format) => (
              <LabelledOption key={format} value={format} label={TIME_FORMAT_LABELS[format]} />
            ))}
          </select>
        )}
      </Field>
      <CommandFeedback command={save} onRefresh={onRefresh} refreshing={refreshing} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={save.submitting || undefined}
        >
          <Msg id={save.submitting ? 'pos.admin.settings.saving' : 'pos.admin.settings.save'} />
        </button>
        <p role="status" className="pos-form__status">
          {save.phase === 'SUCCEEDED' ? <Msg id="pos.admin.settings.saved" /> : null}
          {noChanges ? <Msg id="pos.admin.settings.noChanges" /> : null}
        </p>
      </div>
    </form>
  );
}

type FieldIds = {
  readonly id: string;
  readonly 'aria-describedby'?: string;
  readonly 'aria-invalid'?: true;
};

/** A labelled control with its hint and its error, both announced with the control. */
function Field({
  label,
  hint,
  error,
  after,
  children,
}: {
  label: MessageId;
  hint?: MessageId;
  error: MessageId | undefined;
  after?: ReactNode;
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
          <Msg id={hint} />
        </p>
      )}
      {error === undefined ? null : (
        <p id={errorId} className="pos-field__error" data-testid="pos-field-error">
          <Msg id={error} />
        </p>
      )}
      {after}
    </div>
  );
}

function LabelledOption({ value, label }: { value: string; label: MessageId }): React.JSX.Element {
  const intl = useIntl();
  return <option value={value}>{intl.formatMessage({ id: label })}</option>;
}

/** IANA names are identifiers, shown as they are; areas group them. */
function TimeZoneOptions({ current }: { current: string }): React.JSX.Element {
  const { top, groups } = timeZoneGroups(current);
  return (
    <>
      {top.map((zone) => (
        <option key={zone} value={zone}>
          {zone}
        </option>
      ))}
      {groups.map(([area, zones]) => (
        <optgroup key={area} label={area}>
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/** The current time in the chosen zone, so the choice can be checked before saving. */
function TimezonePreview({ timeZone }: { timeZone: string }): React.JSX.Element | null {
  const intl = useIntl();
  const now = useNow(30_000);
  if (!isValidTimeZone(timeZone)) return null;
  const time = intl.formatDate(now, {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  return (
    <p className="pos-field__hint" data-testid="pos-timezone-preview">
      <Msg id="pos.admin.settings.timezone.preview" values={{ time }} />
    </p>
  );
}
