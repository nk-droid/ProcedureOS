/**
 * Effective timezone and locale (S17-DR-063, design §5.7.5).
 *
 * - Timezone: user preference → tenant setting (ADM-003) → Forge context [VERIFY: SPK-01 Q01] →
 *   `UTC`; the first valid IANA name wins.
 * - Locale: user preference → Forge context → tenant default → `en`. Message catalogs fall back to
 *   the nearest supported locale (R1: `en`; R2 adds `de`, `fr`, `ja`). Dates and numbers are
 *   formatted with the requested locale itself when the runtime supports it, so a `de-DE` user
 *   sees `1.234,5` (S17-AC-033) while reading English text. Presentation only (NFR-UX-004).
 */

export const DEFAULT_LOCALE = 'en';
export const PSEUDO_LOCALE = 'en-XA';
/** Locales with a message catalog in this release. */
export const SUPPORTED_LOCALES: readonly string[] = [DEFAULT_LOCALE];

export type LocaleSources = {
  readonly preference?: string | undefined;
  readonly forge?: string | undefined;
  readonly tenant?: string | undefined;
};

export type TimezoneSources = {
  readonly preference?: string | undefined;
  readonly tenant?: string | undefined;
  readonly forge?: string | undefined;
};

export type EffectiveLocale = {
  /** Catalog to load: a supported locale or the pseudo-locale. */
  readonly messages: string;
  /** BCP 47 tag for `Intl` formatting. */
  readonly format: string;
};

/** Forge reports Atlassian locales such as `en_US` [VERIFY: SPK-01 Q01]. */
export function canonicalLocale(tag: string | undefined): string | undefined {
  if (tag === undefined || tag.trim() === '') return undefined;
  try {
    return Intl.getCanonicalLocales(tag.trim().replaceAll('_', '-'))[0];
  } catch {
    return undefined;
  }
}

export function nearestSupportedLocale(
  tag: string | undefined,
  supported: readonly string[] = SUPPORTED_LOCALES,
): string {
  const canonical = canonicalLocale(tag);
  if (canonical === undefined) return DEFAULT_LOCALE;
  if (supported.includes(canonical)) return canonical;
  const language = new Intl.Locale(canonical).language;
  return supported.includes(language) ? language : DEFAULT_LOCALE;
}

export function effectiveLocale(
  sources: LocaleSources,
  supported: readonly string[] = SUPPORTED_LOCALES,
): EffectiveLocale {
  const requested = [sources.preference, sources.forge, sources.tenant]
    .map(canonicalLocale)
    .find((tag) => tag !== undefined);
  if (requested === PSEUDO_LOCALE) return { messages: PSEUDO_LOCALE, format: DEFAULT_LOCALE };
  const messages = nearestSupportedLocale(requested, supported);
  const format =
    requested !== undefined && Intl.DateTimeFormat.supportedLocalesOf(requested).length > 0
      ? requested
      : messages;
  return { messages, format };
}

export function isValidTimeZone(zone: string | undefined): zone is string {
  if (zone === undefined || zone.trim() === '') return false;
  try {
    return Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone !== '';
  } catch {
    return false;
  }
}

export function effectiveTimezone(sources: TimezoneSources): string {
  return (
    [sources.preference, sources.tenant, sources.forge].find((zone) => isValidTimeZone(zone)) ??
    'UTC'
  );
}
