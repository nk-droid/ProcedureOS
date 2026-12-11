import { describe, expect, it, vi } from 'vitest';
import type { ObligationLifecycle } from '@procedureos/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { OBLIGATION_ACTIVATED, OBLIGATION_GATE } from '../../stories/traceFixtures.js';
import { ObligationList } from './ObligationList.js';

function fields(item: HTMLElement): Partial<Record<string, string>> {
  const terms = within(item).getAllByRole('term');
  const details = within(item).getAllByRole('definition');
  return Object.fromEntries(
    terms.map((term, index) => [term.textContent, details[index]?.textContent ?? '']),
  );
}

const items = (): HTMLElement[] =>
  within(screen.getByRole('list', { name: 'Obligations' })).getAllByTestId('pos-obligation');

describe('ObligationList', () => {
  it('shows label, status, lifecycle, activating sources and required evidence (S17-DR-034)', () => {
    renderWithIntl(<ObligationList obligations={[OBLIGATION_ACTIVATED, OBLIGATION_GATE]} />);
    const [activated, gate] = items();
    expect(within(activated!).getByText('X-ray porosity report accepted for the lot')).toBeTruthy();
    expect(within(activated!).getByTestId('pos-status-badge').textContent).toBe('Active');
    expect(fields(activated!)).toEqual({
      'Applies as': 'Qualification condition',
      'Activated by finding': 'NCR-204 Porosity in HB-200 housing wall',
      'Activated by rule':
        'Restricted — you do not have access to this item. Contact Supplier quality engineer for details.',
      'Required evidence': 'Radiography report (ASTM E505 level 2 or better)',
    });
    expect(fields(gate!)['Applies as']).toBe('Execution gate');
    expect(within(gate!).getByTestId('pos-status-badge').textContent).toBe('Satisfied');
  });

  it('links a permitted source and gives a restricted one no link', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    renderWithIntl(<ObligationList obligations={[OBLIGATION_ACTIVATED]} onNavigate={onNavigate} />);
    const links = within(items()[0]!).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'NCR-204 Porosity in HB-200 housing wall',
    ]);
    await user.click(links[0]!);
    expect(onNavigate).toHaveBeenCalledWith({
      href: '/qualification/findings/qfd_ncr204',
      label: 'NCR-204 Porosity in HB-200 housing wall',
    });
  });

  it('hides activating sources when showSource is false', () => {
    renderWithIntl(<ObligationList obligations={[OBLIGATION_ACTIVATED]} showSource={false} />);
    expect(Object.keys(fields(items()[0]!))).toEqual(['Applies as', 'Required evidence']);
  });

  it('keeps the obligation ID in closed technical details', () => {
    renderWithIntl(<ObligationList obligations={[OBLIGATION_GATE]} />);
    const details = screen.getByTestId('pos-technical-details');
    expect(details.hasAttribute('open')).toBe(false);
    expect(details.textContent).toContain('Obligation ID: obl_fair');
  });

  it('names a lifecycle from a newer server', () => {
    const lifecycle = 'SUPPLIER_CONDITION' as ObligationLifecycle;
    renderWithIntl(<ObligationList obligations={[{ ...OBLIGATION_GATE, lifecycle }]} />);
    expect(screen.getByText('Unrecognized lifecycle (SUPPLIER_CONDITION)')).toBeTruthy();
  });

  it.each(['READY', 'EMPTY'] as const)('says none recorded only once loaded (%s)', (state) => {
    renderWithIntl(<ObligationList obligations={[]} state={state} />);
    expect(screen.getByText('No obligations recorded.')).toBeTruthy();
  });

  it.each(['LOADING', 'ERROR', 'DENIED', 'PARTIAL', 'STALE'] as const)(
    'never says none while %s (S17-DR-027)',
    (state) => {
      const { container } = renderWithIntl(<ObligationList obligations={[]} state={state} />);
      expect(container.textContent).not.toContain('No obligations');
    },
  );

  it('marks loading as busy', () => {
    renderWithIntl(<ObligationList obligations={[]} state="LOADING" />);
    expect(screen.getByTestId('pos-obligation-list').getAttribute('aria-busy')).toBe('true');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <ObligationList obligations={[OBLIGATION_ACTIVATED, OBLIGATION_GATE]} />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
