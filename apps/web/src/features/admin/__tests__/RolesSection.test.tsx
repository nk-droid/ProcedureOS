/** @vitest-environment jsdom */
import type { Instant, RoleAssignmentView, RoleView } from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { TransportRequest } from '../../../app/bridge/transport.js';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, PARTICIPANT_CAPS, main, mountShell, unmountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';

afterEach(unmountShell);

const ULID = '01JROLE0000000000000000000';

function role(overrides: Partial<RoleView> & Pick<RoleView, 'key' | 'name'>): RoleView {
  return {
    id: `rol_${ULID}`,
    description: '',
    kind: 'TEMPLATE',
    templateVersion: 1,
    status: 'ACTIVE',
    permissions: [{ key: 'tenant.admin', constraint: 'ANY' }],
    controlled: false,
    activeAssignmentCount: 0,
    revision: 1,
    ...overrides,
  };
}

const ORG_ADMIN_ROLE = role({
  key: 'ORG_ADMIN',
  name: 'Org admin (server)',
  activeAssignmentCount: 1,
});
const APPROVER_ROLE = role({
  key: 'APPROVER',
  name: 'Approver',
  controlled: true,
  permissions: [{ key: 'approval.decide', constraint: 'ASSIGNED' }],
});

const ADA: RoleAssignmentView = {
  id: `rmb_${ULID}`,
  roleKey: 'ORG_ADMIN',
  principal: { type: 'USER', id: '557058:ada' },
  displayName: 'Ada Admin',
  scope: { kind: 'TENANT' },
  validFrom: '2026-12-01T09:00:00.000Z' as Instant,
  status: 'ACTIVE',
  effective: true,
  grantedBy: 'USER:557058:ada',
  grantedAt: '2026-12-01T09:00:00.000Z' as Instant,
  revision: 2,
};

const page = (items: readonly unknown[]) => okResponse({ items });

const BASE_ROUTES: Routes = {
  getMyCapabilities: ORG_ADMIN_CAPS,
  listRoles: page([APPROVER_ROLE, ORG_ADMIN_ROLE]),
  listRoleAssignments: page([ADA]),
  listRoleMappings: page([]),
};

const named = (requests: readonly TransportRequest[], name: string) =>
  requests.filter((request) => request.path.endsWith(`/${name}`));

const bodyOf = (request: TransportRequest | undefined) =>
  request?.body as
    { params?: unknown; page?: unknown; payload?: unknown; expected?: unknown } | undefined;

async function openRoles(routes: Routes = {}) {
  const mounted = await mountShell('/admin/roles', { ...BASE_ROUTES, ...routes });
  await waitFor(() => {
    expect(mounted.container.querySelectorAll('[data-testid="pos-role"]')).toHaveLength(2);
  });
  const card = (name: string): HTMLElement => {
    const found = [
      ...mounted.container.querySelectorAll<HTMLElement>('[data-testid="pos-role"]'),
    ].find((element) => element.querySelector('h2')?.textContent === name);
    if (found === undefined) throw new Error(`No role card ${name}`);
    return found;
  };
  const expand = async (name: string): Promise<HTMLElement> => {
    await click(buttonNamed(card(name), 'Show holders'));
    return card(name);
  };
  return { ...mounted, card, expand };
}

