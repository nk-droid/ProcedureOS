import { TENANT_ADMIN_IMPLIES } from '@procedureos/contracts';
import type { TenantSettingsFull, TenantSettingsPresentation } from '@procedureos/contracts';
import { AppDataProvider } from '../../../app/AppDataProvider.js';
import { createMemoryHistory } from '../../../app/routing/history.js';
import { WorkspaceShell } from '../../../app/WorkspaceApp.js';
import { render } from '../../../test/render.js';
import type { Rendered } from '../../../test/render.js';
import {
  fakeTransport,
  noRetryQueryClient,
  okResponse,
  testDataLayer,
} from '../../../test/transport.js';
import type { Answer } from '../../../test/transport.js';

export const TENANT_ID: `tnt_${string}` = `tnt_${'01JTENANT'.padEnd(26, '0')}`;

export type Routes = Readonly<Record<string, Answer | ((call: number) => Answer)>>;

export function capabilities(tenant: Readonly<Record<string, string>>) {
  return okResponse({
    policyVersionId: 'pv1',
    evaluatedAt: '2026-12-11T12:00:00.000Z',
    principal: 'USER:test',
    tenant,
    resources: [],
    omittedCount: 0,
  });
}

/** What `getMyCapabilities` reports for an ORG_ADMIN holder (tenant.admin and what it implies). */
export const ORG_ADMIN_CAPS = capabilities(
  Object.fromEntries(['tenant.admin', ...TENANT_ADMIN_IMPLIES].map((key) => [key, 'ALLOWED'])),
);

/** A participant: nothing administrative. */
export const PARTICIPANT_CAPS = capabilities({ 'tenant.admin': 'DENIED' });

export function fullSettings(overrides: Partial<TenantSettingsFull> = {}): TenantSettingsFull {
  return {
    view: 'FULL',
    tenantId: TENANT_ID,
    orgName: 'Acme Labs',
    timezone: 'UTC',
    defaultLanguage: 'en',
    dateFormat: 'ISO_8601',
    timeFormat: 'H24',
    environment: 'development',
    demoDataEnabled: true,
    administrationClaimable: false,
    weekStart: 1,
    aiAssistanceEnabled: false,
    demoNamespacesAllowed: [],
    appContextGrants: [],
    environmentOverrides: {},
    publicationPolicy: { requireIndependentReview: true, minIndependentApprovals: 1 },
    uninstallGraceDays: 30,
    revision: 3,
    ...overrides,
  };
}

export const PRESENTATION_SETTINGS: TenantSettingsPresentation = {
  view: 'PRESENTATION',
  orgName: 'Acme Labs',
  timezone: 'UTC',
  defaultLanguage: 'en',
  dateFormat: 'ISO_8601',
  timeFormat: 'H24',
  environment: 'development',
  demoDataEnabled: true,
  administrationClaimable: false,
};

let view: Rendered | undefined;

export function unmountShell(): void {
  view?.unmount();
  view = undefined;
}

/** The workspace shell at `route` over a fake transport. */
export async function mountShell(route: string, routes: Routes) {
  const fake = fakeTransport(routes);
  const history = createMemoryHistory(route);
  view = await render(
    <AppDataProvider harness={false} layer={testDataLayer(fake.transport, noRetryQueryClient())}>
      <WorkspaceShell history={history} />
    </AppDataProvider>,
  );
  return { container: view.container, requests: fake.requests, history };
}

/** The routed main region. */
export function main(container: HTMLElement): HTMLElement {
  const region = container.querySelector('main');
  if (region === null) throw new Error('No main region');
  return region;
}
