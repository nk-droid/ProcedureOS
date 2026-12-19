/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import type { TransportRequest } from '../../../app/bridge/transport.js';
import { createSampleStore } from '../../../app/sample/sampleStore.js';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import { IssuePanelApp } from '../IssuePanelApp.js';

const requests: TransportRequest[] = [];
vi.mock('../../../app/bridge/transport.js', () => ({
  forgeRemoteTransport: (request: TransportRequest) => {
    requests.push(request);
    return new Promise(() => undefined);
  },
}));

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
  localStorage.clear();
});

it('reads the live workspace of a real issue while the browser is in the sample workspace', async () => {
  createSampleStore().enter('quality-reviewer');
  const stored = localStorage.getItem('procedureos.sample');
  expect(stored).toContain('"sample"');

  view = await render(
    <IssuePanelApp
      boot={{
        entry: 'issue-panel',
        surface: 'UI_ISSUE_PANEL',
        issue: { id: '10101', key: 'QR-101' },
        harness: false,
      }}
    />,
  );
  await waitFor(() => {
    expect(requests.length).toBeGreaterThan(0);
  });
  for (const request of requests) {
    expect(request.headers).not.toHaveProperty('x-pos-workspace');
    expect(request.headers).not.toHaveProperty('x-pos-persona');
  }
  // The workspace app keeps its own choice.
  expect(localStorage.getItem('procedureos.sample')).toBe(stored);
});
