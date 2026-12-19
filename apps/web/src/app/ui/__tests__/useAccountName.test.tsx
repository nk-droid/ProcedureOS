/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { posKeys } from '../../query/keys.js';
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

function Name({ accountId }: { accountId: string }): React.JSX.Element {
  return <span>{useAccountName(accountId)}</span>;
}

async function show(accountId = ACCOUNT, client = new QueryClient()): Promise<HTMLElement> {
  rendered = await render(
    <QueryClientProvider client={client}>
      <Name accountId={accountId} />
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

  it('names the sample people from the loaded sample workspace, without asking Jira', async () => {
    const client = new QueryClient();
    const container = await show('sample:quality-reviewer', client);
    expect(container.textContent).toBe('…');
    client.setQueryData(posKeys.query('getSampleWorkspace', {}), {
      result: {
        personas: [{ key: 'quality-reviewer', displayName: 'Tomas Lindqvist', roles: [] }],
      },
    });
    await waitFor(() => {
      expect(container.textContent).toBe('Tomas Lindqvist');
    });
    expect(forge.getJiraDisplayName).not.toHaveBeenCalled();
  });

  it('names the account that fills the sample workspace', async () => {
    const container = await show('sample:admin');
    expect(container.textContent).toBe('Sample administrator');
    expect(forge.getJiraDisplayName).not.toHaveBeenCalled();
  });
});
