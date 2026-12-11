import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import {
  ACTIVE_HOLDS,
  HOLDS_FAILED,
  NOW,
  NO_HOLDS,
  QUALIFICATION_ADVERSE,
  QUALIFICATION_EXPIRING,
  QUALIFICATION_EXTERNAL_PENDING,
  QUALIFICATION_NORMAL,
  QUALIFICATION_REFERENCE_UNKNOWN,
} from '../../stories/fixtures.js';
import { assertNoSuccessToneWhen } from '../../testing/successTone.js';
import { QualificationStatusSummary } from './QualificationStatusSummary.js';

const badge = (): HTMLElement => screen.getByTestId('pos-disposition-badge');

describe('QualificationStatusSummary', () => {
  it('shows success only when every gated region loaded clean (F-NORMAL)', () => {
    renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_NORMAL}
        state="READY"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    expect(screen.getByRole('region', { name: 'Current qualification' })).toBeTruthy();
    expect(badge().textContent).toBe('Qualified');
    expect(badge().dataset['posTone']).toBe('success');
    expect(screen.getByText('No restrictions')).toBeTruthy();
    expect(screen.getByText('No active holds')).toBeTruthy();
    expect(screen.getByText('No open findings')).toBeTruthy();
  });

  it('renders the restricted disposition in warning tone with counts (F-ADVERSE)', () => {
    const { container } = renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_ADVERSE}
        state="READY"
        holds={ACTIVE_HOLDS}
        now={NOW}
      />,
    );
    expect(badge().textContent).toBe('Qualified with restrictions');
    expect(badge().dataset['posTone']).toBe('warning');
    expect(screen.getByText('2 restrictions')).toBeTruthy();
    expect(screen.getByText('1 active hold')).toBeTruthy();
    expect(screen.getByText('1 open finding')).toBeTruthy();
    assertNoSuccessToneWhen('the qualification is restricted', container);
  });

  it('warns when the expiry is inside the warning window', () => {
    renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_EXPIRING}
        state="READY"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    expect(badge().dataset['posTone']).toBe('warning');
    expect(screen.getByText('Expires within 12 days')).toBeTruthy();
  });

  it('never says "confirmed" while the external system is pending', () => {
    const { container } = renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_EXTERNAL_PENDING}
        state="READY"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    expect(badge().dataset['posTone']).toBe('warning');
    expect(screen.getByText('Awaiting external confirmation from SAP S/4HANA.')).toBeTruthy();
    expect(container.textContent).not.toMatch(/confirmed by/i);
  });

  it('pairs every disposition with the authority boundary (S17-AC-020)', () => {
    renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_NORMAL}
        state="READY"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    const region = screen.getByRole('region', { name: 'Current qualification' });
    expect(within(region).getByRole('group', { name: 'Decision authority' }).textContent).toContain(
      'Internal record only.',
    );
  });

  it('labels the reference adapter timeout (S17-AC-020)', () => {
    renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_REFERENCE_UNKNOWN}
        state="READY"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    expect(screen.getByText(/External result unknown — reconciliation pending since/)).toBeTruthy();
    expect(screen.getByText('Reference adapter — not a production system')).toBeTruthy();
  });

  it.each([
    ['failed', HOLDS_FAILED],
    ['omitted', undefined],
  ] as const)('shows no verdict color when holds are %s', (_case, holds) => {
    const { container } = renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_NORMAL}
        state="READY"
        {...(holds === undefined ? {} : { holds })}
        now={NOW}
      />,
    );
    expect(badge().dataset['posTone']).toBe('neutral');
    expect(screen.getByText('Hold status unavailable')).toBeTruthy();
    expect(
      screen.getByText(
        'Holds or external confirmation could not be checked, so this status is shown without a verdict color.',
      ),
    ).toBeTruthy();
    assertNoSuccessToneWhen('holds did not load', container);
  });

  it.each(['ERROR', 'PARTIAL', 'DENIED', 'NOT_AVAILABLE', 'STALE'] as const)(
    'when the region is %s, warns not to rely on execution completion (S17-AC-009)',
    (state) => {
      const { container } = renderWithIntl(
        <QualificationStatusSummary
          status={QUALIFICATION_NORMAL}
          state={state}
          holds={NO_HOLDS}
          now={NOW}
        />,
      );
      expect(screen.getByTestId('pos-qualification-unavailable').textContent).toBe(
        'Current qualification status unavailable — do not rely on execution completion as qualification',
      );
      expect(screen.queryByTestId('pos-disposition-badge')).toBeNull();
      assertNoSuccessToneWhen(`the qualification region is ${state}`, container);
    },
  );

  it('is busy while loading', () => {
    renderWithIntl(<QualificationStatusSummary status={null} state="LOADING" now={NOW} />);
    const region = screen.getByRole('region', { name: 'Current qualification' });
    expect(region.getAttribute('aria-busy')).toBe('true');
  });

  it('renders the validity interval as half-open with machine-readable times', () => {
    const { container } = renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_NORMAL}
        state="READY"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    const times = Array.from(container.querySelectorAll('time')).map((time) =>
      time.getAttribute('dateTime'),
    );
    expect(times).toEqual(['2026-06-01T00:00:00.000Z', '2027-06-01T00:00:00.000Z']);
    expect(screen.getByText(/\(not included\)/).textContent).toBe(
      'From Jun 1, 2026, 12:00 AM UTC until Jun 1, 2027, 12:00 AM UTC (not included)',
    );
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <QualificationStatusSummary
        status={QUALIFICATION_ADVERSE}
        state="READY"
        holds={ACTIVE_HOLDS}
        now={NOW}
      />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
