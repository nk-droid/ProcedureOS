import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ForgeHistory } from '../../bridge/forge.js';
import { createAppHistory, createMemoryHistory, routeFromSearch } from '../history.js';

const forge = vi.hoisted(() => ({
  createForgeHistory: vi.fn<() => Promise<ForgeHistory>>(),
  openWorkspaceRoute: vi.fn<(route: string, newTab: boolean) => Promise<void>>(),
}));
vi.mock('../../bridge/forge.js', () => forge);

const { openInWorkspace } = await import('../crossSurface.js');

function fakeForgeHistory(pathname: string, search = ''): ForgeHistory & { pushed: string[] } {
  const pushed: string[] = [];
  const history = {
    location: { pathname, search },
    pushed,
    push: (path: string) => {
      pushed.push(path);
    },
    replace: (path: string) => {
      const [p = '', s = ''] = path.split('?');
      history.location = { pathname: p, search: s === '' ? '' : `?${s}` };
    },
    goBack: () => undefined,
    listen: () => () => undefined,
  };
  return history;
}

afterEach(() => {
  vi.resetAllMocks();
});

describe('memory history', () => {
  it('pushes, replaces and goes back, notifying listeners', () => {
    const history = createMemoryHistory('/overview');
    const listener = vi.fn();
    const unlisten = history.listen(listener);
    history.push('/executions');
    history.push('/tasks?queue=team');
    history.replace('/tasks?queue=overdue');
    expect(history.current()).toBe('/tasks?queue=overdue');
    history.back();
    expect(history.current()).toBe('/executions');
    history.push('/approvals');
    history.back();
    history.back();
    history.back();
    expect(history.current()).toBe('/overview');
    expect(listener).toHaveBeenCalledTimes(7);
    unlisten();
    history.push('/sources');
    expect(listener).toHaveBeenCalledTimes(7);
  });
});

describe('Forge history with memory fallback (S17-DR-016)', () => {
  it('reads a deep link from the route query parameter', () => {
    expect(routeFromSearch('?route=%2Fexecutions%3Ftab%3Dsteps')).toBe('/executions?tab=steps');
    expect(routeFromSearch('?route=https://example.com')).toBeUndefined();
    expect(routeFromSearch('')).toBeUndefined();
  });

  it('uses Forge page history and points an empty one at the start route', async () => {
    const host = fakeForgeHistory('/');
    forge.createForgeHistory.mockResolvedValue(host);
    const history = await createAppHistory({ initial: '/overview', useForge: true });
    expect(history.kind).toBe('forge');
    expect(history.current()).toBe('/overview');
    expect(host.pushed).toEqual([]);
  });

  it('keeps the route Forge restored on reload', async () => {
    forge.createForgeHistory.mockResolvedValue(fakeForgeHistory('/executions', '?x=1'));
    const history = await createAppHistory({ initial: '/overview', useForge: true });
    expect(history.current()).toBe('/executions?x=1');
  });

  it('falls back to a memory router seeded from ?route= when Forge history fails', async () => {
    forge.createForgeHistory.mockRejectedValue(new Error('not supported'));
    const history = await createAppHistory({
      initial: '/overview',
      useForge: true,
      search: '?route=/tasks?queue=team',
    });
    expect(history.kind).toBe('memory');
    expect(history.current()).toBe('/tasks?queue=team');
  });

  it('uses the memory router in the local harness', async () => {
    const history = await createAppHistory({ initial: '/project/OPS', useForge: false });
    expect(history.kind).toBe('memory');
    expect(history.current()).toBe('/project/OPS');
    expect(forge.createForgeHistory).not.toHaveBeenCalled();
  });
});

describe('cross-surface open', () => {
  it('opens valid deep links on the global page', async () => {
    forge.openWorkspaceRoute.mockResolvedValue(undefined);
    await openInWorkspace('/executions', { newTab: true });
    expect(forge.openWorkspaceRoute).toHaveBeenCalledWith('/executions', true);
  });

  it('refuses links outside the grammar without calling Forge', async () => {
    await expect(openInWorkspace('/executions/run_X')).rejects.toThrow(RangeError);
    expect(forge.openWorkspaceRoute).not.toHaveBeenCalled();
  });
});
