import type { Instant } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DAY_MS, deriveValidity } from '../../src/domain/disposition/derive-validity.js';

/** T13-014: a derived validity never exceeds the policy maximum and never extends a bound. */
const MIN = Date.parse('2026-01-01T00:00:00.000Z');
const MAX = Date.parse('2035-01-01T00:00:00.000Z');
const instant = fc
  .integer({ min: MIN, max: MAX })
  .map((ms) => new Date(ms).toISOString() as Instant);
const maybe = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: null });

describe('deriveValidity (property)', () => {
  it('never ends after the maximum, any bound, or at or before it starts', () => {
    fc.assert(
      fc.property(
        instant,
        maybe(fc.integer({ min: 1, max: 3650 })),
        maybe(instant),
        maybe(instant),
        fc.boolean(),
        (at, maximumValidityDays, evidenceExpiry, requestedValidUntil, openEnded) => {
          const result = deriveValidity({
            at,
            maximumValidityDays,
            evidenceExpiry,
            requestedValidUntil,
            openEnded,
          });
          // Every violated property, by name; a refusal violates nothing.
          const violations: string[] = [];
          if (result.ok) {
            const from = Date.parse(at);
            const until =
              result.validUntil === null ? Number.POSITIVE_INFINITY : Date.parse(result.validUntil);
            if (result.effectiveFrom !== at) violations.push('effectiveFrom');
            if (until <= from) violations.push('ends at or before start');
            if (result.validUntil === null && !openEnded) violations.push('unbounded');
            if (maximumValidityDays !== null && until > from + maximumValidityDays * DAY_MS) {
              violations.push('exceeds maximum');
            }
            for (const bound of [evidenceExpiry, requestedValidUntil]) {
              if (bound !== null && until > Date.parse(bound)) violations.push('extends a bound');
            }
          }
          expect(violations).toEqual([]);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('refuses a requested end beyond the maximum', () => {
    fc.assert(
      fc.property(
        instant,
        fc.integer({ min: 1, max: 3650 }),
        fc.integer({ min: 1 }),
        (at, days, extra) => {
          const requested = new Date(
            Date.parse(at) + days * DAY_MS + extra,
          ).toISOString() as Instant;
          expect(
            deriveValidity({
              at,
              maximumValidityDays: days,
              evidenceExpiry: null,
              requestedValidUntil: requested,
              openEnded: false,
            }),
          ).toEqual({ ok: false, reason: 'VALIDITY_EXCEEDS_POLICY' });
        },
      ),
    );
  });
});
