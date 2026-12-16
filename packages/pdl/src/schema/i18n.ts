import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { addPdlIssue, closedObject } from './refine.js';

/**
 * Label bundles (design §4.1.19, S06-DR-024, T06-005). Only the shape is checked here; locale tags
 * and label keys are checked when labels are resolved (`LOCALE_INVALID`, `LABEL_KEY_UNKNOWN`).
 */

export const DEFAULT_LOCALE = 'en-US';
export const LABEL_TEXT_MAX_CHARS = 4_000;
export const BUNDLE_KEYS_MAX = 10_000;

const BundleSchema = z.record(z.string().min(1).max(300), z.string().max(LABEL_TEXT_MAX_CHARS));

export const I18nSchema = closedObject({
  defaultLocale: z.string().min(2).max(35).optional(),
  bundles: z
    .record(z.string().min(2).max(35), BundleSchema)
    .check(
      z.superRefine((bundles, ctx) => {
        const locales = Object.keys(bundles);
        if (locales.length > DOCUMENT_LIMITS.i18nLocales) {
          addPdlIssue(
            ctx,
            'LIMIT_EXCEEDED',
            `At most ${String(DOCUMENT_LIMITS.i18nLocales)} locales.`,
            [],
            {
              limit: DOCUMENT_LIMITS.i18nLocales,
            },
          );
        }
        for (const locale of locales) {
          if (Object.keys(bundles[locale] ?? {}).length > BUNDLE_KEYS_MAX) {
            addPdlIssue(
              ctx,
              'LIMIT_EXCEEDED',
              `At most ${String(BUNDLE_KEYS_MAX)} labels per locale.`,
              [locale],
              {
                limit: BUNDLE_KEYS_MAX,
              },
            );
          }
        }
      }),
    )
    .optional(),
});
export type I18n = z.output<typeof I18nSchema>;
