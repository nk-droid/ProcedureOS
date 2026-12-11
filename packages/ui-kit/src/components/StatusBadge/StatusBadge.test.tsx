import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { StatusBadge } from './StatusBadge.js';

describe('StatusBadge', () => {
  it('renders visible text with a decorative icon', () => {
    renderWithIntl(<StatusBadge domain="step" value="BLOCKED" />);
    const badge = screen.getByTestId('pos-status-badge');
    expect(badge.textContent).toBe('Blocked');
    expect(badge.dataset['posTone']).toBe('danger');
    expect(badge.querySelector('svg')).not.toBeNull();
    expect(badge.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
  });

  it('renders execution COMPLETED with the neutral tone', () => {
    renderWithIntl(<StatusBadge domain="execution" value="COMPLETED" />);
    expect(
      screen.getByText('Completed').closest('[data-pos-tone]')?.getAttribute('data-pos-tone'),
    ).toBe('neutral');
  });

  it('renders an unknown value as a neutral "Unrecognized status" without crashing (E-21)', () => {
    renderWithIntl(<StatusBadge domain="disposition" value="PROVISIONAL" />);
    const badge = screen.getByTestId('pos-status-badge');
    expect(badge.textContent).toBe('Unrecognized status (PROVISIONAL)');
    expect(badge.dataset['posTone']).toBe('neutral');
  });

  it('exposes domain and value for DOM assertions', () => {
    renderWithIntl(<StatusBadge domain="hold" value="ACTIVE" />);
    const badge = screen.getByTestId('pos-status-badge');
    expect(badge.dataset['posDomain']).toBe('hold');
    expect(badge.dataset['posValue']).toBe('ACTIVE');
  });

  it('keeps text in bold emphasis', () => {
    renderWithIntl(<StatusBadge domain="evidenceAcceptance" value="ACCEPTED" emphasis="bold" />);
    expect(screen.getByText('Accepted')).toBeTruthy();
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(<StatusBadge domain="coverage" value="PARTIAL" />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
