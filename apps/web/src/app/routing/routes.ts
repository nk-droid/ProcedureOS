import { parseDeepLink } from '@procedureos/contracts';
import type { DeepLink, DeepLinkRouteName } from '@procedureos/contracts';
import type { MessageId } from '../i18n/messages.js';
import type { MessageValues } from '../i18n/Msg.js';
import { LANDING_ROUTE } from './history.js';

/**
 * How the workspace serves each route of the grammar (design §5.2):
 * `READY` has a screen; `COMING_SOON` is in this release but its screen is not built yet;
 * `NOT_AVAILABLE` is not served here (later release, or a contextual-surface route), rendered with
 * the same flag-neutral copy as a malformed link.
 */
export type RouteAvailability = 'READY' | 'COMING_SOON' | 'NOT_AVAILABLE';

export const ROUTE_AVAILABILITY: Readonly<Record<DeepLinkRouteName, RouteAvailability>> = {
  overview: 'READY',
  procedures: 'READY',
  procedure: 'READY',
  procedureVersion: 'READY',
  procedureDraft: 'COMING_SOON',
  procedureCompare: 'COMING_SOON',
  designer: 'COMING_SOON',
  sources: 'READY',
  source: 'READY',
  changes: 'COMING_SOON',
  change: 'COMING_SOON',
  changeMigration: 'COMING_SOON',
  executions: 'READY',
  execution: 'READY',
  executionStep: 'COMING_SOON',
  qualifications: 'COMING_SOON',
  qualification: 'COMING_SOON',
  tasks: 'COMING_SOON',
  approvals: 'COMING_SOON',
  approval: 'COMING_SOON',
  deviations: 'COMING_SOON',
  deviation: 'COMING_SOON',
  finding: 'COMING_SOON',
  evidenceAudit: 'COMING_SOON',
  dossier: 'COMING_SOON',
  // S18, R2.
  intelligence: 'NOT_AVAILABLE',
  integrations: 'COMING_SOON',
  integrationJob: 'COMING_SOON',
  admin: 'READY',
  adminSection: 'READY',
  onboarding: 'COMING_SOON',
  project: 'COMING_SOON',
  // Contextual single screens (IF-40); the workspace never renders them.
  issue: 'NOT_AVAILABLE',
  macro: 'NOT_AVAILABLE',
};

const ROUTE_TITLES: Readonly<Record<Exclude<DeepLinkRouteName, 'adminSection'>, MessageId>> = {
  overview: 'pos.route.overview.title',
  procedures: 'pos.route.procedures.title',
  procedure: 'pos.route.procedure.title',
  procedureVersion: 'pos.route.procedureVersion.title',
  procedureDraft: 'pos.route.procedureDraft.title',
  procedureCompare: 'pos.route.procedureCompare.title',
  designer: 'pos.route.designer.title',
  sources: 'pos.route.sources.title',
  source: 'pos.route.source.title',
  changes: 'pos.route.changes.title',
  change: 'pos.route.change.title',
  changeMigration: 'pos.route.changeMigration.title',
  executions: 'pos.route.executions.title',
  execution: 'pos.route.execution.title',
  executionStep: 'pos.route.executionStep.title',
  qualifications: 'pos.route.qualifications.title',
  qualification: 'pos.route.qualification.title',
  tasks: 'pos.route.tasks.title',
  approvals: 'pos.route.approvals.title',
  approval: 'pos.route.approval.title',
  deviations: 'pos.route.deviations.title',
  deviation: 'pos.route.deviation.title',
  finding: 'pos.route.finding.title',
  evidenceAudit: 'pos.route.evidenceAudit.title',
  dossier: 'pos.route.dossier.title',
  intelligence: 'pos.route.intelligence.title',
  integrations: 'pos.route.integrations.title',
  integrationJob: 'pos.route.integrationJob.title',
  admin: 'pos.route.admin.title',
  onboarding: 'pos.route.onboarding.title',
  project: 'pos.route.project.title',
  issue: 'pos.route.issue.title',
  macro: 'pos.route.macro.title',
};

export const ADMIN_SECTION_TITLES: Readonly<
  Record<DeepLink<'adminSection'>['params']['section'], MessageId>
> = {
  installation: 'pos.route.admin.installation.title',
  scopes: 'pos.route.admin.scopes.title',
  products: 'pos.route.admin.products.title',
  graph: 'pos.route.admin.graph.title',
  agents: 'pos.route.admin.agents.title',
  sources: 'pos.route.admin.sources.title',
  jobs: 'pos.route.admin.jobs.title',
  health: 'pos.route.admin.health.title',
  retention: 'pos.route.admin.retention.title',
  audit: 'pos.route.admin.audit.title',
  settings: 'pos.route.admin.settings.title',
  roles: 'pos.route.admin.roles.title',
  'sample-data': 'pos.route.admin.sampleData.title',
  validation: 'pos.route.admin.validation.title',
};

export type PageTitle = { readonly id: MessageId; readonly values?: MessageValues };

export function routeTitle(link: DeepLink): PageTitle {
  if (link.route === 'adminSection') return { id: ADMIN_SECTION_TITLES[link.params.section] };
  if (link.route === 'project') {
    return { id: ROUTE_TITLES.project, values: { projectKey: link.params.projectKey } };
  }
  return { id: ROUTE_TITLES[link.route] };
}

/** What the outlet renders for a route string. */
export type ResolvedLocation =
  | { readonly kind: 'route'; readonly link: DeepLink; readonly availability: RouteAvailability }
  | { readonly kind: 'notAvailable' };

/** The empty route means the landing page; anything outside the grammar is not available. */
export function effectiveRoute(route: string): string {
  return route === '' || route === '/' ? LANDING_ROUTE : route;
}

/**
 * Validates the route string, including every ID against its S00 prefix, before any screen can
 * query (S17-DR-013): an invalid link never reaches a screen.
 */
export function resolveLocation(route: string): ResolvedLocation {
  const link = parseDeepLink(effectiveRoute(route));
  if (link === null) return { kind: 'notAvailable' };
  const availability = ROUTE_AVAILABILITY[link.route];
  return availability === 'NOT_AVAILABLE'
    ? { kind: 'notAvailable' }
    : { kind: 'route', link, availability };
}
