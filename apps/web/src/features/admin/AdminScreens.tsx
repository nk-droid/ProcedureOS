import { buildDeepLink } from '@procedureos/contracts';
import { EmptyState, LoadingState, PermissionDeniedState } from '@procedureos/ui-kit';
import { useCapabilities } from '../../app/capabilities/CapabilitiesProvider.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { BUILT_ADMIN_SECTIONS, permittedAdminSections } from '../../app/nav/adminSections.js';
import type { AdminSection } from '../../app/nav/adminSections.js';
import { ADMIN_SECTION_TITLES } from '../../app/routing/routes.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { AdminLayout, useAdminRoleName } from './AdminLayout.js';
import { HealthSection } from './health/HealthSection.js';
import { InstallationSection } from './installation/InstallationSection.js';
import { JobsSection } from './jobs/JobsSection.js';
import { ProductsSection } from './products/ProductsSection.js';
import { RolesSection } from './roles/RolesSection.js';
import { ScopesSection } from './scopes/ScopesSection.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { SourcesSection } from './sources/SourcesSection.js';

/*
 * The administration console (T17-018, design §5.5), shared by the workspace `/admin` routes and,
 * later, the Jira admin page entry [VERIFY: SPK-01]. In the workspace the global navigation's
 * admin sub-items are the console's side navigation, filtered per section; `/admin` lists the
 * same sections. Navigation only hides: each section's data comes from a server query that
 * refuses callers without the permission, and the refusal renders as the denied state.
 */

const SECTION_SUMMARIES: Readonly<Record<AdminSection, MessageId>> = {
  installation: 'pos.admin.summary.installation',
  scopes: 'pos.admin.summary.scopes',
  products: 'pos.admin.summary.products',
  graph: 'pos.admin.summary.graph',
  agents: 'pos.admin.summary.agents',
  sources: 'pos.admin.summary.sources',
  jobs: 'pos.admin.summary.jobs',
  health: 'pos.admin.summary.health',
  retention: 'pos.admin.summary.retention',
  audit: 'pos.admin.summary.audit',
  settings: 'pos.admin.summary.settings',
  roles: 'pos.admin.summary.roles',
  'sample-data': 'pos.admin.summary.sampleData',
  validation: 'pos.admin.summary.validation',
};

function SectionList({ sections }: { sections: readonly AdminSection[] }): React.JSX.Element {
  const t = useT();
  return (
    <nav aria-label={t('pos.admin.sections')}>
      <ul className="pos-admin__sections">
        {sections.map((section) => (
          <li key={section}>
            <Link to={buildDeepLink('adminSection', { section })} className="pos-nav__link">
              <Msg id={ADMIN_SECTION_TITLES[section]} />
            </Link>
            <p className="pos-admin__summary">
              <Msg id={SECTION_SUMMARIES[section]} />
            </p>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** `/admin`: the sections the caller's capabilities allow. */
export function AdminLandingScreen({ title }: ScreenProps): React.JSX.Element {
  const capabilities = useCapabilities();
  const adminRole = useAdminRoleName();
  let body: React.JSX.Element;
  switch (capabilities.status) {
    case 'loading':
      body = <LoadingState />;
      break;
    case 'unavailable':
      // Capabilities could not be read: list every section; each one checks access itself.
      body = <SectionList sections={BUILT_ADMIN_SECTIONS} />;
      break;
    case 'ready': {
      const sections = permittedAdminSections(capabilities.caps);
      body =
        sections.length === 0 ? (
          <PermissionDeniedState requiredRole={adminRole} />
        ) : (
          <SectionList sections={sections} />
        );
      break;
    }
  }
  return (
    <>
      <PageHeader title={title} />
      <p className="pos-page-intro">
        <Msg id="pos.admin.intro" />
      </p>
      {body}
    </>
  );
}

/**
 * A section whose owner data is not served yet (S05, S12, S15, S16, S19, S20, S22): it renders
 * inside the admin layout until its screen exists.
 */
function NotBuiltSection(): React.JSX.Element {
  return (
    <EmptyState
      title={<Msg id="pos.shell.comingSoon.title" />}
      description={<Msg id="pos.shell.comingSoon" />}
    />
  );
}

function sectionBody(section: AdminSection): React.JSX.Element {
  switch (section) {
    case 'installation':
      return <InstallationSection />;
    case 'scopes':
      return <ScopesSection />;
    case 'products':
      return <ProductsSection />;
    case 'settings':
      return <SettingsSection />;
    case 'roles':
      return <RolesSection />;
    case 'jobs':
      return <JobsSection />;
    case 'health':
      return <HealthSection />;
    case 'sources':
      return <SourcesSection />;
    case 'graph':
    case 'agents':
    case 'retention':
    case 'audit':
    case 'sample-data':
    case 'validation':
      return <NotBuiltSection />;
  }
}

/** `/admin/<section>`. */
export function AdminSectionScreen({ link, title }: ScreenProps): React.JSX.Element | null {
  if (link.route !== 'adminSection') return null;
  return <AdminLayout title={title}>{sectionBody(link.params.section)}</AdminLayout>;
}
