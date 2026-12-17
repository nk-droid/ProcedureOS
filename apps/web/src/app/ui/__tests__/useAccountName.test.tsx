/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { useAccountName } from '../useAccountName.js';

const forge = vi.hoisted(() => ({
  getJiraDisplayName: vi.fn<(accountId: string) => Promise<string | undefined>>(),
}));
vi.mock('../../bridge/forge.js', () => forge);

const ACCOUNT = '557058:author-0001';
let rendered: Rendered | undefined;

afterEach(() => {
  rendered?.unmount();
  rendered = undefined;
  forge.getJiraDisplayName.mockReset();
});

function Name(): React.JSX.Element {
  return <span>{useAccountName(ACCOUNT)}</span>;
}

async function show(): Promise<HTMLElement> {
  const client = new QueryClient();
  rendered = await render(
    <QueryClientProvider client={client}>
      <Name />
    </QueryClientProvider>,
    { intl: false },
  );
  return rendered.container;
}

describe('useAccountName', () => {
  it('never shows the account ID while the name is loading, then shows the name', async () => {
    let resolve: (name: string) => void = () => undefined;
    forge.getJiraDisplayName.mockReturnValue(
      new Promise<string>((r) => {
        resolve = r;
      }),
    );
    const container = await show();
    expect(container.textContent).toBe('…');
    resolve('Dana Author');
    await waitFor(() => {
      expect(container.textContent).toBe('Dana Author');
    });
  });

  it('falls back to the account ID when Jira gives no name', async () => {
    forge.getJiraDisplayName.mockResolvedValue(undefined);
    const container = await show();
    await waitFor(() => {
      expect(container.textContent).toBe(ACCOUNT);
    });
  });
});
