import type {
  DateFormat,
  SupportedLocale,
  TenantSettingsFull,
  TenantSettingsPatch,
  TimeFormat,
} from '@procedureos/contracts';
import type { MessageId } from '../../../app/i18n/messages.js';

/*
 * The settings form's model (T17-019): the presentation settings an administrator edits, kept as
 * the user's edits over the values the edit started from. Only edited fields are sent, so a
 * setting someone else changed meanwhile is never overwritten with an old value.
 */

export const SETTINGS_FIELDS = [
  'orgName',
  'timezone',
  'defaultLanguage',
  'dateFormat',
  'timeFormat',
] as const;
export type SettingsField = (typeof SETTINGS_FIELDS)[number];

export type SettingsValues = {
  readonly orgName: string;
  readonly timezone: string;
  readonly defaultLanguage: SupportedLocale;
  readonly dateFormat: DateFormat;
  readonly timeFormat: TimeFormat;
};

export type SettingsEdits = Partial<SettingsValues>;

/** The values an edit starts from, with the revision `updateTenantSettings` names in `expected`. */
export type SettingsBase = {
  readonly values: SettingsValues;
  readonly revision: number;
  readonly tenantId: TenantSettingsFull['tenantId'];
};

/** Kept local: importing the contracts value would bundle the settings schemas (Zod). */
export const ORG_NAME_MAX_LENGTH = 120;
export const LANGUAGES = ['en'] as const satisfies readonly SupportedLocale[];
export const DATE_FORMATS = [
  'ISO_8601',
  'DMY',
  'MDY',
  'LOCALE_DEFAULT',
] as const satisfies readonly DateFormat[];
export const TIME_FORMATS = ['H24', 'H12'] as const satisfies readonly TimeFormat[];

export function baseOf(settings: TenantSettingsFull): SettingsBase {
  return {
    values: {
      orgName: settings.orgName,
      timezone: settings.timezone,
      defaultLanguage: settings.defaultLanguage,
      dateFormat: settings.dateFormat,
      timeFormat: settings.timeFormat,
    },
    revision: settings.revision,
    tenantId: settings.tenantId,
  };
}

export function draftOf(base: SettingsValues, edits: SettingsEdits): SettingsValues {
  return { ...base, ...edits };
}

/** The edited value of `field` when it differs from the base, else `undefined`. */
function changed<F extends SettingsField>(
  base: SettingsValues,
  edits: SettingsEdits,
  field: F,
): SettingsValues[F] | undefined {
  const value = edits[field];
  return value === undefined || value === base[field] ? undefined : value;
}

/** The changed settings, `orgName` trimmed as the server stores it; empty when nothing changed. */
export function patchOf(base: SettingsValues, edits: SettingsEdits): TenantSettingsPatch {
  const trimmed = edits.orgName?.trim();
  const orgName = changed(base, trimmed === undefined ? {} : { orgName: trimmed }, 'orgName');
  const timezone = changed(base, edits, 'timezone');
  const defaultLanguage = changed(base, edits, 'defaultLanguage');
  const dateFormat = changed(base, edits, 'dateFormat');
  const timeFormat = changed(base, edits, 'timeFormat');
  return {
    ...(orgName === undefined ? {} : { orgName }),
    ...(timezone === undefined ? {} : { timezone }),
    ...(defaultLanguage === undefined ? {} : { defaultLanguage }),
    ...(dateFormat === undefined ? {} : { dateFormat }),
    ...(timeFormat === undefined ? {} : { timeFormat }),
  };
}

export type FieldMessages = Readonly<Partial<Record<SettingsField, MessageId>>>;

/** Checks the browser can make before sending; the server validates again (S03-DR-013). */
export function clientErrorsOf(patch: TenantSettingsPatch): FieldMessages {
  const errors: Partial<Record<SettingsField, MessageId>> = {};
  if (patch.orgName !== undefined) {
    if (patch.orgName.length === 0) errors.orgName = 'pos.validation.required';
    else if (patch.orgName.length > ORG_NAME_MAX_LENGTH) errors.orgName = 'pos.validation.tooBig';
  }
  return errors;
}

/** Whether the server's settings show the patch applied (outcome-unknown reconciliation). */
export function patchApplied(
  settings: TenantSettingsFull,
  patch: TenantSettingsPatch,
  sentRevision: number,
): boolean {
  if (settings.revision <= sentRevision) return false;
  return Object.entries(patch).every(
    ([field, value]) => (settings as Readonly<Record<string, unknown>>)[field] === value,
  );
}

/**
 * IANA timezones for the picker, grouped by area (`Europe/Paris` → `Europe`), with `UTC` first
 * and the current value kept even when the runtime does not list it (an alias, say).
 */
export function timeZoneGroups(
  current: string,
  supported: readonly string[] = supportedTimeZones(),
): { readonly top: readonly string[]; readonly groups: readonly (readonly [string, string[]])[] } {
  const zones = new Set(supported);
  zones.add(current);
  zones.delete('UTC');
  const groups = new Map<string, string[]>();
  const top = ['UTC'];
  for (const zone of [...zones].toSorted()) {
    const slash = zone.indexOf('/');
    if (slash < 0) {
      top.push(zone);
      continue;
    }
    const area = zone.slice(0, slash);
    groups.set(area, [...(groups.get(area) ?? []), zone]);
  }
  return { top, groups: [...groups.entries()] };
}

/**
 * Current IANA names that runtimes list under their older CLDR spelling (`Asia/Calcutta`), so an
 * administrator searching for the name they know finds it. Offered only when the runtime accepts
 * them.
 */
const CURRENT_IANA_NAMES = [
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Asia/Ho_Chi_Minh',
  'Asia/Yangon',
  'Europe/Kyiv',
  'America/Nuuk',
  'Atlantic/Faroe',
] as const;

function acceptedTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function supportedTimeZones(): readonly string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] };
  const listed =
    typeof intl.supportedValuesOf === 'function' ? intl.supportedValuesOf('timeZone') : [];
  return [...listed, ...CURRENT_IANA_NAMES.filter(acceptedTimeZone)];
}
