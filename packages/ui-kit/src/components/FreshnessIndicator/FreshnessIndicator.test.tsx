import { describe, expect, it } from 'vitest';
import type { Instant } from '@procedureos/contracts';
import { screen } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { NOW } from '../../stories/fixtures.js';
import type { FreshnessState } from '../../views/trace.js';
import { FreshnessIndicator } from './FreshnessIndicator.js';

const FIVE_MINUTES_AGO = '2026-12-16T09:25:00.000Z' as Instant;
const TWO_HOURS_AGO = '2026-12-16T07:05:00.000Z' as Instant;
const indicator = (): HTMLElement => screen.getByTestId('pos-freshness');

describe('FreshnessIndicator', () => {
  it('shows when context was checked against its limit, in neutral tone when fresh', () => {
    renderWithIntl(
      <FreshnessIndicator
        checkedAt={FIVE_MINUTES_AGO}
        state="FRESH"
        toleranceSeconds={900}
        now={NOW}
      />,
    );
    expect(indicator().textContent).toBe(
      'Checked 5 minutes ago (limit 15 minutes) (Dec 16, 2026, 9:25 AM UTC)',
    );
    expect(indicator().dataset['posTone']).toBe('neutral');
    const time = indicator().querySelector('time');
    expect(time?.getAttribute('dateTime')).toBe(FIVE_MINUTES_AGO);
    expect(time?.getAttribute('title')).toBe('Dec 16, 2026, 9:25 AM UTC');
  });

  it('marks stale with a warning glyph and the word "Stale"', () => {
    renderWithIntl(
      <FreshnessIndicator
        checkedAt={TWO_HOURS_AGO}
        state="STALE"
        toleranceSeconds={900}
        now={NOW}
      />,
    );
    expect(indicator().dataset['posTone']).toBe('warning');
    expect(indicator().dataset['posFreshness']).toBe('STALE');
    expect(screen.getByText('Stale')).toBeTruthy();
    expect(indicator().textContent).toContain('Checked 2 hours ago (limit 15 minutes)');
    expect(indicator().querySelector('svg')).not.toBeNull();
  });

  it('says freshness is unknown', () => {
    renderWithIntl(<FreshnessIndicator checkedAt={TWO_HOURS_AGO} state="UNKNOWN" now={NOW} />);
    expect(indicator().dataset['posTone']).toBe('warning');
    expect(screen.getByText('Freshness unknown')).toBeTruthy();
  });

  it('reads a state from a newer server as unknown', () => {
    renderWithIntl(
      <FreshnessIndicator
        checkedAt={TWO_HOURS_AGO}
        state={'EXPIRING' as FreshnessState}
        now={NOW}
      />,
    );
    expect(indicator().dataset['posFreshness']).toBe('UNKNOWN');
    expect(screen.getByText('Freshness unknown')).toBeTruthy();
  });

  it('takes the state from the server rather than recomputing it', () => {
    renderWithIntl(
      <FreshnessIndicator
        checkedAt={'2026-12-13T09:30:00.000Z' as Instant}
        state="FRESH"
        toleranceSeconds={60}
        now={NOW}
      />,
    );
    expect(indicator().dataset['posTone']).toBe('neutral');
    expect(screen.queryByText('Stale')).toBeNull();
    expect(indicator().textContent).toContain('Checked 3 days ago (limit 1 minute)');
  });

  it.each([undefined, 0, -5])('omits the limit when tolerance is %s', (toleranceSeconds) => {
    renderWithIntl(
      <FreshnessIndicator
        checkedAt={'2026-12-15T09:30:00.000Z' as Instant}
        state="FRESH"
        {...(toleranceSeconds === undefined ? {} : { toleranceSeconds })}
        now={NOW}
      />,
    );
    expect(indicator().textContent).toBe('Checked yesterday (Dec 15, 2026, 9:30 AM UTC)');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <FreshnessIndicator
        checkedAt={TWO_HOURS_AGO}
        state="STALE"
        toleranceSeconds={900}
        now={NOW}
      />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
