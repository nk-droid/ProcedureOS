/** @vitest-environment jsdom */
import { BackgroundJobHealth, DeadLetterItemView } from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, capabilities, mountShell, unmountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';
import { DISCARDED, DISPATCH, HEALTH, INBOUND } from './jobsData.js';
import { FORBIDDEN, bodyOf, named } from './mappingHarness.js';

afterEach(unmountShell);

function region(container: HTMLElement, title: string): HTMLElement {
  const heading = [...container.querySelectorAll('h2')].find(
    (element) => element.textContent === title,
  );
  const section = heading?.closest('section');
  if (section === null || section === undefined) throw new Error(`No ${title} section`);
  return section;
}

async function openJobs(routes: Routes = {}) {
  const mounted = await mountShell('/admin/jobs', {
    getMyCapabilities: ORG_ADMIN_CAPS,
    getBackgroundJobHealth: okResponse(HEALTH),
    ...routes,
  });
  const health = () => region(mounted.container, 'Background work now');
  await waitFor(() => {
    expect(health().querySelector('[data-pos-region="LOADING"]')).toBeNull();
  });
  return { ...mounted, health };
}

const figure = (root: HTMLElement, testId: string) =>
  find(root, `[data-testid="${testId}"]`).textContent;

describe('jobs section (T17-032)', () => {
  it('fixtures match the S02 contracts', () => {
    expect(BackgroundJobHealth.parse(HEALTH)).toStrictEqual(HEALTH);
    for (const item of [DISPATCH, INBOUND, DISCARDED]) {
      expect(DeadLetterItemView.parse(item)).toStrictEqual(item);
    }
  });

  it('summarizes the health of background work, with waits in words, and refreshes it', async () => {
    const { health, requests } = await openJobs();
    const root = health();
    expect(figure(root, 'pos-health-pending')).toBe('4');
    expect(figure(root, 'pos-health-running')).toBe('1');
    expect(figure(root, 'pos-health-failed')).toBe('2');
    expect(figure(root, 'pos-health-oldest-job')).toBe('2 hours');
    expect(figure(root, 'pos-health-outbox')).toBe('0');
    expect(figure(root, 'pos-health-oldest-event')).toBe('Nothing is waiting');
    expect(figure(root, 'pos-health-open')).toBe('2');
    expect(figure(root, 'pos-health-replaying')).toBe('1');
    expect(root.querySelector('time')?.getAttribute('dateTime')).toBe(HEALTH.measuredAt);
    expect(bodyOf(named(requests, 'getBackgroundJobHealth')[0])?.params).toStrictEqual({});
    await click(buttonNamed(root, 'Refresh'));
    await waitFor(() => {
      expect(named(requests, 'getBackgroundJobHealth')).toHaveLength(2);
    });
  });

  it('renders the server refusal of a caller without tenant.admin as the denied state', async () => {
    const { health } = await openJobs({
      getMyCapabilities: capabilities({ 'integrations.manage': 'ALLOWED' }),
      getBackgroundJobHealth: FORBIDDEN,
    });
    expect(health().querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    expect(health().textContent).toContain('Organization admin');
    expect(health().querySelector('[data-testid="pos-job-health"]')).toBeNull();
  });
});
