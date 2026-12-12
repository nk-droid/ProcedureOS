/** @vitest-environment jsdom */
import type { Instant } from '@procedureos/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import { fullSettings, unmountShell } from './fixtures.js';
import {
  CHANGE_RESULT,
  FINANCE,
  GRACE_MEMBER,
  OLD_AUDITORS,
  REVIEWERS_MEMBER,
  detailOf,
  member,
} from './mappingData.js';
import { bodyOf, named, openMappings, page, pick } from './mappingHarness.js';

afterEach(unmountShell);

const ADD_RESULT = (created: boolean) =>
  okResponse({
    roleMemberId: GRACE_MEMBER.id,
    policyVersionId: CHANGE_RESULT.policyVersionId,
    created,
  });

const SEARCH = okResponse({
  users: [{ accountId: '557058:linus', displayName: 'Linus', active: true, source: 'DIRECTORY' }],
  groups: [{ groupId: 'grp-quality', displayName: 'Quality' }],
  atlassian: 'OK',
});

function memberRow(scope: HTMLElement, name: string): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>('[data-testid="pos-mapping-member"]')].find(
    (row) => row.textContent.includes(name),
  );
  if (found === undefined) throw new Error(`No member ${name}`);
  return found;
}

const addForm = (scope: HTMLElement): HTMLElement =>
  find(scope, 'form[aria-label="Add a member to Finance approvers"]');

