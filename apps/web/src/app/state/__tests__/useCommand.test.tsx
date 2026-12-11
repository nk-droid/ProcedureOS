/** @vitest-environment jsdom */
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppDataProvider } from '../../AppDataProvider.js';
import type { TransportRequest } from '../../bridge/transport.js';
import { findField, setFieldValue } from '../../../test/input.js';
import { render, waitFor } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import {
  SERVER_CORRELATION_ID,
  errResponse,
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../../test/transport.js';
import type { Answer } from '../../../test/transport.js';
import { CommandFeedback } from '../OutcomeUnknown.js';
import { useCommand } from '../useCommand.js';
import type { CommandController, UseCommandOptions } from '../useCommand.js';

type Controller = CommandController<'updateTenantSettings'>;

const TENANT_ID: `tnt_${string}` = `tnt_${'01J'.padEnd(26, '0')}`;
const EXPECTED = [{ aggregate: 'tenant_settings', id: TENANT_ID, revision: 3 }] as const;

const UPDATED = okResponse({ settings: {}, revision: 4 });

let view: Rendered | undefined;
afterEach(() => {
  view?.unmount();
  view = undefined;
});

/** A settings form: the input is the caller's state, the command only sends it. */
function SettingsForm({
  options,
  expose,
  onRefresh,
}: {
  options?: UseCommandOptions<'updateTenantSettings'>;
  expose: (command: Controller) => void;
  onRefresh?: () => void;
}): React.JSX.Element {
  const [orgName, setOrgName] = useState('Acme');
  const command = useCommand('updateTenantSettings', options);
  expose(command);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        command.submit({ payload: { patch: { orgName } }, expected: EXPECTED });
      }}
    >
      <input
        aria-label="org"
        value={orgName}
        onChange={(event) => {
          setOrgName(event.target.value);
        }}
      />
      <button type="submit" data-testid="save" />
      <CommandFeedback command={command} {...(onRefresh === undefined ? {} : { onRefresh })} />
    </form>
  );
}

async function mount(
  routes: Readonly<Record<string, Answer | ((call: number) => Answer)>>,
  props: { options?: UseCommandOptions<'updateTenantSettings'>; onRefresh?: () => void } = {},
) {
  const fake = fakeTransport(routes);
  let latest: Controller | undefined;
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <SettingsForm
        {...props}
        expose={(command) => {
          latest = command;
        }}
      />
    </AppDataProvider>,
  );
  const container = view.container;
  return {
    container,
    requests: fake.requests,
    command: (): Controller => {
      if (latest === undefined) throw new Error('not rendered');
      return latest;
    },
    input: () => findField(container, 'input'),
  };
}

const commands = (requests: readonly TransportRequest[]) =>
  requests.filter((request) => request.path.startsWith('/v1/cmd/'));

const keyOf = (request: TransportRequest | undefined): unknown =>
  (request?.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;

async function submit(container: HTMLElement): Promise<void> {
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="save"]')?.click();
    await Promise.resolve();
  });
}

