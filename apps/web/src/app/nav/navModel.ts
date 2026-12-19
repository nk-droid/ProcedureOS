import { ADMIN_SECTIONS, buildDeepLink, parseDeepLink } from '@procedureos/contracts';
import type { DeepLink, DeepLinkRouteName, PermissionKey } from '@procedureos/contracts';
import { reachesAny } from '../capabilities/tenantCapabilities.js';
import type { TenantCapabilities } from '../capabilities/tenantCapabilities.js';
import type { MessageId } from '../i18n/messages.js';
import { ADMIN_SECTION_RULES, BUILT_ADMIN_SECTIONS } from './adminSections.js';
import { ADMIN_SECTION_TITLES, ROUTE_AVAILABILITY } from '../routing/routes.js';

export type { TenantCapabilities } from '../capabilities/tenantCapabilities.js';

/**
 * Global navigation (S17-DR-018, design §5.3): the 11 SRS §14.1 items in order, shown when any of
 * their permissions reaches at least one resource in the caller's tenant-level capabilities:
 * `ALLOWED`, or `CONDITIONAL` for grants that admit only some resources, such as an approver's
 * runs (S03 design §5.7). Navigation is a convenience only: hidden areas still open by URL and
 * the server decides (S17-DR-019).
 */

export const NAV_ITEM_KEYS = [
  'overview',
  'library',
  'designer',
  'executions',
  'tasks',
  'approvals',
  'deviations',
  'evidenceAudit',
  'intelligence',
  'integrations',
  'admin',
] as const;
export type NavItemKey = (typeof NAV_ITEM_KEYS)[number];

/** `ALWAYS`: the item needs only `workspace.use`, which is not in the catalog yet (PA-17-03). */
export type NavRule = 'ALWAYS' | readonly PermissionKey[];

export type NavSubItem = {
  readonly key: string;
  readonly labelId: MessageId;
  readonly to: string;
  /** Defaults to the parent's rule. */
  readonly anyOf?: NavRule;
};

export type NavItem = {
  readonly key: NavItemKey;
  readonly labelId: MessageId;
  readonly route: DeepLinkRouteName;
  readonly to: string;
  readonly anyOf: NavRule;
  readonly sub: readonly NavSubItem[];
};

/** A sub-item an industry pack contributes under one of the core items (design §5.3). */
export type NavContribution = { readonly parent: NavItemKey; readonly item: NavSubItem };

export const NAV_MODEL: readonly NavItem[] = [
  {
    key: 'overview',
    labelId: 'pos.route.overview.title',
    route: 'overview',
    to: '/overview',
    anyOf: 'ALWAYS',
    sub: [],
  },
  {
    key: 'library',
    labelId: 'pos.route.procedures.title',
    route: 'procedures',
    to: '/procedures',
    anyOf: ['procedure.read'],
    sub: [
      { key: 'procedures', labelId: 'pos.nav.procedures', to: '/procedures' },
      {
        key: 'sources',
        labelId: 'pos.route.sources.title',
        to: '/sources',
        anyOf: ['source.import', 'source.refresh', 'procedure.own'],
      },
      {
        key: 'changes',
        labelId: 'pos.route.changes.title',
        to: '/changes',
        anyOf: ['change.classify', 'change.assess', 'change.dispose', 'hold.place'],
      },
    ],
  },
  {
    key: 'designer',
    labelId: 'pos.route.designer.title',
    route: 'designer',
    to: '/designer',
    anyOf: ['procedure.create', 'procedure.author', 'procedure.review'],
    sub: [],
  },
  {
    key: 'executions',
    labelId: 'pos.route.executions.title',
    route: 'executions',
    to: '/executions',
    anyOf: ['execution.read', 'execution.start', 'execution.manage'],
    // Qualifications is an industry contribution; Holds has no route yet (S14).
    sub: [{ key: 'executions', labelId: 'pos.nav.executions', to: '/executions' }],
  },
  {
    key: 'tasks',
    labelId: 'pos.route.tasks.title',
    route: 'tasks',
    to: '/tasks',
    anyOf: ['execution.read'],
    sub: [
      { key: 'personal', labelId: 'pos.nav.tasks.personal', to: '/tasks?queue=personal' },
      { key: 'team', labelId: 'pos.nav.tasks.team', to: '/tasks?queue=team' },
      { key: 'overdue', labelId: 'pos.nav.tasks.overdue', to: '/tasks?queue=overdue' },
    ],
  },
  {
    key: 'approvals',
    labelId: 'pos.route.approvals.title',
    route: 'approvals',
    to: '/approvals',
    anyOf: ['approval.decide'],
    sub: [],
  },
  {
    key: 'deviations',
    labelId: 'pos.route.deviations.title',
    route: 'deviations',
    to: '/deviations',
    anyOf: [
      'deviation.raise',
      'deviation.classify',
      'waiver.request',
      'waiver.decide',
      'audit.read',
    ],
    // Waivers and Findings & CAPA have no list routes yet (design §5.2).
    sub: [{ key: 'deviations', labelId: 'pos.nav.deviations', to: '/deviations' }],
  },
  {
    key: 'evidenceAudit',
    labelId: 'pos.route.evidenceAudit.title',
    route: 'evidenceAudit',
    to: '/evidence-audit',
    anyOf: ['audit.read', 'evidence.assess', 'dossier.export'],
    sub: [
      {
        key: 'timeline',
        labelId: 'pos.nav.evidence.timeline',
        to: '/evidence-audit?view=timeline',
      },
      { key: 'table', labelId: 'pos.nav.evidence.table', to: '/evidence-audit?view=table' },
    ],
  },
  {
    key: 'intelligence',
    labelId: 'pos.route.intelligence.title',
    route: 'intelligence',
    to: '/intelligence',
    anyOf: ['analytics.read'],
    sub: [],
  },
  {
    key: 'integrations',
    labelId: 'pos.route.integrations.title',
    route: 'integrations',
    to: '/integrations',
    anyOf: ['integrations.manage', 'tenant.admin'],
    sub: [],
  },
  {
    key: 'admin',
    labelId: 'pos.route.admin.title',
    route: 'admin',
    to: '/admin',
    anyOf: [
      'tenant.admin',
      'tenant.settings.manage',
      'roles.manage',
      'retention.manage',
      'demo.manage',
      'validation.manage',
    ],
    // The admin side navigation: one entry per section, each with its own rule.
    sub: ADMIN_SECTIONS.filter((section) => BUILT_ADMIN_SECTIONS.includes(section)).map(
      (section) => ({
        key: section,
        labelId: ADMIN_SECTION_TITLES[section],
        to: buildDeepLink('adminSection', { section }),
        anyOf: ADMIN_SECTION_RULES[section],
      }),
    ),
  },
];