describe('role mapping members (T17-019)', () => {
  it('lists the members with their kind, decision grant and validity', async () => {
    const { manage } = await openMappings({ getRoleMapping: okResponse(detailOf(FINANCE)) });
    const finance = await manage('Finance approvers');
    const grace = memberRow(finance, 'Grace Hopper');
    expect(grace.textContent).toContain('Person');
    expect(grace.textContent).toContain('since');
    expect(grace.textContent).not.toContain('Members can decide');
    const reviewers = memberRow(finance, 'Reviewers');
    expect(reviewers.textContent).toContain('Group');
    expect(reviewers.textContent).toContain('Members can decide');
  });

  it('shows removed members on request, without a remove action', async () => {
    const removed = member({
      id: `rmb_${'01JMEM9'.padEnd(26, '0')}`,
      principal: { type: 'USER', id: '557058:ada' },
      displayName: 'Ada Admin',
      status: 'REVOKED',
      effective: false,
      revokedBy: 'user:557058:grace',
      revokedAt: '2026-12-05T10:00:00.000Z' as Instant,
    });
    const { requests, manage } = await openMappings({
      getRoleMapping: (call) =>
        okResponse(detailOf(FINANCE, call === 1 ? [GRACE_MEMBER] : [GRACE_MEMBER, removed])),
    });
    const finance = await manage('Finance approvers');
    await click(findField(finance, 'input[name="includeRemovedMembers"]'));
    await waitFor(() => {
      expect(memberRow(finance, 'Ada Admin').textContent).toContain('Removed');
    });
    expect(bodyOf(named(requests, 'getRoleMapping')[1])?.params).toStrictEqual({
      mappingKey: 'finance-approvers',
      includeRemovedMembers: true,
    });
    expect(buttonNamed(memberRow(finance, 'Ada Admin'), 'Remove')).toBeUndefined();
    expect(buttonNamed(memberRow(finance, 'Grace Hopper'), 'Remove')).toBeDefined();
  });

  it('removes a member only with a reason, naming the revision it showed', async () => {
    const { requests, manage } = await openMappings({
      getRoleMapping: (call) =>
        okResponse(
          detailOf(FINANCE, call === 1 ? [GRACE_MEMBER, REVIEWERS_MEMBER] : [REVIEWERS_MEMBER]),
        ),
      removeRoleMappingMember: okResponse({
        roleMemberId: GRACE_MEMBER.id,
        policyVersionId: CHANGE_RESULT.policyVersionId,
      }),
    });
    const finance = await manage('Finance approvers');
    const grace = memberRow(finance, 'Grace Hopper');
    await click(buttonNamed(grace, 'Remove'));
    expect(grace.textContent).toContain('Remove Grace Hopper from Finance approvers?');
    await click(buttonNamed(grace, 'Remove member'));
    expect(find(grace, '[data-testid="pos-field-error"]').textContent).toBe(
      'This field is required.',
    );
    expect(named(requests, 'removeRoleMappingMember')).toHaveLength(0);
    await setFieldValue(findField(grace, 'textarea[name="reason"]'), 'Moved to another plant');
    await click(buttonNamed(grace, 'Remove member'));
    await waitFor(() => {
      expect(finance.textContent).toContain(
        'Grace Hopper is no longer a member of Finance approvers.',
      );
    });
    const [sent] = named(requests, 'removeRoleMappingMember');
    expect(bodyOf(sent)?.payload).toStrictEqual({
      roleMemberId: GRACE_MEMBER.id,
      reason: 'Moved to another plant',
    });
    expect(bodyOf(sent)?.expected).toStrictEqual([
      { aggregate: 'role_member', id: GRACE_MEMBER.id, revision: 2 },
    ]);
    await waitFor(() => {
      expect(finance.querySelectorAll('[data-testid="pos-mapping-member"]')).toHaveLength(1);
    });
  });

  it('adds a person with a validity typed in the tenant timezone', async () => {
    const { requests, manage } = await openMappings({
      getTenantSettings: okResponse(fullSettings({ timezone: 'Asia/Kolkata' })),
      getRoleMapping: okResponse(detailOf(FINANCE)),
      searchPrincipals: SEARCH,
      addRoleMappingMember: ADD_RESULT(true),
    });
    const finance = await manage('Finance approvers');
    const form = addForm(finance);
    await waitFor(() => {
      expect(form.textContent).toContain('Times are in Asia/Kolkata.');
    });
    await pick(form, 'lin', 'USER:557058:linus');
    // Only a group can carry the decision grant (S03-DR-039).
    expect(form.querySelector('input[name="memberDecisionGrant"]')).toBeNull();
    await setFieldValue(findField(form, 'input[name="validUntil"]'), '2027-01-31T17:30');
    await click(buttonNamed(form, 'Add member'));
    await waitFor(() => {
      expect(form.textContent).toContain('Linus is now a member of Finance approvers.');
    });
    expect(bodyOf(named(requests, 'addRoleMappingMember')[0])?.payload).toStrictEqual({
      mappingKey: 'finance-approvers',
      principal: { type: 'USER', id: '557058:linus' },
      validUntil: '2027-01-31T12:00:00.000Z',
    });
  });

  it('adds a group with the decision grant, and says when it already was a member', async () => {
    const { requests, manage } = await openMappings({
      getRoleMapping: okResponse(detailOf(FINANCE)),
      searchPrincipals: SEARCH,
      addRoleMappingMember: ADD_RESULT(false),
    });
    const finance = await manage('Finance approvers');
    const form = addForm(finance);
    await pick(form, 'qua', 'GROUP:grp-quality');
    expect(form.textContent).toContain('cannot decide its approvals');
    await click(findField(form, 'input[name="memberDecisionGrant"]'));
    await click(buttonNamed(form, 'Add member'));
    await waitFor(() => {
      expect(form.textContent).toContain(
        'Quality is already a member of Finance approvers with these settings.',
      );
    });
    expect(bodyOf(named(requests, 'addRoleMappingMember')[0])?.payload).toStrictEqual({
      mappingKey: 'finance-approvers',
      principal: { type: 'GROUP', id: 'grp-quality' },
      memberDecisionGrant: true,
    });
  });

  it('checks the validity before sending and shows server refusals at their fields', async () => {
    const { requests, manage } = await openMappings({
      getRoleMapping: okResponse(detailOf(FINANCE)),
      searchPrincipals: SEARCH,
      addRoleMappingMember: errResponse('VALIDATION_FAILED', {
        messageKey: 'pos.error.validationFailed',
        fieldErrors: [
          { path: 'payload.principal.id', code: 'CUSTOM:ACCOUNT_INACTIVE', message: 'x' },
          { path: 'payload.validUntil', code: 'CUSTOM:IN_THE_PAST', message: 'x' },
        ],
      }),
    });
    const finance = await manage('Finance approvers');
    const form = addForm(finance);
    await pick(form, 'lin', 'USER:557058:linus');
    await setFieldValue(findField(form, 'input[name="validFrom"]'), '2027-02-01T09:00');
    await setFieldValue(findField(form, 'input[name="validUntil"]'), '2027-01-01T09:00');
    await click(buttonNamed(form, 'Add member'));
    expect(find(form, '[data-testid="pos-field-error"]').textContent).toBe(
      'Choose a time after the start.',
    );
    expect(named(requests, 'addRoleMappingMember')).toHaveLength(0);

    await setFieldValue(findField(form, 'input[name="validFrom"]'), '');
    await click(buttonNamed(form, 'Add member'));
    await waitFor(() => {
      expect(form.querySelectorAll('[data-testid="pos-field-error"]')).toHaveLength(2);
    });
    const messages = [...form.querySelectorAll('[data-testid="pos-field-error"]')].map(
      (element) => element.textContent,
    );
    expect(messages).toEqual(['This account is inactive.', 'Choose a time in the future.']);
    expect(findField(form, '[name="principalSearch"]').getAttribute('aria-invalid')).toBe('true');
  });

  it('offers no new members on an archived mapping', async () => {
    const { manage } = await openMappings({
      listRoleMappings: page([OLD_AUDITORS]),
      getRoleMapping: okResponse(detailOf(OLD_AUDITORS, [GRACE_MEMBER])),
    });
    const auditors = await manage('Old auditors');
    expect(auditors.querySelector('form[aria-label^="Add a member"]')).toBeNull();
    // The server still removes members of an archived mapping, so that action stays.
    expect(buttonNamed(memberRow(auditors, 'Grace Hopper'), 'Remove')).toBeDefined();
  });
});
