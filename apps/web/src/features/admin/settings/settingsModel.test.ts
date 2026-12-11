import { describe, expect, it } from 'vitest';
import {
  DATE_FORMATS as CONTRACT_DATE_FORMATS,
  ORG_NAME_MAX_LENGTH as CONTRACT_ORG_NAME_MAX_LENGTH,
  SUPPORTED_LOCALES,
  TIME_FORMATS as CONTRACT_TIME_FORMATS,
} from '@procedureos/contracts';
import { fieldErrorMessageId, fieldErrorsUnder } from '../../../app/state/fieldErrors.js';
import { fullSettings } from '../__tests__/data.js';
import {
  DATE_FORMATS,
  LANGUAGES,
  ORG_NAME_MAX_LENGTH,
  TIME_FORMATS,
  baseOf,
  clientErrorsOf,
  patchApplied,
  patchOf,
  timeZoneGroups,
} from './settingsModel.js';

const base = baseOf(fullSettings()).values;

describe('settings model', () => {
  it('mirrors the contract enums it keeps locally', () => {
    expect(DATE_FORMATS).toStrictEqual(CONTRACT_DATE_FORMATS);
    expect(TIME_FORMATS).toStrictEqual(CONTRACT_TIME_FORMATS);
    expect(LANGUAGES).toStrictEqual(SUPPORTED_LOCALES);
    expect(ORG_NAME_MAX_LENGTH).toBe(CONTRACT_ORG_NAME_MAX_LENGTH);
  });

  it('patches only edited fields that differ, with the name trimmed', () => {
    expect(patchOf(base, {})).toStrictEqual({});
    expect(patchOf(base, { orgName: ' Acme Labs ', timezone: 'UTC' })).toStrictEqual({});
    expect(patchOf(base, { orgName: ' New ', timeFormat: 'H12' })).toStrictEqual({
      orgName: 'New',
      timeFormat: 'H12',
    });
  });

  it('requires a name and caps its length before sending', () => {
    expect(clientErrorsOf({ orgName: '' })).toStrictEqual({ orgName: 'pos.validation.required' });
    expect(clientErrorsOf({ orgName: 'x'.repeat(121) })).toStrictEqual({
      orgName: 'pos.validation.tooBig',
    });
    expect(clientErrorsOf({ orgName: 'Acme', timezone: 'UTC' })).toStrictEqual({});
  });

  it('recognizes an applied patch only at a newer revision', () => {
    const saved = fullSettings({ orgName: 'New', revision: 4 });
    expect(patchApplied(saved, { orgName: 'New' }, 3)).toBe(true);
    expect(patchApplied(saved, { orgName: 'New' }, 4)).toBe(false);
    expect(patchApplied(saved, { orgName: 'Other' }, 3)).toBe(false);
  });

  it('groups timezones by area with UTC first and keeps the current value', () => {
    const { top, groups } = timeZoneGroups('Asia/Calcutta', ['Europe/Paris', 'Asia/Tokyo']);
    expect(top).toStrictEqual(['UTC']);
    expect(groups).toStrictEqual([
      ['Asia', ['Asia/Calcutta', 'Asia/Tokyo']],
      ['Europe', ['Europe/Paris']],
    ]);
    expect(timeZoneGroups('UTC').groups.flatMap(([, zones]) => zones)).toContain('Asia/Kolkata');
  });
});

describe('field errors', () => {
  it('maps codes to messages and paths to fields', () => {
    expect(fieldErrorMessageId('TOO_BIG')).toBe('pos.validation.tooBig');
    expect(fieldErrorMessageId('CUSTOM:BAD_ZONE')).toBe('pos.validation.custom');
    expect(
      fieldErrorsUnder(
        [
          { path: 'payload.patch.timezone', code: 'CUSTOM:BAD_ZONE', message: 'x' },
          { path: 'payload.patch.timezone', code: 'REQUIRED', message: 'y' },
          { path: 'payload', code: 'UNRECOGNIZED_KEY', message: 'z' },
        ],
        'payload.patch.',
      ),
    ).toStrictEqual({ timezone: 'pos.validation.custom' });
  });
});
