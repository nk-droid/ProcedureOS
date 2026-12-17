import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestJira = vi.fn();
vi.mock('@forge/bridge', () => ({ requestJira }));

const { getJiraDisplayName } = await import('../forge.js');

const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

describe('getJiraDisplayName', () => {
  beforeEach(() => {
    requestJira.mockReset();
  });

  it('reads the display name of the account from Jira as the signed-in user', async () => {
    requestJira.mockResolvedValue(reply(200, { accountId: '557058:a b', displayName: 'Uma One' }));
    await expect(getJiraDisplayName('557058:a b')).resolves.toBe('Uma One');
    expect(requestJira).toHaveBeenCalledWith('/rest/api/3/user?accountId=557058%3Aa%20b', {
      headers: { Accept: 'application/json' },
    });
  });

  it('has no name when Jira refuses or returns none', async () => {
    requestJira.mockResolvedValueOnce(reply(404, {}));
    await expect(getJiraDisplayName('557058:x')).resolves.toBeUndefined();
    requestJira.mockResolvedValueOnce(reply(200, { displayName: '  ' }));
    await expect(getJiraDisplayName('557058:x')).resolves.toBeUndefined();
    requestJira.mockResolvedValueOnce(reply(200, null));
    await expect(getJiraDisplayName('557058:x')).resolves.toBeUndefined();
  });
});
