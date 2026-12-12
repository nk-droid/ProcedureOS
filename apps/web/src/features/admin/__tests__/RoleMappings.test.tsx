/** @vitest-environment jsdom */
import {
  GetRoleMappingResult,
  PreviewRoleMappingResult,
  RoleMappingView,
} from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { TransportRequest } from '../../../app/bridge/transport.js';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, PARTICIPANT_CAPS, main, mountShell, unmountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';
import {
  CHANGE_RESULT,
  FINANCE,
  LINE_LEADS,
  OLD_AUDITORS,
  detailOf,
  previewOf,
} from './mappingData.js';

afterEach(unmountShell);

const page = (items: readonly unknown[], nextCursor?: string) =>
  okResponse({ items, ...(nextCursor === undefined ? {} : { nextCursor }) });

const FORBIDDEN = errResponse('FORBIDDEN', {
  messageKey: 'pos.authz.noGrant',
  remediation: {
    kind: 'CONTACT_ROLE',
    messageKey: 'pos.authz.noGrantRemediation',
    roleKey: 'ORG_ADMIN',
  },
});

const BASE_ROUTES: Routes = {
  getMyCapabilities: ORG_ADMIN_CAPS,
  listRoles: page([]),
  listRoleMappings: page([FINANCE, LINE_LEADS]),
};

const named = (requests: readonly TransportRequest[], name: string) =>
  requests.filter((request) => request.path.endsWith(`/${name}`));

const bodyOf = (request: TransportRequest | undefined) =>
  request?.body as
    { params?: unknown; page?: unknown; payload?: unknown; expected?: unknown } | undefined;

function mappingsRegion(container: HTMLElement): HTMLElement {
  const heading = [...container.querySelectorAll('h2')].find(
    (element) => element.textContent === 'Role mappings',
  );
  const section = heading?.closest('section');
  if (section === null || section === undefined) throw new Error('No role mappings section');
  return section;
}

async function openMappings(routes: Routes = {}) {
  const mounted = await mountShell('/admin/roles', { ...BASE_ROUTES, ...routes });
  await waitFor(() => {
    expect(
      mappingsRegion(mounted.container).querySelector('[data-pos-region="READY"]'),
    ).not.toBeNull();
  });
  const region = () => mappingsRegion(mounted.container);
  const card = (name: string): HTMLElement => {
    const found = [
      ...region().querySelectorAll<HTMLElement>('[data-testid="pos-role-mapping"]'),
    ].find((element) => element.querySelector('h3')?.textContent === name);
    if (found === undefined) throw new Error(`No mapping card ${name}`);
    return found;
  };
  return { ...mounted, region, card };
}

describe('role mapping fixtures', () => {
  it('match the S03 contracts', () => {
    for (const mapping of [FINANCE, LINE_LEADS, OLD_AUDITORS]) {
      expect(RoleMappingView.parse(mapping)).toStrictEqual(mapping);
    }
    expect(GetRoleMappingResult.parse(detailOf(FINANCE))).toStrictEqual(detailOf(FINANCE));
    expect(PreviewRoleMappingResult.parse(previewOf({}))).toStrictEqual(previewOf({}));
  });
});

