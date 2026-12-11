import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { RESTRICTION_INSPECTION, RESTRICTION_VOLUME } from '../../stories/fixtures.js';
import { RestrictionList } from './RestrictionList.js';

describe('RestrictionList', () => {
  it('lists each restriction with kind, description, owner, end date and status', () => {
    renderWithIntl(
      <RestrictionList restrictions={[RESTRICTION_VOLUME, RESTRICTION_INSPECTION]} state="READY" />,
    );
    const items = within(screen.getByRole('list', { name: 'Restrictions' })).getAllByRole(
      'listitem',
    );
    expect(items).toHaveLength(2);
    const [volume, inspection] = items;
    expect(volume?.textContent).toContain('Volume limit');
    expect(volume?.textContent).toContain(
      'Deliveries limited to 500 units per lot until CAPA-88 is verified effective.',
    );
    expect(volume?.textContent).toContain('Supplier quality engineer (role)');
    expect(volume?.querySelector('time')?.getAttribute('dateTime')).toBe(
      '2027-03-31T00:00:00.000Z',
    );
    expect(within(volume!).getByTestId('pos-status-badge').textContent).toBe('Active');
    expect(inspection?.textContent).toContain('Dana Novak');
    expect(inspection?.textContent).toContain('No end date recorded');
  });

  it.each(['READY', 'EMPTY'] as const)('says none recorded only once loaded (%s)', (state) => {
    renderWithIntl(<RestrictionList restrictions={[]} state={state} />);
    expect(screen.getByText('No restrictions recorded.')).toBeTruthy();
  });

  it.each(['LOADING', 'ERROR', 'DENIED', 'PARTIAL'] as const)(
    'never says none while %s (S17-DR-027)',
    (state) => {
      const { container } = renderWithIntl(<RestrictionList restrictions={[]} state={state} />);
      expect(container.textContent).not.toContain('No restrictions');
    },
  );

  it('marks loading as busy', () => {
    renderWithIntl(<RestrictionList restrictions={[]} state="LOADING" />);
    expect(screen.getByTestId('pos-restriction-list').getAttribute('aria-busy')).toBe('true');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <RestrictionList restrictions={[RESTRICTION_VOLUME, RESTRICTION_INSPECTION]} state="READY" />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