describe('Roles section (T17-019)', () => {
  it('lists roles with localized template names, controlled marks and counts', async () => {
    const { container, card } = await openRoles();
    const orgAdmin = card('Organization admin');
    expect(orgAdmin.textContent).toContain('1 active assignment');
    expect(orgAdmin.textContent).toContain('ORG_ADMIN');
    const approver = card('Approver');
    expect(approver.textContent).toContain('Makes controlled decisions');
    expect(approver.textContent).toContain('No active assignments');
    expect(approver.textContent).toContain('Items assigned to them');
    // Role mappings follow the roles.
    await waitFor(() => {
      expect(main(container).textContent).toContain('No role mappings yet');
    });
    expect(main(container).textContent).toContain('Role mappings');
  });

  it("shows a role's holders when expanded", async () => {
    const { requests, expand } = await openRoles();
    expect(named(requests, 'listRoleAssignments')).toHaveLength(0);
    const orgAdmin = await expand('Organization admin');
    await waitFor(() => {
      expect(orgAdmin.querySelector('[data-testid="pos-role-assignment"]')).not.toBeNull();
    });
    const [listed] = named(requests, 'listRoleAssignments');
    expect(bodyOf(listed)?.params).toStrictEqual({ roleKey: 'ORG_ADMIN' });
    expect(bodyOf(listed)?.page).toStrictEqual({ limit: 50 });
    const holder = find(orgAdmin, '[data-testid="pos-role-assignment"]').textContent;
    expect(holder).toContain('Ada Admin');
    expect(holder).toContain('Person');
    expect(holder).toContain('Whole organization');
    expect(holder).toContain('since');
  });

  it('assigns a role to a person found by search', async () => {
    const { requests, expand } = await openRoles({
      listRoleAssignments: page([]),
      searchPrincipals: okResponse({
        users: [
          {
            accountId: '557058:grace',
            displayName: 'Grace Hopper',
            active: true,
            source: 'DIRECTORY',
          },
        ],
        groups: [{ groupId: 'grp-reviewers', displayName: 'Reviewers' }],
        atlassian: 'UNAVAILABLE',
      }),
      assignRole: okResponse({
        roleMemberId: `rmb_${ULID}`,
        policyVersionId: `apv_${ULID}`,
        created: true,
      }),
    });
    const approver = await expand('Approver');
    await waitFor(() => {
      expect(approver.textContent).toContain('No one holds this role.');
    });
    await setFieldValue(findField(approver, '[name="principalSearch"]'), 'gra');
    await waitFor(() => {
      expect(approver.textContent).toContain('Grace Hopper');
    });
    expect(bodyOf(named(requests, 'searchPrincipals')[0])?.params).toStrictEqual({ query: 'gra' });
    expect(find(approver, '[data-testid="pos-search-partial"]').textContent).toContain(
      'only people who have already used ProcedureOS are listed',
    );
    expect(approver.textContent).toContain('Reviewers');

    const grace = [...approver.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(
      (input) => input.value === 'USER:557058:grace',
    );
    await click(grace);
    const listsBefore = named(requests, 'listRoleAssignments').length;
    await click(buttonNamed(approver, 'Assign role'));
    await waitFor(() => {
      expect(approver.textContent).toContain('Grace Hopper now holds the Approver role.');
    });
    const [assigned] = named(requests, 'assignRole');
    expect(bodyOf(assigned)?.payload).toStrictEqual({
      roleKey: 'APPROVER',
      principal: { type: 'USER', id: '557058:grace' },
    });
    await waitFor(() => {
      expect(named(requests, 'listRoleAssignments').length).toBeGreaterThan(listsBefore);
    });
  });

  it('says when the person already holds the role', async () => {
    const { expand } = await openRoles({
      listRoleAssignments: page([]),
      searchPrincipals: okResponse({
        users: [{ accountId: '557058:ada', displayName: 'Ada Admin', source: 'DIRECTORY' }],
        groups: [],
        atlassian: 'OK',
      }),
      assignRole: okResponse({
        roleMemberId: `rmb_${ULID}`,
        policyVersionId: `apv_${ULID}`,
        created: false,
      }),
    });
    const approver = await expand('Approver');
    await setFieldValue(findField(approver, '[name="principalSearch"]'), 'ada');
    await waitFor(() => {
      expect(approver.querySelector('input[type="radio"]')).not.toBeNull();
    });
    await click(approver.querySelector<HTMLInputElement>('input[type="radio"]') ?? undefined);
    await click(buttonNamed(approver, 'Assign role'));
    await waitFor(() => {
      expect(approver.textContent).toContain('Ada Admin already holds the Approver role.');
    });
  });

  it('revokes only after a confirm step with a reason, showing the last-admin refusal inline', async () => {
    const { requests, expand } = await openRoles({
      revokeRoleAssignment: errResponse('PRECONDITION_FAILED', { messageKey: 'pos.iam.lastAdmin' }),
    });
    const orgAdmin = await expand('Organization admin');
    await waitFor(() => {
      expect(orgAdmin.querySelector('[data-testid="pos-role-assignment"]')).not.toBeNull();
    });
    const row = find(orgAdmin, '[data-testid="pos-role-assignment"]');
    await click(buttonNamed(row, 'Remove'));
    expect(row.textContent).toContain('Remove Ada Admin from the Organization admin role?');
    expect(named(requests, 'revokeRoleAssignment')).toHaveLength(0);

    // The reason is required before anything is sent.
    await click(buttonNamed(row, 'Remove assignment'));
    expect(find(row, '[data-testid="pos-field-error"]').textContent).toBe(
      'This field is required.',
    );
    expect(named(requests, 'revokeRoleAssignment')).toHaveLength(0);

    await setFieldValue(findField(row, 'textarea[name="reason"]'), 'Left the team');
    await click(buttonNamed(row, 'Remove assignment'));
    await waitFor(() => {
      expect(row.querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(row.querySelector('[role="alert"]')?.textContent).toContain(
      'This is the last active administrator',
    );
    const [sent] = named(requests, 'revokeRoleAssignment');
    expect(bodyOf(sent)?.payload).toStrictEqual({
      roleMemberId: ADA.id,
      reason: 'Left the team',
    });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'role_member', id: ADA.id, revision: 2 },
    ]);
    // The holder stays listed and the typed reason is kept.
    expect(findField(row, 'textarea[name="reason"]').value).toBe('Left the team');
  });

  it('announces a revocation and refreshes the holders', async () => {
    const { requests, expand } = await openRoles({
      listRoleAssignments: (call) => page(call === 1 ? [ADA] : []),
      revokeRoleAssignment: okResponse({ policyVersionId: `apv_${ULID}` }),
    });
    const orgAdmin = await expand('Organization admin');
    await waitFor(() => {
      expect(orgAdmin.querySelector('[data-testid="pos-role-assignment"]')).not.toBeNull();
    });
    const row = find(orgAdmin, '[data-testid="pos-role-assignment"]');
    await click(buttonNamed(row, 'Remove'));
    await setFieldValue(findField(row, 'textarea[name="reason"]'), 'Left the team');
    await click(buttonNamed(row, 'Remove assignment'));
    await waitFor(() => {
      expect(orgAdmin.textContent).toContain(
        'Ada Admin no longer holds the Organization admin role.',
      );
    });
    await waitFor(() => {
      expect(orgAdmin.querySelector('[data-testid="pos-role-assignment"]')).toBeNull();
    });
    expect(named(requests, 'listRoleAssignments').length).toBeGreaterThan(1);
  });

  it('renders the server refusal for a non-admin as the denied state', async () => {
    const { container } = await mountShell('/admin/roles', {
      getMyCapabilities: PARTICIPANT_CAPS,
      listRoles: errResponse('FORBIDDEN', {
        messageKey: 'pos.authz.noGrant',
        remediation: {
          kind: 'CONTACT_ROLE',
          messageKey: 'pos.authz.noGrantRemediation',
          roleKey: 'roles.manage',
        },
      }),
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="pos-permission-denied"]')).not.toBeNull();
    });
    // The refusal names a permission, not a role: the console's role is named instead.
    expect(main(container).textContent).toContain('Organization admin');
    expect(container.querySelector('[data-testid="pos-role"]')).toBeNull();
  });
});
