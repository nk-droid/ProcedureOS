import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithIntl } from '../../../test/render.js';
import { axeViolations } from '../../../test/axe.js';
import { SCOPE_RESOLVED, SCOPE_UNRESOLVED } from '../../stories/fixtures.js';
import { ScopeHeader } from './ScopeHeader.js';

function fields(): Partial<Record<string, string>> {
  const list = screen.getByTestId('pos-scope-fields');
  const terms = within(list).getAllByRole('term');
  const details = within(list).getAllByRole('definition');
  return Object.fromEntries(
    terms.map((term, index) => [term.textContent, details[index]?.textContent ?? '']),
  );
}

describe('ScopeHeader', () => {
  it('lists every scope dimension in a labelled section', () => {
    renderWithIntl(<ScopeHeader scope={SCOPE_RESOLVED} state="READY" />);
    expect(screen.getByRole('region', { name: 'Scope' })).toBeTruthy();
    expect(fields()).toEqual({
      Supplier: 'Acme Castings',
      'Supplier site': 'Brno foundry',
      'Receiving plant': 'Ulm assembly',
      'Subject type': 'Component revision',
      Subject: 'HB-200 housing',
      Revision: 'C',
    });
  });

  it('shows "Unresolved" for unresolved dimensions, never blank', () => {
    renderWithIntl(<ScopeHeader scope={SCOPE_UNRESOLVED} state="READY" />);
    const values = fields();
    expect(values['Supplier site']).toBe('Unresolved');
    expect(values['Subject']).toBe('Unresolved');
    expect(values['Revision']).toBeUndefined();
    expect(Object.values(values).filter((value) => value?.trim() === '')).toEqual([]);
  });

  it('keeps the scope version behind closed technical details with a copy button', async () => {
    const user = userEvent.setup();
    const onCopyId = vi.fn();
    renderWithIntl(<ScopeHeader scope={SCOPE_RESOLVED} state="READY" onCopyId={onCopyId} />);
    const details = screen.getByTestId('pos-technical-details');
    expect(details.hasAttribute('open')).toBe(false);
    expect(within(details).getByText(SCOPE_RESOLVED.scopeVersionId)).toBeTruthy();
    await user.click(within(details).getByText('Technical details'));
    await user.click(screen.getByRole('button', { name: 'Copy scope version ID' }));
    expect(onCopyId).toHaveBeenCalledWith(SCOPE_RESOLVED.scopeVersionId);
  });

  it('has no copy button without onCopyId', () => {
    renderWithIntl(<ScopeHeader scope={SCOPE_RESOLVED} state="READY" />);
    expect(screen.queryByRole('button', { name: 'Copy scope version ID' })).toBeNull();
  });

  it('marks the region busy while loading', () => {
    renderWithIntl(<ScopeHeader scope={null} state="LOADING" />);
    const region = screen.getByRole('region', { name: 'Scope' });
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(region.textContent).toContain('Loading scope…');
  });

  it.each(['DENIED', 'NOT_AVAILABLE', 'ERROR'] as const)(
    'renders the same unavailable copy for %s',
    (state) => {
      renderWithIntl(<ScopeHeader scope={null} state={state} />);
      expect(
        screen.getByText('The scope is not available right now, or you do not have access to it.'),
      ).toBeTruthy();
    },
  );

  it('says the scope is not established when it loaded empty', () => {
    renderWithIntl(<ScopeHeader scope={null} state="READY" />);
    expect(screen.getByText('Scope not established.')).toBeTruthy();
  });

  it('has no axe violations', async () => {
    const { container } = renderWithIntl(
      <ScopeHeader scope={SCOPE_UNRESOLVED} state="READY" onCopyId={() => undefined} />,
    );
    expect(await axeViolations(container)).toEqual([]);
  });
});
