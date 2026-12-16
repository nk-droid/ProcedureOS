import { z } from '../common/zod.js';
import { addPdlIssue } from './refine.js';

/** Fixed-length ISO-8601 durations (weeks, days, hours, minutes, seconds; S06-DR-018). */

const FIXED_DURATION =
  /^P(?!$)(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;
const UNIT_SECONDS = [604_800, 86_400, 3_600, 60, 1] as const;

/** Seconds in an ISO-8601 duration of weeks, days, hours, minutes and seconds; else null. */
export function fixedDurationSeconds(value: string): number | null {
  const match = FIXED_DURATION.exec(value);
  if (match === null) return null;
  return UNIT_SECONDS.reduce((total, unit, index) => {
    const part = match[index + 1];
    return part === undefined ? total : total + Number(part) * unit;
  }, 0);
}

const DURATION_EXPECTED = 'a duration in weeks, days, hours, minutes or seconds, such as "PT30M"';

/** A fixed-length duration within `[min, max]` (both ISO-8601; `min` defaults to zero). */
export function durationSchema(max: string, min = 'PT0S'): z.ZodString {
  const low = fixedDurationSeconds(min) ?? 0;
  const high = fixedDurationSeconds(max) ?? Number.POSITIVE_INFINITY;
  return z.string().check(
    z.superRefine<string>((value, ctx) => {
      const seconds = fixedDurationSeconds(value);
      if (seconds === null) {
        addPdlIssue(ctx, 'INVALID_FIELD_TYPE', `"${value}" is not ${DURATION_EXPECTED}.`, [], {
          expected: DURATION_EXPECTED,
        });
      } else if (seconds < low || seconds > high) {
        addPdlIssue(ctx, 'VALUE_OUT_OF_RANGE', `"${value}" is outside ${min}–${max}.`, [], {
          min,
          max,
        });
      }
    }),
  );
}
