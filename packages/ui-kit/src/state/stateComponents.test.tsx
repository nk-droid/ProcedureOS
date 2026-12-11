import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithIntl } from '../../test/render.js';
import { axeViolations } from '../../test/axe.js';
import { EmptyState } from '../components/EmptyState/EmptyState.js';
import { ErrorState } from '../components/ErrorState/ErrorState.js';
import { LoadingState } from '../components/LoadingState/LoadingState.js';
import { NotAvailableState } from '../components/NotAvailableState/NotAvailableState.js';
import { PartialDataBanner } from '../components/PartialDataBanner/PartialDataBanner.js';
import { PermissionDeniedState } from '../components/PermissionDeniedState/PermissionDeniedState.js';
import { StaleState } from '../components/StaleState/StaleState.js';
import { NOW } from '../stories/fixtures.js';
import { findSuccessToneElements } from '../testing/successTone.js';

const id = 'cor_01JF3Z8K2Q9W4X7Y6V5T3R1N0M';

/** One element per region state of the `DataBoundary` machine (design §5.1.1, S17-DR-022). */
const SEVEN_STATES: readonly (readonly [string, ReactElement])[] = [
  ['loading', <LoadingState key="loading" />],
  ['empty', <EmptyState key="empty" title="Nothing yet" description="Items appear here." />],
  ['partial', <PartialDataBanner key="partial" missing={['Holds']} />],
  ['permission-denied', <PermissionDeniedState key="denied" requiredRole="Auditor" />],
  ['not-available', <NotAvailableState key="na" />],
  ['stale', <StaleState key="stale" kind="RECORD_CHANGED" onRefresh={() => undefined} />],
  ['error', <ErrorState key="error" message="Failed." onRetry={() => undefined} />],
];

describe('state components (S17-DR-022, S17-AC-002)', () => {
  it.each(SEVEN_STATES)('%s renders without axe violations or a success tone', async (_, ui) => {
    const { container } = renderWithIntl(ui);
    expect(await axeViolations(container)).toEqual([]);
    expect(findSuccessToneElements(container)).toEqual([]);
  });

  it('marks the loading region busy, with a text alternative', () => {
    renderWithIntl(<LoadingState rows={2} />);
    const region = screen.getByRole('status');
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(region.textContent).toBe('Loading…');
    expect(region.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });

  it('renders one fixed not-available copy, so a hidden and a missing resource look alike', () => {
    const withoutIds = (html: string): string => html.replaceAll(/:r[0-9a-z]+:/g, '');
    const forbidden = renderWithIntl(<NotAvailableState />).container.innerHTML;
    const missing = renderWithIntl(<NotAvailableState />).container.innerHTML;
    expect(withoutIds(forbidden)).toBe(withoutIds(missing));
    expect(screen.getAllByRole('heading')[0]?.textContent).toBe('This item is not available');
  });

  it('takes page focus as an h1 when it is the whole page', () => {
    renderWithIntl(<NotAvailableState headingLevel={1} />);
    expect(screen.getByRole('heading', { level: 1 }).getAttribute('tabindex')).toBe('-1');
  });

  it('names the role to ask for when the server gave one', () => {
    renderWithIntl(<PermissionDeniedState requiredRole="Organization admin" />);
    expect(screen.getByTestId('pos-permission-denied').textContent).toContain(
      'ask a ProcedureOS administrator for the Organization admin role',
    );
  });

  it('offers a refresh on stale data and says the input is kept, never resubmitting', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    renderWithIntl(<StaleState kind="RECORD_CHANGED" onRefresh={onRefresh} inputKept announce />);
    const region = screen.getByRole('alert');
    expect(region.textContent).toContain('Your input is kept and was not submitted again');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('ignores refresh clicks while a refresh is in flight', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    renderWithIntl(<StaleState kind="DATA_AGE" onRefresh={onRefresh} refreshing asOf={NOW} />);
    const button = screen.getByRole('button', { name: 'Refresh' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await user.click(button);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.getByTestId('pos-stale').querySelector('time')?.getAttribute('dateTime')).toBe(
      NOW,
    );
  });

  it('names every missing section and nothing when none is missing', () => {
    const { container } = renderWithIntl(
      <PartialDataBanner missing={['Holds', 'External confirmation']} correlationId={id} />,
    );
    expect(container.textContent).toContain('Not loaded: Holds and External confirmation.');
    expect(container.textContent).toContain(id);
    expect(renderWithIntl(<PartialDataBanner missing={[]} />).container.textContent).toBe('');
  });

  it('announces errors only when asked, and retries on request', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderWithIntl(<ErrorState message="Failed." correlationId={id} onRetry={onRetry} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('pos-error-state').textContent).toContain(id);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    renderWithIntl(<ErrorState message="Refused." announce />);
    expect(screen.getByRole('alert').textContent).toContain('Refused.');
  });

  it('shows the permitted action of an empty region', () => {
    renderWithIntl(
      <EmptyState
        title="No members"
        actions={
          <button type="button" onClick={() => undefined}>
            Assign
          </button>
        }
      />,
    );
    expect(screen.getByRole('button', { name: 'Assign' })).toBeTruthy();
    expect(screen.getByTestId('pos-empty-state').getAttribute('data-pos-state')).toBe('EMPTY');
  });
});
