import { describe, expect, it, vi } from 'vitest';
import type { ControlledActionKind } from '@procedureos/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { HOLD_CHANGE_REVIEW } from '../../stories/fixtures.js';
import { HoldBanner } from './HoldBanner.js';

describe('HoldBanner', () => {
  it('is a labelled region describing each hold', () => {
    renderWithIntl(<HoldBanner holds={[HOLD_CHANGE_REVIEW]} />);
    const region = screen.getByRole('region', { name: 'Active operational holds' });
    const hold = within(region).getByTestId('pos-hold');
    expect(hold.textContent).toContain(
      'Source procedure changed: porosity acceptance criteria under review',
    );
    expect(hold.textContent).toContain('Blocks: step completion and qualification decisions');
    expect(hold.querySelector('time')?.getAttribute('dateTime')).toBe('2026-12-15T16:20:00.000Z');
    expect(within(hold).getByText('The change review is dispositioned')).toBeTruthy();
    expect(within(hold).getByText('A quality manager approves the release')).toBeTruthy();
  });

  it('cannot be dismissed', () => {
    renderWithIntl(<HoldBanner holds={[HOLD_CHANGE_REVIEW]} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('opens the originating change review', async () => {
    const user = userEvent.setup();
    const onOpenChangeReview = vi.fn();
    renderWithIntl(
      <HoldBanner holds={[HOLD_CHANGE_REVIEW]} onOpenChangeReview={onOpenChangeReview} />,
    );
    await user.click(screen.getByRole('button', { name: 'Open change review' }));
    expect(onOpenChangeReview).toHaveBeenCalledWith('chr_porosity');
  });

  it('names an action kind from a newer server instead of hiding it', () => {
    const actionKinds = ['NEW_KIND'] as unknown as readonly ControlledActionKind[];
    renderWithIntl(<HoldBanner holds={[{ ...HOLD_CHANGE_REVIEW, actionKinds }]} />);
    expect(screen.getByText('Blocks: unrecognized action (NEW_KIND)')).toBeTruthy();
  });

  it('renders nothing without holds', () => {
    const { container } = renderWithIntl(<HoldBanner holds={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <HoldBanner holds={[HOLD_CHANGE_REVIEW]} onOpenChangeReview={() => undefined} />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