/** The E-02 fallback when capabilities cannot be loaded. */
export const LIMITED_NAV_KEYS: readonly NavItemKey[] = ['overview', 'library', 'executions'];

export type NavSelection = {
  /** Items with their sub-navigation already filtered. */
  readonly items: readonly NavItem[];
  /** Capabilities were unavailable: show the "navigation limited" banner. */
  readonly limited: boolean;
};

/** What shows while capabilities load: the items that need no permission. */
export function alwaysVisibleItems(): readonly NavItem[] {
  return NAV_MODEL.filter((item) => item.anyOf === 'ALWAYS');
}

function allows(caps: TenantCapabilities, rule: NavRule): boolean {
  return rule === 'ALWAYS' || reachesAny(caps, rule);
}

/** Only areas with a finished screen are offered; the others stay reachable by URL. */
const released = (item: NavItem): boolean => ROUTE_AVAILABILITY[item.route] === 'READY';

const subReleased = (sub: NavSubItem): boolean => {
  const link = parseDeepLink(sub.to);
  return link !== null && ROUTE_AVAILABILITY[link.route] === 'READY';
};

/**
 * Design §5.3 `selectNavItems`. `caps` is `undefined` when the capability query failed (E-02).
 * Never used to block a route.
 */
export function selectNavItems(
  caps: TenantCapabilities | undefined,
  contributions: readonly NavContribution[] = [],
): NavSelection {
  if (caps === undefined) {
    return {
      items: NAV_MODEL.filter((item) => LIMITED_NAV_KEYS.includes(item.key) && released(item)).map(
        (item) => ({ ...item, sub: item.sub.filter(subReleased) }),
      ),
      limited: true,
    };
  }
  const items = NAV_MODEL.filter((item) => released(item) && allows(caps, item.anyOf))
    .map((item) => ({
      ...item,
      sub: [...item.sub, ...contributions.filter((c) => c.parent === item.key).map((c) => c.item)]
        .filter(subReleased)
        .filter((sub) => allows(caps, sub.anyOf ?? item.anyOf)),
    }))
    // Administration with no section the caller reaches would open an empty console.
    .filter((item) => item.key !== 'admin' || item.sub.length > 0);
  return { items, limited: false };
}

/** The core item an open route belongs to, for `aria-current` and the expanded sub-navigation. */
export function navKeyForRoute(link: DeepLink): NavItemKey | undefined {
  return NAV_KEY_BY_ROUTE[link.route];
}

const NAV_KEY_BY_ROUTE: Readonly<Record<DeepLinkRouteName, NavItemKey | undefined>> = {
  overview: 'overview',
  procedures: 'library',
  procedure: 'library',
  procedureVersion: 'library',
  procedureDraft: 'library',
  procedureCompare: 'library',
  sources: 'library',
  source: 'library',
  changes: 'library',
  change: 'library',
  changeMigration: 'library',
  designer: 'designer',
  executions: 'executions',
  execution: 'executions',
  executionStep: 'executions',
  qualifications: 'executions',
  qualification: 'executions',
  tasks: 'tasks',
  approvals: 'approvals',
  approval: 'approvals',
  deviations: 'deviations',
  deviation: 'deviations',
  finding: 'deviations',
  evidenceAudit: 'evidenceAudit',
  dossier: 'evidenceAudit',
  intelligence: 'intelligence',
  integrations: 'integrations',
  integrationJob: 'integrations',
  admin: 'admin',
  adminSection: 'admin',
  onboarding: undefined,
  project: undefined,
  issue: undefined,
  macro: undefined,
};
