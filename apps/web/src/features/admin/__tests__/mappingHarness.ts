import { expect } from 'vitest';
import type { TransportRequest } from '../../../app/bridge/transport.js';
import { buttonNamed, click, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import { ORG_ADMIN_CAPS, mountShell } from './fixtures.js';
import type { Routes } from './fixtures.js';
import { FINANCE, LINE_LEADS } from './mappingData.js';

/** Opening the Roles section's role mappings over a fake transport, for the mapping tests. */

export const page = (items: readonly unknown[], nextCursor?: string) =>
  okResponse({ items, ...(nextCursor === undefined ? {} : { nextCursor }) });

export const FORBIDDEN = errResponse('FORBIDDEN', {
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

export const named = (requests: readonly TransportRequest[], name: string) =>
  requests.filter((request) => request.path.endsWith(`/${name}`));

export const bodyOf = (request: TransportRequest | undefined) =>
  request?.body as
    { params?: unknown; page?: unknown; payload?: unknown; expected?: unknown } | undefined;

export function mappingsRegion(container: HTMLElement): HTMLElement {
  const heading = [...container.querySelectorAll('h2')].find(
    (element) => element.textContent === 'Role mappings',
  );
  const section = heading?.closest('section');
  if (section === null || section === undefined) throw new Error('No role mappings section');
  return section;
}

export async function openMappings(routes: Routes = {}) {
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

/** Searches for a person or group in a form and selects the candidate `value` (`TYPE:id`). */
export async function pick(form: HTMLElement, query: string, value: string): Promise<void> {
  await setFieldValue(findField(form, '[name="principalSearch"]'), query);
  const selector = `input[type="radio"][value="${value}"]`;
  await waitFor(() => {
    expect(form.querySelector(selector)).not.toBeNull();
  });
  await click(form.querySelector<HTMLInputElement>(selector) ?? undefined);
}
