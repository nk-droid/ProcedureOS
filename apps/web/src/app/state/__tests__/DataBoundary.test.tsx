/** @vitest-environment jsdom */
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PosError } from '../../bridge/errors.js';
import type { PosErrorCode } from '../../bridge/errors.js';
import { render } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { DataBoundary, SKELETON_DELAY_MS } from '../DataBoundary.js';
import type { DataBoundaryProps } from '../DataBoundary.js';
import type { RegionQuery } from '../region.js';

type Items = { readonly items: readonly string[]; readonly failed?: readonly string[] };

const CORRELATION_ID = `cor_${'01JTEST'.padEnd(26, '0')}`;

const loading: RegionQuery<Items> = {
  status: 'pending',
  data: undefined,
  error: null,
  isFetching: true,
};
const loaded = (data: Items, isFetching = false): RegionQuery<Items> => ({
  status: 'success',
  data,
  error: null,
  isFetching,
});
const failed = (error: unknown, data?: Items): RegionQuery<Items> => ({
  status: 'error',
  data,
  error,
  isFetching: false,
});

function posError(code: PosErrorCode, roleKey?: string): PosError {
  return new PosError({
    code,
    message: 'Server text',
    retryable: false,
    correlationId: CORRELATION_ID,
    ...(roleKey === undefined
      ? {}
      : {
          remediation: {
            kind: 'CONTACT_ROLE',
            messageKey: 'pos.remediation.contactRole',
            roleKey,
          },
        }),
  });
}

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
  vi.useRealTimers();
});

async function mount(
  props: Omit<DataBoundaryProps<Items>, 'children'> & {
    children?: DataBoundaryProps<Items>['children'];
  },
): Promise<HTMLElement> {
  view = await render(
    <DataBoundary<Items> {...props}>
      {props.children ??
        ((data) => (
          <ul data-testid="items">
            {data.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ))}
    </DataBoundary>,
  );
  return view.container;
}

const boundary = (container: HTMLElement) =>
  container.querySelector('[data-testid="pos-data-boundary"]');

/** Markup without the per-instance `useId` values. */
const markup = (container: HTMLElement) => container.innerHTML.replaceAll(/:r[0-9a-z]+:/g, '');

describe('DataBoundary', () => {
  it('shows the skeleton only after 150 ms and marks the region busy', async () => {
    vi.useFakeTimers();
    const container = await mount({ query: loading, target: 'area' });
    expect(boundary(container)?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('[data-testid="pos-loading"]')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(SKELETON_DELAY_MS - 1);
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="pos-loading"]')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    const skeleton = container.querySelector('[data-testid="pos-loading"]');
    expect(skeleton?.getAttribute('aria-busy')).toBe('true');
  });

  it('renders the data and keeps it visible, busy, while refreshing', async () => {
    const container = await mount({ query: loaded({ items: ['a'] }, true), target: 'area' });
    expect(container.querySelector('[data-testid="items"]')?.textContent).toBe('a');
    expect(boundary(container)?.getAttribute('aria-busy')).toBe('true');
    expect(boundary(container)?.getAttribute('data-pos-region')).toBe('READY');
  });

  it('is not busy once loaded', async () => {
    const container = await mount({ query: loaded({ items: ['a'] }), target: 'area' });
    expect(boundary(container)?.getAttribute('aria-busy')).toBe('false');
  });

  it('renders the empty state only when the owner says the data is empty', async () => {
    const container = await mount({
      query: loaded({ items: [] }),
      target: 'area',
      isEmpty: (data) => data.items.length === 0,
      empty: <p data-testid="empty-slot" />,
    });
    expect(container.querySelector('[data-testid="empty-slot"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="items"]')).toBeNull();
  });

  it('names the missing sections and still renders what loaded', async () => {
    const container = await mount({
      query: loaded({ items: ['a'], failed: ['Holds'] }),
      target: 'area',
      missing: (data) => data.failed ?? [],
    });
    expect(container.querySelector('[data-testid="pos-partial-data"]')?.textContent).toContain(
      'Holds',
    );
    expect(container.querySelector('[data-testid="items"]')?.textContent).toBe('a');
  });

  it('renders FORBIDDEN and NOT_FOUND on a resource with identical copy', async () => {
    const forbidden = await mount({ query: failed(posError('FORBIDDEN')), target: 'resource' });
    const forbiddenMarkup = markup(forbidden);
    view?.unmount();
    const notFound = await mount({ query: failed(posError('NOT_FOUND')), target: 'resource' });
    expect(notFound.querySelector('[data-testid="pos-not-available"]')).not.toBeNull();
    expect(markup(notFound)).toBe(forbiddenMarkup);
    expect(notFound.textContent).not.toContain(CORRELATION_ID);
  });

  it('hides data it already showed when access to a resource ends', async () => {
    const container = await mount({
      query: failed(posError('FORBIDDEN'), { items: ['secret'] }),
      target: 'resource',
    });
    expect(container.textContent).not.toContain('secret');
    expect(container.querySelector('[data-testid="pos-not-available"]')).not.toBeNull();
  });

  it('renders an area refusal as permission denied naming the role', async () => {
    const container = await mount({
      query: failed(posError('FORBIDDEN', 'ORG_ADMIN')),
      target: 'area',
    });
    const denied = container.querySelector('[data-testid="pos-permission-denied"]');
    expect(denied?.textContent).toContain('Organization admin');
  });

  it('falls back to the area role when the refusal names no template role', async () => {
    const container = await mount({
      query: failed(posError('FORBIDDEN', 'roles.manage')),
      target: 'area',
      requiredRole: 'Organization admin',
    });
    const denied = container.querySelector('[data-testid="pos-permission-denied"]');
    expect(denied?.textContent).toContain('Organization admin');
    expect(denied?.textContent).not.toContain('roles.manage');
  });

  it('renders a failed first load as an error with retry and correlation ID', async () => {
    const refetch = vi.fn();
    const container = await mount({
      query: { ...failed(posError('INTERNAL_ERROR')), refetch },
      target: 'area',
    });
    const error = container.querySelector('[data-testid="pos-error-state"]');
    expect(error?.textContent).toContain(CORRELATION_ID);
    expect(error?.getAttribute('role')).toBeNull();
    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Try again',
    );
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the shown data when a refresh fails', async () => {
    const container = await mount({
      query: failed(posError('INTERNAL_ERROR'), { items: ['a'] }),
      target: 'area',
    });
    expect(container.querySelector('[data-testid="items"]')?.textContent).toBe('a');
    expect(container.querySelector('[data-testid="pos-error-state"]')).toBeNull();
  });

  it('renders a thrown non-client error as an internal error', async () => {
    const container = await mount({ query: failed(new Error('bug')), target: 'area' });
    expect(container.querySelector('[data-testid="pos-error-state"]')).not.toBeNull();
  });
});
