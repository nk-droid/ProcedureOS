import type { Environment, TenantSettingsFull } from '@procedureos/contracts';
import { EmptyState, PermissionDeniedState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { SystemStatusCard } from '../../system/SystemStatusCard.js';
import { useAdminRoleName } from '../AdminLayout.js';

/*
 * Installation & environment (design §5.5) from the queries the control plane serves today:
 * S03 `getTenantSettings` (full view) and `getSystemStatus`. S03 `getInstallationInfo` (site URL,
 * installation contexts, app version) is not served yet, so its fields are named as not available
 * rather than guessed.
 */

export const ENVIRONMENT_LABELS: Readonly<Record<Environment, MessageId>> = {
  development: 'pos.admin.environment.development',
  staging: 'pos.admin.environment.staging',
  production: 'pos.admin.environment.production',
};

function OrganizationDetails({ settings }: { settings: TenantSettingsFull }): React.JSX.Element {
  return (
    <dl className="pos-dl">
      <dt>
        <Msg id="pos.admin.installation.tenantId" />
      </dt>
      <dd>
        {settings.tenantId === undefined ? (
          <Msg id="pos.admin.installation.notReported" />
        ) : (
          <code className="pos-code">{settings.tenantId}</code>
        )}
      </dd>
      <dt>
        <Msg id="pos.admin.installation.orgName" />
      </dt>
      <dd>
        {settings.orgName === '' ? (
          <Msg id="pos.admin.installation.orgNameUnset" />
        ) : (
          settings.orgName
        )}
      </dd>
      <dt>
        <Msg id="pos.admin.installation.environment" />
      </dt>
      <dd>
        <Msg id={ENVIRONMENT_LABELS[settings.environment]} />
      </dd>
      <dt>
        <Msg id="pos.admin.installation.demoData" />
      </dt>
      <dd>
        <Msg id={settings.demoDataEnabled ? 'pos.admin.allowed' : 'pos.admin.notAllowed'} />
      </dd>
      <dt>
        <Msg id="pos.admin.installation.aiAssistance" />
      </dt>
      <dd>
        <Msg id={settings.aiAssistanceEnabled ? 'pos.admin.on' : 'pos.admin.off'} />
      </dd>
      <dt>
        <Msg id="pos.admin.installation.uninstallGrace" />
      </dt>
      <dd>
        <Msg id="pos.admin.installation.days" values={{ count: settings.uninstallGraceDays }} />
      </dd>
    </dl>
  );
}

export function InstallationSection(): React.JSX.Element {
  const settings = usePosQuery('getTenantSettings', {});
  const adminRole = useAdminRoleName();
  return (
    <>
      <p className="pos-page-intro">
        <Msg id="pos.admin.installation.intro" />
      </p>
      <section className="pos-section" aria-labelledby="pos-installation-org">
        <h2 id="pos-installation-org" className="pos-section__title">
          <Msg id="pos.admin.installation.organization" />
        </h2>
        <DataBoundary query={settings} target="area" headingLevel={3} requiredRole={adminRole}>
          {(ok) =>
            ok.result.view === 'FULL' ? (
              <OrganizationDetails settings={ok.result} />
            ) : (
              // The server sends the full document only to settings managers (S03-DR-016).
              <PermissionDeniedState requiredRole={adminRole} headingLevel={3} />
            )
          }
        </DataBoundary>
      </section>
      <SystemStatusCard />
      <section className="pos-section" aria-labelledby="pos-installation-site">
        <h2 id="pos-installation-site" className="pos-section__title">
          <Msg id="pos.admin.installation.site" />
        </h2>
        <EmptyState
          headingLevel={3}
          title={<Msg id="pos.shell.comingSoon.title" />}
          description={<Msg id="pos.admin.installation.siteUnavailable" />}
        />
      </section>
    </>
  );
}
