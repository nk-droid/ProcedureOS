/** @vitest-environment jsdom */
import { BackgroundJobHealth, DeadLetterItemView } from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, capabilities, mountShell, unmountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';
import { DISCARDED, DISPATCH, HEALTH, INBOUND } from './jobsData.js';
import { FORBIDDEN, bodyOf, named, page } from './mappingHarness.js';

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
    listDeadLetterItems: page([DISPATCH, INBOUND]),
    ...routes,
  });
  const health = () => region(mounted.container, 'Background work now');
  const items = () => region(mounted.container, 'Dead-letter items');
  await waitFor(() => {
    expect(health().querySelector('[data-pos-region="LOADING"]')).toBeNull();
    expect(items().querySelector('[data-pos-region="LOADING"]')).toBeNull();
  });
  const card = (task: string): HTMLElement => {
    const found = [
      ...items().querySelectorAll<HTMLElement>('[data-testid="pos-dead-letter"]'),
    ].find((element) => element.querySelector('h3')?.textContent === task);
    if (found === undefined) throw new Error(`No dead-letter item ${task}`);
    return found;
  };
  return { ...mounted, health, items, card };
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

  it('lists the open dead-letter items first, as the server orders them', async () => {
    const { items, requests, card } = await openJobs();
    const [listed] = named(requests, 'listDeadLetterItems');
    expect(bodyOf(listed)?.params).toStrictEqual({ status: 'OPEN' });
    expect(bodyOf(listed)?.page).toMatchObject({ limit: 50 });
    const tasks = [...items().querySelectorAll('[data-testid="pos-dead-letter"] h3')].map(
      (heading) => heading.textContent,
    );
    expect(tasks).toEqual(['integration.dispatch', 'events.inbound']);
    const dispatch = card('integration.dispatch');
    expect(find(dispatch, '[data-testid="pos-dead-letter-status"]').textContent).toBe('Open');
    expect(dispatch.textContent).toContain('Job');
    expect(dispatch.textContent).toContain('UPSTREAM_UNAVAILABLE');
    expect(dispatch.textContent).toContain('Temporary failure');
    expect(dispatch.querySelector('[data-testid="pos-data-origin"]')).toBeNull();
    const technical = find(dispatch, '[data-testid="pos-dead-letter-technical"]').textContent;
    expect(technical).toContain(DISPATCH.id);
    expect(technical).toContain('integration.dispatch:run-42');
    expect(technical).toContain(DISPATCH.correlationId);
    const inbound = card('events.inbound');
    expect(inbound.textContent).toContain('Incoming event');
    expect(inbound.textContent).toContain('Permanent failure');
    expect(inbound.querySelector('[data-testid="pos-data-origin"]')).not.toBeNull();
    expect(find(inbound, '[data-testid="pos-dead-letter-technical"]').textContent).toContain(
      'jira.issue-updated',
    );
  });

  it('never shows a payload, even one the server sent by mistake', async () => {
    const leaked = { ...DISPATCH, payload: { token: 'secret-token-value' } };
    const { container, card } = await openJobs({ listDeadLetterItems: page([leaked]) });
    const dispatch = card('integration.dispatch');
    await click(find(dispatch, 'summary'));
    expect(container.textContent).not.toContain('secret-token-value');
    expect(container.innerHTML).not.toContain('secret-token-value');
  });

  it('filters by status, kind of work and task', async () => {
    const { items, requests } = await openJobs();
    const filters = find(items(), 'form[aria-label="Filter dead-letter items"]');
    const lastParams = () => bodyOf(named(requests, 'listDeadLetterItems').at(-1))?.params;
    await setFieldValue(findField(filters, 'select[name="status"]'), '');
    await waitFor(() => {
      expect(lastParams()).toStrictEqual({});
    });
    await setFieldValue(findField(filters, 'select[name="sourceKind"]'), 'INBOUND_EVENT');
    await waitFor(() => {
      expect(lastParams()).toStrictEqual({ sourceKind: 'INBOUND_EVENT' });
    });
    const sent = named(requests, 'listDeadLetterItems').length;
    await setFieldValue(findField(filters, 'input[name="task"]'), 'Dispatch');
    await click(buttonNamed(filters, 'Apply'));
    expect(find(filters, '[data-testid="pos-field-error"]').textContent).toBe(
      'Enter a task key such as integration.dispatch.',
    );
    expect(named(requests, 'listDeadLetterItems')).toHaveLength(sent);
    await setFieldValue(findField(filters, 'input[name="task"]'), ' integration.dispatch ');
    await click(buttonNamed(filters, 'Apply'));
    await waitFor(() => {
      expect(lastParams()).toStrictEqual({
        sourceKind: 'INBOUND_EVENT',
        task: 'integration.dispatch',
      });
    });
  });

  it('says when no item matches, and pages through more', async () => {
    const empty = await openJobs({ listDeadLetterItems: page([]) });
    expect(empty.items().textContent).toContain('No dead-letter items match these filters.');
    unmountShell();
    const { items, requests } = await openJobs({
      listDeadLetterItems: page([DISPATCH], 'cursor-2'),
    });
    await click(buttonNamed(items(), 'Show more items'));
    await waitFor(() => {
      expect(bodyOf(named(requests, 'listDeadLetterItems').at(-1))?.page).toMatchObject({
        limit: 100,
      });
    });
  });

  it('shows closed items as they are, without replay or discard', async () => {
    const { card } = await openJobs({ listDeadLetterItems: page([DISCARDED]) });
    const closed = card('integration.dispatch');
    expect(find(closed, '[data-testid="pos-dead-letter-status"]').textContent).toBe('Discarded');
    expect(find(closed, '[data-testid="pos-dead-letter-reason"]').textContent).toBe(
      'The Jira project was deleted on purpose.',
    );
    expect(closed.textContent).toContain('user:557058:grace');
    expect(buttonNamed(closed, 'Replay')).toBeUndefined();
    expect(buttonNamed(closed, 'Discard')).toBeUndefined();
  });

  it('replays an item only after a confirm step, naming its revision', async () => {
    const { container, items, card, requests } = await openJobs({
      listDeadLetterItems: (call) => page(call === 1 ? [DISPATCH, INBOUND] : [INBOUND]),
      replayDeadLetterItem: okResponse({ dlqId: DISPATCH.id, status: 'REPLAYING', revision: 4 }),
    });
    const dispatch = card('integration.dispatch');
    await click(buttonNamed(dispatch, 'Replay'));
    const confirm = find(dispatch, '[role="group"][aria-label="Replay integration.dispatch"]');
    expect(confirm.textContent).toContain('Its work runs again with the input it had');
    await click(buttonNamed(confirm, 'Cancel'));
    expect(named(requests, 'replayDeadLetterItem')).toHaveLength(0);

    await click(buttonNamed(dispatch, 'Replay'));
    await click(buttonNamed(dispatch, 'Replay now'));
    await waitFor(() => {
      expect(items().textContent).toContain('Replay of the integration.dispatch item started.');
    });
    const [sent] = named(requests, 'replayDeadLetterItem');
    expect(bodyOf(sent)?.payload).toStrictEqual({ dlqId: DISPATCH.id });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'dead_letter_item', id: DISPATCH.id, revision: 3 },
    ]);
    // The open list and the counts are read again.
    await waitFor(() => {
      expect(items().querySelectorAll('[data-testid="pos-dead-letter"]')).toHaveLength(1);
    });
    expect(named(requests, 'getBackgroundJobHealth').length).toBeGreaterThan(1);
    expect(container.querySelector('[data-pos-tone="success"]')).toBeNull();
  });

  it('shows a replay another admin got to first as stale, and does not send it again', async () => {
    const { items, card, requests } = await openJobs({
      listDeadLetterItems: (call) => page(call === 1 ? [DISPATCH] : []),
      replayDeadLetterItem: errResponse('CONFLICT_STALE_REVISION', {
        messageKey: 'pos.error.conflictStale',
      }),
    });
    const dispatch = card('integration.dispatch');
    await click(buttonNamed(dispatch, 'Replay'));
    await click(buttonNamed(dispatch, 'Replay now'));
    await waitFor(() => {
      expect(dispatch.querySelector('[data-testid="pos-stale"]')).not.toBeNull();
    });
    await click(buttonNamed(dispatch, 'Refresh'));
    await waitFor(() => {
      expect(items().textContent).toContain('No dead-letter items match these filters.');
    });
    expect(named(requests, 'replayDeadLetterItem')).toHaveLength(1);
  });

  it('explains a refused replay and offers a refresh', async () => {
    const { card, requests } = await openJobs({
      replayDeadLetterItem: errResponse('PRECONDITION_FAILED', {
        messageKey: 'pos.error.preconditionFailed',
      }),
    });
    const dispatch = card('integration.dispatch');
    await click(buttonNamed(dispatch, 'Replay'));
    await click(buttonNamed(dispatch, 'Replay now'));
    await waitFor(() => {
      expect(dispatch.querySelector('[role="alert"]')?.textContent).toContain(
        'This action is not possible right now.',
      );
    });
    const refused = find(dispatch, '[data-testid="pos-dead-letter-refused"]');
    expect(refused.textContent).toContain('It may no longer be open');
    const listed = named(requests, 'listDeadLetterItems').length;
    await click(buttonNamed(refused, 'Refresh'));
    await waitFor(() => {
      expect(named(requests, 'listDeadLetterItems')).toHaveLength(listed + 1);
    });
    expect(named(requests, 'replayDeadLetterItem')).toHaveLength(1);
  });

  it('discards an item with a reason of at least 10 characters', async () => {
    const { items, card, requests } = await openJobs({
      listDeadLetterItems: (call) => page(call === 1 ? [DISPATCH] : []),
      discardDeadLetterItem: okResponse({ dlqId: DISPATCH.id, status: 'DISCARDED', revision: 4 }),
    });
    const dispatch = card('integration.dispatch');
    await click(buttonNamed(dispatch, 'Discard'));
    const confirm = find(dispatch, '[role="group"][aria-label="Discard integration.dispatch"]');
    await setFieldValue(findField(confirm, 'textarea[name="reason"]'), ' too short ');
    await click(buttonNamed(confirm, 'Discard item'));
    expect(find(confirm, '[data-testid="pos-field-error"]').textContent).toBe(
      'Enter at least 10 characters.',
    );
    expect(named(requests, 'discardDeadLetterItem')).toHaveLength(0);

    await setFieldValue(
      findField(confirm, 'textarea[name="reason"]'),
      '  The Jira project was deleted on purpose.  ',
    );
    await click(buttonNamed(confirm, 'Discard item'));
    await waitFor(() => {
      expect(items().textContent).toContain('The integration.dispatch item was discarded.');
    });
    const [sent] = named(requests, 'discardDeadLetterItem');
    expect(bodyOf(sent)?.payload).toStrictEqual({
      dlqId: DISPATCH.id,
      reason: 'The Jira project was deleted on purpose.',
    });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'dead_letter_item', id: DISPATCH.id, revision: 3 },
    ]);
  });

  it('shows the server refusing a discard reason on the reason field', async () => {
    const { card } = await openJobs({
      discardDeadLetterItem: errResponse('VALIDATION_FAILED', {
        messageKey: 'pos.error.validationFailed',
        fieldErrors: [{ path: 'payload.reason', code: 'TOO_SMALL', message: 'x' }],
      }),
    });
    const dispatch = card('integration.dispatch');
    await click(buttonNamed(dispatch, 'Discard'));
    const confirm = find(dispatch, '[role="group"][aria-label="Discard integration.dispatch"]');
    await setFieldValue(findField(confirm, 'textarea[name="reason"]'), 'Duplicate of another run');
    await click(buttonNamed(confirm, 'Discard item'));
    await waitFor(() => {
      expect(confirm.querySelector('[data-testid="pos-field-error"]')).not.toBeNull();
    });
    expect(findField(confirm, 'textarea[name="reason"]').getAttribute('aria-invalid')).toBe('true');
    expect(findField(confirm, 'textarea[name="reason"]').value).toBe('Duplicate of another run');
  });

  it('renders the server refusal of a caller without tenant.admin as the denied state', async () => {
    const { health, items } = await openJobs({
      getMyCapabilities: capabilities({ 'integrations.manage': 'ALLOWED' }),
      getBackgroundJobHealth: FORBIDDEN,
      listDeadLetterItems: FORBIDDEN,
    });
    for (const panel of [health(), items()]) {
      expect(panel.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
      expect(panel.textContent).toContain('Organization admin');
    }
    expect(items().querySelector('[data-testid="pos-dead-letter"]')).toBeNull();
    expect(items().querySelector('form')).toBeNull();
  });
});
