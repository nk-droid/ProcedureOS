import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  PSEUDO_LOCALE,
  canonicalLocale,
  effectiveLocale,
  effectiveTimezone,
  isValidTimeZone,
  nearestSupportedLocale,
} from '../locale.js';

describe('canonicalLocale', () => {
  it.each([
    ['en_US', 'en-US'],
    ['de_DE', 'de-DE'],
    ['  fr-fr ', 'fr-FR'],
    ['ja', 'ja'],
  ])('canonicalizes the Atlassian tag %j to %j', (tag, expected) => {
    expect(canonicalLocale(tag)).toBe(expected);
  });

  it.each([undefined, '', '   ', 'not a locale!'])('ignores %j', (tag) => {
    expect(canonicalLocale(tag)).toBeUndefined();
  });
});

describe('nearestSupportedLocale', () => {
  it('falls back to the language, then to en', () => {
    expect(nearestSupportedLocale('en-GB')).toBe('en');
    expect(nearestSupportedLocale('de-DE')).toBe(DEFAULT_LOCALE);
    expect(nearestSupportedLocale('de-AT', ['en', 'de'])).toBe('de');
    expect(nearestSupportedLocale('fr-CA', ['en', 'fr-CA'])).toBe('fr-CA');
    expect(nearestSupportedLocale(undefined)).toBe(DEFAULT_LOCALE);
  });
});

describe('effectiveLocale', () => {
  it('reads English text but formats with the requested locale (S17-AC-033)', () => {
    expect(effectiveLocale({ forge: 'de_DE' })).toStrictEqual({ messages: 'en', format: 'de-DE' });
  });

  it('prefers the user preference, then Forge, then the tenant default', () => {
    expect(effectiveLocale({ preference: 'fr-FR', forge: 'de_DE', tenant: 'ja' }).format).toBe(
      'fr-FR',
    );
    expect(effectiveLocale({ forge: 'de_DE', tenant: 'ja' }).format).toBe('de-DE');
    expect(effectiveLocale({ tenant: 'ja-JP' }).format).toBe('ja-JP');
    expect(effectiveLocale({ preference: '', forge: 'bogus tag', tenant: 'en_GB' }).format).toBe(
      'en-GB',
    );
  });

  it('defaults to en when nothing is known or the runtime lacks the locale', () => {
    expect(effectiveLocale({})).toStrictEqual({ messages: 'en', format: 'en' });
    expect(effectiveLocale({ forge: 'xx-YY' })).toStrictEqual({ messages: 'en', format: 'en' });
  });

  it('keeps the pseudo-locale for messages and formats it as English', () => {
    expect(effectiveLocale({ preference: PSEUDO_LOCALE })).toStrictEqual({
      messages: PSEUDO_LOCALE,
      format: 'en',
    });
  });
});

describe('effectiveTimezone', () => {
  it('uses preference, then tenant, then Forge, then UTC (S17-DR-063)', () => {
    expect(
      effectiveTimezone({
        preference: 'Asia/Kolkata',
        tenant: 'Europe/Berlin',
        forge: 'America/New_York',
      }),
    ).toBe('Asia/Kolkata');
    expect(effectiveTimezone({ tenant: 'Europe/Berlin', forge: 'America/New_York' })).toBe(
      'Europe/Berlin',
    );
    expect(effectiveTimezone({ forge: 'America/New_York' })).toBe('America/New_York');
    expect(effectiveTimezone({})).toBe('UTC');
  });

  it('skips invalid zone names', () => {
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(effectiveTimezone({ preference: 'Mars/Olympus_Mons', forge: 'Europe/Berlin' })).toBe(
      'Europe/Berlin',
    );
    expect(effectiveTimezone({ preference: 'Nowhere', tenant: ' ' })).toBe('UTC');
  });
});
