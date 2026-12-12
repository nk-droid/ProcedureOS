/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
import { buttonNamed, click, find } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { okResponse } from '../../../test/transport.js';
import { unmountShell } from './fixtures.js';
import { FINANCE, OLD_AUDITORS, detailOf, previewOf } from './mappingData.js';
import { bodyOf, named, openMappings, page } from './mappingHarness.js';

afterEach(unmountShell);

async function previewed(preview: ReturnType<typeof previewOf>, mapping = FINANCE) {
  const opened = await openMappings({
    listRoleMappings: page([mapping]),
    getRoleMapping: okResponse(detailOf(mapping)),
    previewRoleMapping: okResponse(preview),
  });
  const card = await opened.manage(mapping.name);
  expect(named(opened.requests, 'previewRoleMapping')).toHaveLength(0);
  await click(buttonNamed(card, 'Preview members'));
  await waitFor(() => {
    expect(card.querySelector('[data-testid="pos-mapping-preview"]')).not.toBeNull();
  });
  return { ...opened, card, result: find(card, '[data-testid="pos-mapping-preview"]') };
}

describe('role mapping resolution preview (T17-019)', () => {
  it('lists who the mapping resolves to, with each group expanded on request', async () => {
    const { requests, result } = await previewed(
      previewOf({
        users: [
          {
            accountId: '557058:grace',
            via: 'DIRECT',
            memberDecisionGrant: false,
            active: true,
            displayName: 'Grace Hopper',
          },
          {
            accountId: '557058:linus',
            via: 'GROUP',
            groupId: 'grp-reviewers',
            memberDecisionGrant: true,
            active: false,
          },
        ],
        groups: [
          {
            groupId: 'grp-reviewers',
            memberDecisionGrant: true,
            expanded: true,
            truncated: true,
            displayName: 'Reviewers',
          },
        ],
      }),
    );
    expect(bodyOf(named(requests, 'previewRoleMapping')[0])?.params).toStrictEqual({
      mappingKey: 'finance-approvers',
      expandGroups: true,
    });
    expect(find(result, '[data-testid="pos-mapping-resolution"]').textContent).toBe(
      'Resolved: every member and group was read.',
    );
    const [grace, linus] = [...result.querySelectorAll('[data-testid="pos-preview-user"]')];
    expect(grace?.textContent).toContain('Direct member');
    expect(linus?.textContent).toContain('557058:linus');
    expect(linus?.textContent).toContain('Through Reviewers');
    expect(linus?.textContent).toContain('Inactive');
    expect(find(result, '[data-testid="pos-preview-group"]').textContent).toContain(
      'First 200 members listed',
    );
  });

  it('shows the partial resolution S03 reports and marks the group it could not list', async () => {
    const { result } = await previewed(
      previewOf({
        status: 'PARTIAL',
        groups: [
          { groupId: 'grp-gone', memberDecisionGrant: false, expanded: false, truncated: false },
          {
            groupId: 'grp-reviewers',
            memberDecisionGrant: true,
            expanded: true,
            truncated: false,
            displayName: 'Reviewers',
          },
        ],
      }),
    );
    const status = find(result, '[data-testid="pos-mapping-resolution"]');
    expect(status.dataset['status']).toBe('PARTIAL');
    expect(status.textContent).toContain('the members of some groups could not be listed');
    const groups = [...result.querySelectorAll<HTMLElement>('[data-testid="pos-preview-group"]')];
    expect(groups.map((group) => group.dataset['expanded'])).toEqual(['false', 'true']);
    expect(groups[0]?.textContent).toContain('grp-gone');
    expect(groups[0]?.textContent).toContain('Members could not be listed');
    expect(groups[1]?.textContent).toContain('Members listed');
  });

  it('shows an empty mapping as S03 reports it', async () => {
    const { result } = await previewed(previewOf({ status: 'EMPTY' }));
    expect(find(result, '[data-testid="pos-mapping-resolution"]').textContent).toContain(
      'no member is in effect now',
    );
    expect(result.textContent).toContain('No people.');
  });

  it('shows an archived mapping as unmapped', async () => {
    const { result } = await previewed(
      previewOf({ mappingKey: OLD_AUDITORS.key, status: 'UNMAPPED', requiredPermissions: [] }),
      OLD_AUDITORS,
    );
    expect(find(result, '[data-testid="pos-mapping-resolution"]').textContent).toContain(
      'procedures that name it are blocked',
    );
  });

  it('previews again on request', async () => {
    const { requests, card } = await previewed(previewOf({}));
    await click(buttonNamed(card, 'Preview again'));
    await waitFor(() => {
      expect(named(requests, 'previewRoleMapping')).toHaveLength(2);
    });
  });
});
