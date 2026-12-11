import { describe, expect, it } from 'vitest';
import { CANONICAL_ENUMS } from '@procedureos/contracts';
import type { ExternalApplicationStatus, Instant } from '@procedureos/contracts';
import {
  EXTERNAL_ACKNOWLEDGED,
  FINDING_NCR_204,
  HOLD_CHANGE_REVIEW,
  NOW,
  QUALIFICATION_NORMAL,
  RESTRICTION_VOLUME,
} from '../stories/fixtures.js';
import type { RegionState } from '../state/regionState.js';
import type { QualificationStatusView } from '../views/qualification.js';
import { daysUntil, dispositionBadgeSpec, selectDispositionTone } from './dispositionTone.js';
import type { DispositionGateRegions, DispositionToneInput } from './dispositionTone.js';

const READY: DispositionGateRegions = { qualification: 'READY', holds: 'EMPTY', external: 'READY' };
const base: DispositionToneInput = {
  status: QUALIFICATION_NORMAL,
  regions: READY,
  activeHolds: [],
  now: NOW,
};
const tone = (overrides: Partial<DispositionToneInput>): string =>
  selectDispositionTone({ ...base, ...overrides });
const qualified = (overrides: Partial<QualificationStatusView>): QualificationStatusView => ({
  ...QUALIFICATION_NORMAL,
  ...overrides,
});
const inDays = (days: number): Instant =>
  new Date(Date.parse(NOW) + days * 86_400_000).toISOString() as Instant;

const UNSETTLED: readonly RegionState[] = [
  'LOADING',
  'PARTIAL',
  'DENIED',
  'NOT_AVAILABLE',
  'STALE',
  'ERROR',
];

describe('selectDispositionTone (S17-DR-032, design §5.7.3)', () => {
  it('is success only when every condition holds', () => {
    expect(tone({})).toBe('success');
  });

  it('treats EMPTY regions as loaded', () => {
    expect(tone({ regions: { qualification: 'EMPTY', holds: 'EMPTY', external: 'EMPTY' } })).toBe(
      'success',
    );
  });

  it('is neutral-pending without a status', () => {
    expect(tone({ status: null })).toBe('neutral-pending');
  });

  describe.each(['qualification', 'holds', 'external'] as const)('when the %s region', (region) => {
    it.each(UNSETTLED)('is %s it is neutral-pending (S17-AC-009)', (state) => {
      expect(tone({ regions: { ...READY, [region]: state } })).toBe('neutral-pending');
    });
  });

  it.each([
    ['PENDING', 'neutral'],
    ['QUALIFIED_WITH_RESTRICTIONS', 'warning'],
    ['ON_HOLD', 'danger'],
    ['SUSPENDED', 'danger'],
    ['EXPIRED', 'danger'],
    ['REVOKED', 'danger'],
  ] as const)('maps %s to %s', (disposition, expected) => {
    expect(tone({ status: qualified({ disposition }) })).toBe(expected);
  });

  it('covers every canonical disposition', () => {
    const tones = CANONICAL_ENUMS.QualificationDisposition.map((disposition) =>
      tone({ status: qualified({ disposition }) }),
    );
    expect(tones).not.toContain(undefined);
  });

  it('falls back to neutral for a disposition from a newer server', () => {
    const status = {
      ...QUALIFICATION_NORMAL,
      disposition: 'PROVISIONAL',
    } as unknown as QualificationStatusView;
    expect(tone({ status })).toBe('neutral');
  });

  it('warns on restrictions, active holds or open findings', () => {
    expect(tone({ status: qualified({ restrictions: [RESTRICTION_VOLUME] }) })).toBe('warning');
    expect(tone({ activeHolds: [HOLD_CHANGE_REVIEW] })).toBe('warning');
    expect(tone({ status: qualified({ openFindings: [FINDING_NCR_204] }) })).toBe('warning');
  });

  it.each(CANONICAL_ENUMS.ExternalApplicationStatus)(
    'with external authority and status %s is success only when ACKNOWLEDGED',
    (status: ExternalApplicationStatus) => {
      const result = tone({
        status: qualified({
          authority: 'EXTERNAL_SYSTEM',
          external: { ...EXTERNAL_ACKNOWLEDGED, status },
        }),
      });
      expect(result).toBe(status === 'ACKNOWLEDGED' ? 'success' : 'warning');
    },
  );

  it('warns on external authority without an application view', () => {
    expect(tone({ status: qualified({ authority: 'EXTERNAL_SYSTEM' }) })).toBe('warning');
  });

  it.each([
    [1, 'warning'],
    [12, 'warning'],
    [30, 'warning'],
    [31, 'success'],
    [-3, 'warning'],
  ] as const)('with validity ending in %i days is %s (30-day window)', (days, expected) => {
    expect(tone({ status: qualified({ validUntil: inDays(days) }) })).toBe(expected);
  });

  it('honours a custom warning window', () => {
    const status = qualified({ validUntil: inDays(12) });
    expect(tone({ status, warningWindowDays: 7 })).toBe('success');
    expect(tone({ status, warningWindowDays: 14 })).toBe('warning');
  });

  it('warns when the validity end cannot be read', () => {
    expect(tone({ status: qualified({ validUntil: 'soon' as Instant }) })).toBe('warning');
  });

  it('never returns success unless every gate passes (exhaustive combinations)', () => {
    const flags = [false, true];
    for (const restricted of flags)
      for (const held of flags)
        for (const finding of flags)
          for (const external of CANONICAL_ENUMS.ExternalApplicationStatus)
            for (const expiring of flags) {
              const status = qualified({
                restrictions: restricted ? [RESTRICTION_VOLUME] : [],
                openFindings: finding ? [FINDING_NCR_204] : [],
                authority: 'EXTERNAL_SYSTEM',
                external: { ...EXTERNAL_ACKNOWLEDGED, status: external },
                validUntil: inDays(expiring ? 5 : 90),
              });
              const clean =
                !restricted && !held && !finding && external === 'ACKNOWLEDGED' && !expiring;
              const result = tone({ status, activeHolds: held ? [HOLD_CHANGE_REVIEW] : [] });
              expect(result === 'success').toBe(clean);
            }
  });
});

describe('daysUntil', () => {
  it('rounds partial days up and rejects unparseable instants', () => {
    expect(daysUntil(inDays(1.5), NOW)).toBe(2);
    expect(daysUntil(NOW, NOW)).toBe(0);
    expect(daysUntil('later' as Instant, NOW)).toBeNull();
  });
});

describe('dispositionBadgeSpec', () => {
  it('uses a pending glyph without a verdict while gated regions load', () => {
    expect(dispositionBadgeSpec('neutral-pending', 'QUALIFIED')).toEqual({
      tone: 'neutral',
      icon: 'pending',
    });
  });

  it('uses the success glyph only for success', () => {
    expect(dispositionBadgeSpec('success', 'QUALIFIED')).toEqual({
      tone: 'success',
      icon: 'success',
    });
    expect(dispositionBadgeSpec('warning', 'QUALIFIED')).toEqual({
      tone: 'warning',
      icon: 'complete',
    });
  });

  it('marks an unknown disposition with the unknown glyph', () => {
    expect(dispositionBadgeSpec('neutral', 'PROVISIONAL')).toEqual({
      tone: 'neutral',
      icon: 'unknown',
    });
  });
});