describe('role mappings (T17-019)', () => {
  it('lists mappings with their reference, purpose, controlled mark and members in effect', async () => {
    const { requests, card } = await openMappings();
    const finance = card('Finance approvers');
    expect(finance.textContent).toContain('role-mapping:finance-approvers');
    expect(finance.textContent).toContain('Approvals');
    expect(finance.textContent).toContain('Can qualify for controlled decisions');
    expect(finance.textContent).toContain('2 members in effect');
    expect(finance.textContent).toContain('Approve supplier changes');
    const leads = card('Line leads');
    expect(leads.textContent).toContain('Tasks');
    expect(leads.textContent).toContain('No members in effect');
    expect(leads.textContent).not.toContain('controlled');
    const [listed] = named(requests, 'listRoleMappings');
    expect(bodyOf(listed)?.params).toStrictEqual({});
    expect(bodyOf(listed)?.page).toStrictEqual({ limit: 50 });
  });

  it('shows archived mappings on request, marked as archived', async () => {
    const { requests, region, card } = await openMappings({
      listRoleMappings: (call) => page(call === 1 ? [FINANCE] : [FINANCE, OLD_AUDITORS]),
    });
    expect(region().textContent).not.toContain('Old auditors');
    await click(findField(region(), 'input[name="includeArchived"]'));
    await waitFor(() => {
      expect(card('Old auditors').textContent).toContain('Archived');
    });
    expect(bodyOf(named(requests, 'listRoleMappings')[1])?.params).toStrictEqual({
      includeArchived: true,
    });
    expect(card('Finance approvers').querySelector('[data-testid="pos-mapping-archived"]')).toBe(
      null,
    );
  });

  it('pages through more mappings', async () => {
    const { requests, region } = await openMappings({
      listRoleMappings: (call) => page(call === 1 ? [FINANCE] : [FINANCE, LINE_LEADS], 'c1'),
    });
    await click(buttonNamed(region(), 'Show more mappings'));
    await waitFor(() => {
      expect(region().querySelectorAll('[data-testid="pos-role-mapping"]')).toHaveLength(2);
    });
    expect(bodyOf(named(requests, 'listRoleMappings')[1])?.page).toStrictEqual({ limit: 100 });
  });

  it('says when there are no mappings yet', async () => {
    const { region } = await openMappings({ listRoleMappings: page([]) });
    expect(region().textContent).toContain('No role mappings yet');
    expect(buttonNamed(region(), 'New role mapping')).toBeDefined();
  });

  it('creates a mapping, leaving the purpose defaults to the server', async () => {
    const { requests, region } = await openMappings({
      createRoleMapping: okResponse(CHANGE_RESULT),
    });
    await click(buttonNamed(region(), 'New role mapping'));
    const form = find(region(), 'form[aria-label="New role mapping"]');
    // Approval mappings require approval.decide unless the user chooses otherwise.
    expect(find(form, '[data-testid="pos-mapping-permissions"]').textContent).toBe(
      'approval.decide',
    );
    await setFieldValue(findField(form, 'select[name="purpose"]'), 'TASK');
    expect(find(form, '[data-testid="pos-mapping-permissions"]').textContent).toBe('None');
    await setFieldValue(findField(form, 'input[name="key"]'), 'line-leads');
    await setFieldValue(findField(form, 'input[name="name"]'), 'Line leads');
    const listsBefore = named(requests, 'listRoleMappings').length;
    await click(buttonNamed(form, 'Create mapping'));
    await waitFor(() => {
      expect(region().textContent).toContain('Role mapping Line leads created.');
    });
    expect(bodyOf(named(requests, 'createRoleMapping')[0])?.payload).toStrictEqual({
      key: 'line-leads',
      name: 'Line leads',
      purpose: 'TASK',
    });
    expect(region().querySelector('form[aria-label="New role mapping"]')).toBeNull();
    await waitFor(() => {
      expect(named(requests, 'listRoleMappings').length).toBeGreaterThan(listsBefore);
    });
  });

  it('sends the permissions the user chose', async () => {
    const { requests, region } = await openMappings({
      createRoleMapping: okResponse(CHANGE_RESULT),
    });
    await click(buttonNamed(region(), 'New role mapping'));
    const form = find(region(), 'form[aria-label="New role mapping"]');
    await setFieldValue(findField(form, 'input[name="key"]'), 'qa-approvers');
    await setFieldValue(findField(form, 'input[name="name"]'), 'QA approvers');
    const assess = [
      ...form.querySelectorAll<HTMLInputElement>('input[name="requiredPermissions"]'),
    ].find((input) => input.value === 'evidence.assess');
    await click(assess);
    expect(find(form, '[data-testid="pos-mapping-permissions"]').textContent).toBe(
      'approval.decideevidence.assess',
    );
    await click(buttonNamed(form, 'Create mapping'));
    await waitFor(() => {
      expect(named(requests, 'createRoleMapping')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'createRoleMapping')[0])?.payload).toStrictEqual({
      key: 'qa-approvers',
      name: 'QA approvers',
      purpose: 'APPROVAL',
      requiredPermissions: ['approval.decide', 'evidence.assess'],
    });
  });

  it('checks the key form before sending and shows the server key refusal at the field', async () => {
    const { requests, region } = await openMappings({
      createRoleMapping: errResponse('VALIDATION_FAILED', {
        messageKey: 'pos.error.validationFailed',
        fieldErrors: [{ path: 'payload.key', code: 'CUSTOM:KEY_ARCHIVED', message: 'Archived' }],
      }),
    });
    await click(buttonNamed(region(), 'New role mapping'));
    const form = find(region(), 'form[aria-label="New role mapping"]');
    await setFieldValue(findField(form, 'input[name="key"]'), 'Old-Auditors');
    await setFieldValue(findField(form, 'input[name="name"]'), 'Auditors');
    await click(buttonNamed(form, 'Create mapping'));
    expect(find(form, '[data-testid="pos-field-error"]').textContent).toBe(
      'Use 2 to 64 characters: lowercase letters, digits and hyphens, starting with a letter.',
    );
    expect(named(requests, 'createRoleMapping')).toHaveLength(0);

    await setFieldValue(findField(form, 'input[name="key"]'), 'old-auditors');
    await click(buttonNamed(form, 'Create mapping'));
    await waitFor(() => {
      expect(find(form, '[data-testid="pos-field-error"]').textContent).toBe(
        'An archived mapping used this key. Archived keys are never reused, so choose another.',
      );
    });
    expect(findField(form, 'input[name="key"]').getAttribute('aria-invalid')).toBe('true');
    // Everything typed is kept.
    expect(findField(form, 'input[name="name"]').value).toBe('Auditors');
  });

  it('shows a refused change inline at the form that sent it', async () => {
    const { region } = await openMappings({ createRoleMapping: FORBIDDEN });
    await click(buttonNamed(region(), 'New role mapping'));
    const form = find(region(), 'form[aria-label="New role mapping"]');
    await setFieldValue(findField(form, 'input[name="key"]'), 'qa');
    await setFieldValue(findField(form, 'input[name="name"]'), 'QA');
    await click(buttonNamed(form, 'Create mapping'));
    await waitFor(() => {
      expect(form.querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(form.querySelector('[role="alert"]')?.textContent).toContain('Organization admin');
    expect(findField(form, 'input[name="key"]').value).toBe('qa');
  });

  it('renders the server refusal of the mapping list as the denied state', async () => {
    const { container } = await mountShell('/admin/roles', {
      getMyCapabilities: PARTICIPANT_CAPS,
      listRoles: FORBIDDEN,
      listRoleMappings: FORBIDDEN,
    });
    await waitFor(() => {
      expect(
        mappingsRegion(container).querySelector('[data-testid="pos-permission-denied"]'),
      ).not.toBeNull();
    });
    expect(mappingsRegion(container).textContent).toContain('Organization admin');
    expect(main(container).querySelector('[data-testid="pos-role-mapping"]')).toBeNull();
    expect(buttonNamed(mappingsRegion(container), 'New role mapping')).toBeUndefined();
  });
});