describe('useCommand', () => {
  it('sends the intent with its expected revisions and succeeds', async () => {
    const onSuccess = vi.fn();
    const { container, requests, command } = await mount(
      { updateTenantSettings: UPDATED },
      { options: { onSuccess } },
    );
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('SUCCEEDED');
    });
    const [sent] = commands(requests);
    expect(sent?.body).toMatchObject({
      command: 'updateTenantSettings',
      expected: EXPECTED,
      payload: { patch: { orgName: 'Acme' } },
    });
    expect(command().reconciled).toBe(false);
    expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  it('ignores a second click while SUBMITTING', async () => {
    const { container, requests, command } = await mount({ updateTenantSettings: 'hang' });
    await act(async () => {
      const button = container.querySelector<HTMLButtonElement>('[data-testid="save"]');
      button?.click();
      button?.click();
      await Promise.resolve();
    });
    await submit(container);
    expect(command().phase).toBe('SUBMITTING');
    expect(command().submitting).toBe(true);
    expect(commands(requests)).toHaveLength(1);
  });

  it('holds a controlled command in CONFIRMING until the user confirms', async () => {
    const { container, requests, command } = await mount(
      { updateTenantSettings: 'hang' },
      { options: { confirm: true } },
    );
    await submit(container);
    expect(command().phase).toBe('CONFIRMING');
    expect(commands(requests)).toHaveLength(0);

    await act(async () => {
      command().cancel();
      await Promise.resolve();
    });
    expect(command().phase).toBe('IDLE');
    expect(commands(requests)).toHaveLength(0);

    await submit(container);
    await act(async () => {
      const pending = command();
      pending.confirm();
      pending.confirm();
      await Promise.resolve();
    });
    expect(command().phase).toBe('SUBMITTING');
    expect(commands(requests)).toHaveLength(1);
  });

  it('maps a 202 EXTERNAL_RESULT_UNKNOWN to ACCEPTED_PENDING, not success', async () => {
    const accepted = errResponse('EXTERNAL_RESULT_UNKNOWN', { messageKey: 'pos.error.x' });
    const { container, command } = await mount({
      updateTenantSettings: { ...accepted, status: 202 },
    });
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('ACCEPTED_PENDING');
    });
    expect(command().ok).toBeUndefined();
    const panel = container.querySelector('[data-testid="pos-error-state"]');
    expect(panel?.getAttribute('role')).toBe('alert');
    expect(panel?.textContent).toContain('Waiting for confirmation');
    expect(container.querySelector('[data-pos-tone="success"]')).toBeNull();
  });

  it('keeps the intent key while the outcome is unknown and resends only on request', async () => {
    const { container, requests, command } = await mount({
      // Both the first attempt and the client's single same-key retry get no response.
      updateTenantSettings: (call) => (call <= 2 ? new Error('offline') : UPDATED),
    });
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('OUTCOME_UNKNOWN');
    });
    const [first, second] = commands(requests);
    expect(keyOf(second)).toBe(keyOf(first));
    expect(container.textContent).toContain('We could not confirm the result');

    // No automatic resend.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(commands(requests)).toHaveLength(2);

    // Submitting the kept form again reuses the key too.
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('SUCCEEDED');
    });
    const sent = commands(requests);
    expect(sent).toHaveLength(3);
    expect(keyOf(sent[2])).toBe(keyOf(first));
  });

  it('retries an unknown outcome with the same key from the outcome panel', async () => {
    const { container, requests, command } = await mount({
      updateTenantSettings: (call) => (call <= 2 ? new Error('offline') : UPDATED),
    });
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('OUTCOME_UNKNOWN');
    });
    const sendAgain = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Send again',
    );
    await act(async () => {
      sendAgain?.click();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(command().phase).toBe('SUCCEEDED');
    });
    const sent = commands(requests);
    expect(new Set(sent.map(keyOf)).size).toBe(1);
  });

  it('reconciles an unknown outcome by re-reading the aggregate', async () => {
    const reconcile = vi.fn(() => Promise.resolve(true));
    const onSuccess = vi.fn();
    const { container, requests, command } = await mount(
      { updateTenantSettings: new Error('offline') },
      { options: { reconcile, reconcileDelayMs: 10, onSuccess } },
    );
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('SUCCEEDED');
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(command().reconciled).toBe(true);
    expect(onSuccess).toHaveBeenCalledWith(undefined);
    expect(commands(requests)).toHaveLength(2);
  });

  it('stays unknown when the aggregate did not change, and never resends', async () => {
    const reconcile = vi.fn(() => Promise.resolve(false));
    const { container, requests, command } = await mount(
      { updateTenantSettings: new Error('offline') },
      { options: { reconcile, reconcileDelayMs: 10 } },
    );
    await submit(container);
    await waitFor(() => {
      expect(reconcile).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(command().phase).toBe('OUTCOME_UNKNOWN');
    expect(command().checking).toBe(false);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(commands(requests)).toHaveLength(2);
  });

  it('keeps the form input on a stale revision and never auto-resubmits', async () => {
    const onRefresh = vi.fn();
    const { container, requests, command, input } = await mount(
      {
        updateTenantSettings: errResponse('CONFLICT_STALE_REVISION', {
          messageKey: 'pos.error.conflictStaleRevision',
        }),
      },
      { onRefresh },
    );
    await setFieldValue(input(), 'Acme Labs');
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('REJECTED');
    });
    expect(command().view?.state).toBe('STALE');
    expect(input().value).toBe('Acme Labs');

    const stale = container.querySelector('[data-testid="pos-stale"]');
    expect(stale?.getAttribute('role')).toBe('alert');
    expect(stale?.textContent).toContain('Your input is kept and was not submitted again');
    const refresh = [...(stale?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Refresh',
    );
    await act(async () => {
      refresh?.click();
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(commands(requests)).toHaveLength(1);
    expect(input().value).toBe('Acme Labs');
  });

  it('starts a new intent with a new key after a definite rejection', async () => {
    const { container, requests, command } = await mount({
      updateTenantSettings: (call) =>
        call === 1 ? errResponse('VALIDATION_FAILED', { messageKey: 'pos.error.x' }) : UPDATED,
    });
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('REJECTED');
    });
    const rejected = container.querySelector('[data-testid="pos-error-state"]');
    expect(rejected?.textContent).toContain(SERVER_CORRELATION_ID);
    await submit(container);
    await waitFor(() => {
      expect(command().phase).toBe('SUCCEEDED');
    });
    const [first, second] = commands(requests);
    expect(keyOf(second)).not.toBe(keyOf(first));
  });
});
