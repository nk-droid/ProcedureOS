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
  mappingView,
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
  /** Opens a mapping's details and waits for them. */
  const manage = async (name: string): Promise<HTMLElement> => {
    await click(buttonNamed(card(name), 'Manage mapping'));
    await waitFor(() => {
      expect(
        card(name).querySelector('[data-pos-region]:not([data-pos-region="LOADING"])'),
      ).not.toBeNull();
    });
    return card(name);
  };
  return { ...mounted, region, card, manage };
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

describe('role mapping details, editing and archiving (T17-019)', () => {
  it('shows the details of a mapping when opened', async () => {
    const { requests, manage } = await openMappings({
      getRoleMapping: okResponse(detailOf(FINANCE)),
    });
    expect(named(requests, 'getRoleMapping')).toHaveLength(0);
    const finance = await manage('Finance approvers');
    expect(bodyOf(named(requests, 'getRoleMapping')[0])?.params).toStrictEqual({
      mappingKey: 'finance-approvers',
    });
    const details = find(finance, 'dl').textContent;
    expect(details).toContain('Approvals');
    expect(details).toContain('approval.decide');
    expect(details).toContain('user:557058:ada');
    expect(buttonNamed(finance, 'Edit mapping')).toBeDefined();
    expect(buttonNamed(finance, 'Archive mapping')).toBeDefined();
  });

  it('saves only the changed fields with the revision it showed', async () => {
    const { requests, manage } = await openMappings({
      getRoleMapping: okResponse(detailOf(FINANCE)),
      updateRoleMapping: okResponse(CHANGE_RESULT),
    });
    const finance = await manage('Finance approvers');
    await click(buttonNamed(finance, 'Edit mapping'));
    const form = find(finance, 'form[aria-label="Edit Finance approvers"]');
    expect(findField(form, 'input[name="name"]').value).toBe('Finance approvers');
    await click(buttonNamed(form, 'Save changes'));
    expect(form.textContent).toContain('Nothing to save: nothing was changed.');
    expect(named(requests, 'updateRoleMapping')).toHaveLength(0);

    await setFieldValue(findField(form, 'input[name="name"]'), 'Finance sign-off');
    await click(buttonNamed(form, 'Save changes'));
    await waitFor(() => {
      expect(form.textContent).toContain('Changes saved.');
    });
    const [sent] = named(requests, 'updateRoleMapping');
    expect(bodyOf(sent)?.payload).toStrictEqual({
      key: 'finance-approvers',
      name: 'Finance sign-off',
    });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'role_mapping', id: FINANCE.id, revision: 3 },
    ]);
  });

  it('shows that a purpose change resets the required permissions to its defaults', async () => {
    const { requests, manage } = await openMappings({
      getRoleMapping: okResponse(detailOf(FINANCE)),
      updateRoleMapping: okResponse(CHANGE_RESULT),
    });
    const finance = await manage('Finance approvers');
    await click(buttonNamed(finance, 'Edit mapping'));
    const form = find(finance, 'form[aria-label="Edit Finance approvers"]');
    expect(form.textContent).toContain('resets these to that use');
    await setFieldValue(findField(form, 'select[name="purpose"]'), 'TASK');
    expect(find(form, '[data-testid="pos-mapping-permissions"]').textContent).toBe('None');
    await click(buttonNamed(form, 'Save changes'));
    await waitFor(() => {
      expect(named(requests, 'updateRoleMapping')).toHaveLength(1);
    });
    // The server applies the TASK defaults itself (S03-DR-037).
    expect(bodyOf(named(requests, 'updateRoleMapping')[0])?.payload).toStrictEqual({
      key: 'finance-approvers',
      purpose: 'TASK',
    });
  });

  it('keeps the edits on a stale revision and saves again only when the user does', async () => {
    const changed = mappingView({ ...FINANCE, description: 'Changed elsewhere', revision: 4 });
    const { requests, manage } = await openMappings({
      getRoleMapping: (call) => okResponse(detailOf(call === 1 ? FINANCE : changed)),
      updateRoleMapping: (call) =>
        call === 1
          ? errResponse('CONFLICT_STALE_REVISION', { messageKey: 'pos.error.conflictStale' })
          : okResponse(CHANGE_RESULT),
    });
    const finance = await manage('Finance approvers');
    await click(buttonNamed(finance, 'Edit mapping'));
    const form = find(finance, 'form[aria-label="Edit Finance approvers"]');
    await setFieldValue(findField(form, 'input[name="name"]'), 'Finance sign-off');
    await click(buttonNamed(form, 'Save changes'));
    await waitFor(() => {
      expect(form.querySelector('[data-testid="pos-stale"]')).not.toBeNull();
    });
    await click(buttonNamed(form, 'Refresh'));
    await waitFor(() => {
      expect(form.querySelector('[data-testid="pos-stale"]')).toBeNull();
    });
    expect(named(requests, 'updateRoleMapping')).toHaveLength(1);
    expect(findField(form, 'input[name="name"]').value).toBe('Finance sign-off');
    await click(buttonNamed(form, 'Save changes'));
    await waitFor(() => {
      expect(named(requests, 'updateRoleMapping')).toHaveLength(2);
    });
    expect(bodyOf(named(requests, 'updateRoleMapping')[1])?.expected).toStrictEqual([
      { aggregate: 'role_mapping', id: FINANCE.id, revision: 4 },
    ]);
  });

  it('archives only after a confirm step that says what archiving does', async () => {
    const { requests, region, manage } = await openMappings({
      listRoleMappings: (call) => page(call === 1 ? [FINANCE, LINE_LEADS] : [LINE_LEADS]),
      getRoleMapping: okResponse(detailOf(FINANCE)),
      archiveRoleMapping: okResponse(CHANGE_RESULT),
    });
    const finance = await manage('Finance approvers');
    await click(buttonNamed(finance, 'Archive mapping'));
    const confirm = find(finance, '[role="group"][aria-label="Archive Finance approvers"]');
    expect(confirm.textContent).toContain(
      'Procedures that name role-mapping:finance-approvers will be blocked as unmapped.',
    );
    expect(named(requests, 'archiveRoleMapping')).toHaveLength(0);
    await click(buttonNamed(confirm, 'Cancel'));
    expect(finance.querySelector('[aria-label="Archive Finance approvers"]')).toBeNull();
    expect(named(requests, 'archiveRoleMapping')).toHaveLength(0);

    await click(buttonNamed(finance, 'Archive mapping'));
    await click(buttonNamed(finance, 'Archive'));
    await waitFor(() => {
      expect(region().textContent).toContain(
        'Finance approvers is archived. Procedures that name it are now blocked as unmapped.',
      );
    });
    const [sent] = named(requests, 'archiveRoleMapping');
    expect(bodyOf(sent)?.payload).toStrictEqual({ key: 'finance-approvers' });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'role_mapping', id: FINANCE.id, revision: 3 },
    ]);
    // The list no longer shows it (archived ones are hidden by default).
    await waitFor(() => {
      expect(region().querySelectorAll('[data-testid="pos-role-mapping"]')).toHaveLength(1);
    });
  });

  it('shows the refusal of a second archive inline', async () => {
    const { manage } = await openMappings({
      getRoleMapping: okResponse(detailOf(FINANCE)),
      archiveRoleMapping: errResponse('PRECONDITION_FAILED', {
        messageKey: 'pos.error.preconditionFailed',
      }),
    });
    const finance = await manage('Finance approvers');
    await click(buttonNamed(finance, 'Archive mapping'));
    await click(buttonNamed(finance, 'Archive'));
    await waitFor(() => {
      expect(finance.querySelector('[role="alert"]')?.textContent).toContain(
        'This action is not possible right now.',
      );
    });
  });

  it('shows an archived mapping as it is, without edit or archive actions', async () => {
    const { manage } = await openMappings({
      listRoleMappings: page([OLD_AUDITORS]),
      getRoleMapping: okResponse(detailOf(OLD_AUDITORS, [])),
    });
    const auditors = await manage('Old auditors');
    expect(find(auditors, '[data-testid="pos-mapping-archived-note"]').textContent).toContain(
      'can no longer be changed',
    );
    expect(buttonNamed(auditors, 'Edit mapping')).toBeUndefined();
    expect(buttonNamed(auditors, 'Archive mapping')).toBeUndefined();
  });

  it('shows a mapping the server does not find as not available', async () => {
    const { manage } = await openMappings({ getRoleMapping: errResponse('NOT_FOUND') });
    const finance = await manage('Finance approvers');
    expect(finance.querySelector('[data-pos-region="NOT_AVAILABLE"]')).not.toBeNull();
  });
});
