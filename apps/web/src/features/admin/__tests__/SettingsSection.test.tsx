/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import type { TransportRequest } from '../../../app/bridge/transport.js';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  ORG_ADMIN_CAPS,
  PARTICIPANT_CAPS,
  PRESENTATION_SETTINGS,
  TENANT_ID,
  fullSettings,
  main,
  mountShell,
  unmountShell,
} from './fixtures.js';
import type { Routes } from './fixtures.js';

afterEach(unmountShell);

const named = (requests: readonly TransportRequest[], name: string) =>
  requests.filter((request) => request.path.endsWith(`/${name}`));

const bodyOf = (request: TransportRequest | undefined) =>
  request?.body as { idempotencyKey?: string; expected?: unknown; payload?: unknown } | undefined;

async function openSettings(routes: Routes) {
  const mounted = await mountShell('/admin/settings', {
    getMyCapabilities: ORG_ADMIN_CAPS,
    ...routes,
  });
  await waitFor(() => {
    expect(mounted.container.querySelector('form')).not.toBeNull();
  });
  const form = find(mounted.container, 'form');
  return {
    ...mounted,
    form,
    field: (name: string) => findField(form, `[name="${name}"]`),
    save: () => click(buttonNamed(form, 'Save settings')),
  };
}

describe('Settings section (T17-019)', () => {
  it('loads the full settings and saves only the changed fields at the read revision', async () => {
    const { requests, field, save, container } = await openSettings({
      getTenantSettings: okResponse(fullSettings()),
      updateTenantSettings: okResponse({
        settings: fullSettings({ orgName: 'Acme Research', revision: 4 }),
        revision: 4,
      }),
    });
    expect(field('orgName').value).toBe('Acme Labs');
    expect(field('timezone').value).toBe('UTC');
    await setFieldValue(field('orgName'), '  Acme Research ');
    await setFieldValue(field('timezone'), 'Asia/Kolkata');
    await save();
    await waitFor(() => {
      expect(container.querySelector('[role="status"].pos-form__status')?.textContent).toBe(
        'Settings saved.',
      );
    });
    const [sent] = named(requests, 'updateTenantSettings');
    expect(bodyOf(sent)?.payload).toStrictEqual({
      patch: { orgName: 'Acme Research', timezone: 'Asia/Kolkata' },
    });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'tenant_settings', id: TENANT_ID, revision: 3 },
    ]);
    // The data layer refetches the settings after the command (COMMAND_INVALIDATIONS).
    await waitFor(() => {
      expect(named(requests, 'getTenantSettings').length).toBeGreaterThan(1);
    });
  });

  it('previews the current time in the chosen timezone', async () => {
    const { field, container } = await openSettings({
      getTenantSettings: okResponse(fullSettings()),
    });
    await setFieldValue(field('timezone'), 'Asia/Kolkata');
    expect(find(container, '[data-testid="pos-timezone-preview"]').textContent).toContain(
      'GMT+5:30',
    );
  });

  it('shows the server field errors at their fields', async () => {
    const { field, save, form } = await openSettings({
      getTenantSettings: okResponse(fullSettings()),
      updateTenantSettings: errResponse('VALIDATION_FAILED', {
        messageKey: 'pos.error.validationFailed',
        fieldErrors: [{ path: 'payload.patch.orgName', code: 'TOO_BIG', message: 'Too long' }],
      }),
    });
    await setFieldValue(field('orgName'), 'Acme Research');
    await save();
    await waitFor(() => {
      expect(field('orgName').getAttribute('aria-invalid')).toBe('true');
    });
    const describedBy = field('orgName').getAttribute('aria-describedby') ?? '';
    const error = form.querySelector('[data-testid="pos-field-error"]');
    expect(describedBy.split(' ')).toContain(error?.id);
    expect(error?.textContent).toBe('This value is too large or too long.');
    expect(form.querySelector('[role="alert"]')?.textContent).toContain(
      'Check the highlighted fields',
    );
    // The input is kept for correction.
    expect(field('orgName').value).toBe('Acme Research');
  });

  it('keeps the input on a stale revision, refreshes on request and never resubmits', async () => {
    const { requests, field, save, form } = await openSettings({
      // Someone else changed the timezone meanwhile.
      getTenantSettings: (call) =>
        okResponse(
          call === 1 ? fullSettings() : fullSettings({ timezone: 'Europe/Paris', revision: 5 }),
        ),
      updateTenantSettings: (call) =>
        call === 1
          ? errResponse('CONFLICT_STALE_REVISION', {
              messageKey: 'pos.error.conflictStaleRevision',
            })
          : okResponse({ settings: fullSettings({ revision: 6 }), revision: 6 }),
    });
    await setFieldValue(field('orgName'), 'Acme Research');
    await save();
    await waitFor(() => {
      expect(form.querySelector('[data-testid="pos-stale"]')).not.toBeNull();
    });
    expect(form.querySelector('[data-testid="pos-stale"]')?.textContent).toContain(
      'Your input is kept',
    );
    expect(field('orgName').value).toBe('Acme Research');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(named(requests, 'updateTenantSettings')).toHaveLength(1);

    await click(buttonNamed(form, 'Refresh'));
    await waitFor(() => {
      expect(form.querySelector('[data-testid="pos-stale"]')).toBeNull();
    });
    // The edit survives the refresh; the untouched timezone now shows the other change.
    expect(field('orgName').value).toBe('Acme Research');
    expect(field('timezone').value).toBe('Europe/Paris');
    expect(named(requests, 'updateTenantSettings')).toHaveLength(1);

    await save();
    await waitFor(() => {
      expect(named(requests, 'updateTenantSettings')).toHaveLength(2);
    });
    const [first, second] = named(requests, 'updateTenantSettings');
    expect(bodyOf(second)?.payload).toStrictEqual({ patch: { orgName: 'Acme Research' } });
    expect(bodyOf(second)?.expected).toStrictEqual([
      { aggregate: 'tenant_settings', id: TENANT_ID, revision: 5 },
    ]);
    expect(bodyOf(second)?.idempotencyKey).not.toBe(bodyOf(first)?.idempotencyKey);
  });

  it('checks the organization name before sending', async () => {
    const { requests, field, save, form } = await openSettings({
      getTenantSettings: okResponse(fullSettings()),
    });
    await setFieldValue(field('orgName'), '   ');
    await save();
    expect(form.querySelector('[data-testid="pos-field-error"]')?.textContent).toBe(
      'This field is required.',
    );
    expect(named(requests, 'updateTenantSettings')).toHaveLength(0);
  });

  it('says when nothing changed instead of sending an empty patch', async () => {
    const { requests, save, form } = await openSettings({
      getTenantSettings: okResponse(fullSettings()),
    });
    await save();
    expect(form.querySelector('.pos-form__status')?.textContent).toBe(
      'Nothing to save: no setting was changed.',
    );
    expect(named(requests, 'updateTenantSettings')).toHaveLength(0);
  });

  it('shows the denied state when the server returns the presentation view', async () => {
    const { container } = await mountShell('/admin/settings', {
      getMyCapabilities: PARTICIPANT_CAPS,
      getTenantSettings: okResponse(PRESENTATION_SETTINGS),
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    });
    expect(main(container).textContent).toContain('Organization admin');
    expect(container.querySelector('form')).toBeNull();
  });
});
