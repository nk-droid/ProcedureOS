import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import {
  ACTIVE_HOLDS,
  EXECUTION_HISTORICAL,
  NOW,
  NO_HOLDS,
  QUALIFICATION_HISTORICAL,
} from '../../stories/fixtures.js';
import { assertNoSuccessToneWhen } from '../../testing/successTone.js';
import { ExecutionVsQualificationPanel } from './ExecutionVsQualificationPanel.js';

describe('ExecutionVsQualificationPanel', () => {
  it('separates the historical run from the current qualification (S17-DR-031)', () => {
    renderWithIntl(
      <ExecutionVsQualificationPanel
        execution={EXECUTION_HISTORICAL}
        qualification={QUALIFICATION_HISTORICAL}
        qualificationState="READY"
        holds={ACTIVE_HOLDS}
        now={NOW}
      />,
    );
    const historical = screen.getByRole('region', { name: 'This execution (historical record)' });
    const current = screen.getByRole('region', { name: 'Current qualification' });
    expect(historical.contains(current)).toBe(false);
    expect(
      within(historical).getByText('Supplier first-article qualification, version 2.1.0'),
    ).toBeTruthy();
    expect(within(historical).getByText('Retrospective')).toBeTruthy();
  });

  it('shows RUN-HISTORICAL with a neutral outcome and no green anywhere (S17-AC-008)', () => {
    const { container } = renderWithIntl(
      <ExecutionVsQualificationPanel
        execution={EXECUTION_HISTORICAL}
        qualification={QUALIFICATION_HISTORICAL}
        qualificationState="READY"
        holds={ACTIVE_HOLDS}
        now={NOW}
      />,
    );
    const historical = screen.getByRole('region', { name: 'This execution (historical record)' });
    const outcome = within(historical).getByTestId('pos-status-badge');
    expect(outcome.textContent).toBe('Completed');
    expect(outcome.dataset['posTone']).toBe('neutral');
    const disposition = screen.getByTestId('pos-disposition-badge');
    expect(disposition.textContent).toBe('Qualified with restrictions');
    expect(disposition.dataset['posTone']).toBe('warning');
    expect(screen.getByText('2 restrictions')).toBeTruthy();
    expect(screen.getByText('2 open findings')).toBeTruthy();
    expect(screen.getByTestId('pos-qualification-summary').textContent).toContain(
      'until Mar 31, 2027, 12:00 AM UTC (not included)',
    );
    assertNoSuccessToneWhen('RUN-HISTORICAL is viewed', container);
  });

  it('keeps the qualification warning when that region fails (S17-AC-009)', () => {
    const { container } = renderWithIntl(
      <ExecutionVsQualificationPanel
        execution={EXECUTION_HISTORICAL}
        qualification={null}
        qualificationState="ERROR"
        holds={NO_HOLDS}
        now={NOW}
      />,
    );
    expect(
      screen.getByText(
        'Current qualification status unavailable — do not rely on execution completion as qualification',
      ),
    ).toBeTruthy();
    assertNoSuccessToneWhen('the qualification region failed', container);
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <ExecutionVsQualificationPanel
        execution={EXECUTION_HISTORICAL}
        qualification={QUALIFICATION_HISTORICAL}
        qualificationState="READY"
        holds={ACTIVE_HOLDS}
        now={NOW}
      />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
