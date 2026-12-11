import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { NamespaceBanner } from './NamespaceBanner.js';

const namespaces = [
  { namespace: 'demo-acme', label: 'Acme supplier demo' },
  { namespace: 'demo-retro', label: 'Retrospective replay' },
];

describe('NamespaceBanner', () => {
  it('is a labelled region listing each namespace', () => {
    renderWithIntl(<NamespaceBanner namespaces={namespaces} />);
    const region = screen.getByRole('region', { name: 'Demo data on this page' });
    const items = within(region).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Acme supplier demo (demo-acme)',
      'Retrospective replay (demo-retro)',
    ]);
  });

  it('uses the requested heading level', () => {
    renderWithIntl(<NamespaceBanner namespaces={namespaces} headingLevel={3} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Demo data on this page' })).toBeTruthy();
  });

  it('renders nothing without namespaces', () => {
    const { container } = renderWithIntl(<NamespaceBanner namespaces={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(<NamespaceBanner namespaces={namespaces} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
