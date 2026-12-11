/** @vitest-environment jsdom */
// jsdom: `initialRoute` lives with the workspace shell, which renders ui-kit (ESM build only).
import { DEEP_LINK_ROUTES, DEEP_LINK_ROUTE_NAMES, buildDeepLink } from '@procedureos/contracts';
import type { DeepLinkRouteName, DeepLinkValueSpec } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { isMessageId } from '../../i18n/messages.js';
import { initialRoute } from '../../WorkspaceApp.js';
import { LANDING_ROUTE } from '../history.js';
import { ROUTE_AVAILABILITY, effectiveRoute, resolveLocation, routeTitle } from '../routes.js';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const RUN = `run_${ULID}` as const;

const looseBuild: (route: DeepLinkRouteName, params: Readonly<Record<string, string>>) => string =
  buildDeepLink;

function sample(spec: DeepLinkValueSpec): string {
  switch (spec.kind) {
    case 'id':
      return `${spec.prefix}_${ULID}`;
    case 'enum':
      return spec.values[0] ?? '';
    case 'projectKey':
      return 'OPS';
    case 'rest':
      return '';
  }
}

/** One valid route string per route of the grammar. */
const SAMPLES = DEEP_LINK_ROUTE_NAMES.map((name) => {
  const specs: Readonly<Record<string, DeepLinkValueSpec>> = DEEP_LINK_ROUTES[name].params;
  const params = Object.fromEntries(
    Object.entries(specs).map(([key, spec]) => [key, sample(spec)]),
  );
  return [name, looseBuild(name, params)] as const;
});

describe('route resolution (S17-DR-013)', () => {
  it('maps the empty route to the landing page', () => {
    expect(effectiveRoute('')).toBe(LANDING_ROUTE);
    expect(effectiveRoute('/')).toBe(LANDING_ROUTE);
    expect(resolveLocation('')).toMatchObject({ kind: 'route', availability: 'READY' });
  });

  it('opens the issue-panel deep link on the evidence tab (S17-AC-005)', () => {
    expect(resolveLocation(`/executions/${RUN}?tab=evidence`)).toEqual({
      kind: 'route',
      availability: 'COMING_SOON',
      link: { route: 'execution', params: { runId: RUN }, query: { tab: 'evidence' } },
    });
  });

  it.each([
    `/executions/run_X`,
    `/executions/prc_${ULID}`,
    `/executions/${RUN}/steps/run_${ULID}`,
    '/nowhere',
    '/intelligence',
    '/issue',
    '/macro',
  ])('renders %s as not available', (route) => {
    expect(resolveLocation(route)).toEqual({ kind: 'notAvailable' });
  });

  it('declares how every route of the grammar is served', () => {
    expect(Object.keys(ROUTE_AVAILABILITY).sort()).toEqual([...DEEP_LINK_ROUTE_NAMES].sort());
  });

  it.each(SAMPLES)('gives %s (%s) a catalog page title', (name, route) => {
    const resolved = resolveLocation(route);
    const served = ROUTE_AVAILABILITY[name] !== 'NOT_AVAILABLE';
    expect(resolved.kind).toBe(served ? 'route' : 'notAvailable');
    const titleId =
      resolved.kind === 'route' ? routeTitle(resolved.link).id : 'pos.state.notAvailable.title';
    expect(isMessageId(titleId)).toBe(true);
  });

  it('titles admin sections and projects', () => {
    const section = resolveLocation(buildDeepLink('adminSection', { section: 'sample-data' }));
    expect(section.kind === 'route' && routeTitle(section.link)).toEqual({
      id: 'pos.route.admin.sampleData.title',
    });
    const project = resolveLocation('/project/OPS');
    expect(project.kind === 'route' && routeTitle(project.link)).toEqual({
      id: 'pos.route.project.title',
      values: { projectKey: 'OPS' },
    });
  });
});

describe('initial route', () => {
  it('opens the project page scoped to its project', () => {
    expect(initialRoute({ surface: 'UI_PROJECT_PAGE', projectKey: 'OPS' })).toBe('/project/OPS');
    expect(initialRoute({ surface: 'UI_GLOBAL_PAGE' })).toBe(LANDING_ROUTE);
  });
});
