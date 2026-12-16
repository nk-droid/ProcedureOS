import type { Environment, InstallationDetails, TenantSettingsFull } from '@procedureos/contracts';
import { PermissionDeniedState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { SystemStatusCard } from '../../system/SystemStatusCard.js';
import { useAdminRoleName } from '../AdminLayout.js';
import { INSTALLATION_STATUS_LABELS, PRODUCT_LABELS } from './installationText.js';

/*
 * Installation & environment (design §5.5) from S03 `getTenantSettings` (full view, for settings
 * managers), S03 `getInstallationDetails` (site, data region, policy version and installations,
 * for `integrations.manage`, which `tenant.admin` implies; the design's proposed
 * `getInstallationInfo`) and `getSystemStatus`. Each panel checks its own access: a caller allowed
 * one query and not the other sees that panel's denied state. A value the control plane does not
 * report (an install time before Forge's lifecycle event arrived, a site URL) is said to be not
 * reported, never guessed.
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

function NotReported(): React.JSX.Element {
  return <Msg id="pos.admin.installation.notReported" />;
}

function SiteDetails({ details }: { details: InstallationDetails }): React.JSX.Element {
  return (
    <dl className="pos-dl" data-testid="pos-installation-site-details">
      <dt>
        <Msg id="pos.admin.installation.tenantId" />
      </dt>
      <dd>
        <code className="pos-code">{details.tenantId}</code>
      </dd>
      <dt>
        <Msg id="pos.admin.installation.siteUrl" />
      </dt>
      <dd>{details.siteUrl ?? <NotReported />}</dd>
      <dt>
        <Msg id="pos.admin.installation.cloudId" />
      </dt>
      <dd>
        <code className="pos-code">{details.cloudId}</code>
      </dd>
      <dt>
        <Msg id="pos.admin.installation.environment" />
      </dt>
      <dd>
        <Msg id={ENVIRONMENT_LABELS[details.environment]} />
      </dd>
      <dt>
        <Msg id="pos.admin.installation.dataRegion" />
      </dt>
      <dd>
        <code className="pos-code">{details.dataRegion}</code>
      </dd>
      <dt>
        <Msg id="pos.admin.installation.policyVersion" />
      </dt>
      <dd>{details.policyVersionNo}</dd>
    </dl>
  );
}

type Installation = InstallationDetails['installations'][number];

function InstallationItem({ installation }: { installation: Installation }): React.JSX.Element {
  return (
    <li className="pos-role" data-testid="pos-installation" data-status={installation.status}>
      <h4 className="pos-section__title">
        <Msg id={PRODUCT_LABELS[installation.product]} />
      </h4>
      <p className="pos-role__meta">
        <span className="pos-role__tag">
          <Msg id={INSTALLATION_STATUS_LABELS[installation.status]} />
        </span>
      </p>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.admin.installation.appVersion" />
        </dt>
        <dd>{installation.appVersion ?? <NotReported />}</dd>
        <dt>
          <Msg id="pos.admin.installation.installedAt" />
        </dt>
        <dd>
          {installation.installedAt === undefined ? (
            <NotReported />
          ) : (
            <PosTime instant={installation.installedAt} />
          )}
        </dd>
        <dt>
          <Msg id="pos.admin.installation.lastSeenAt" />
        </dt>
        <dd>
          {installation.lastSeenAt === undefined ? (
            <NotReported />
          ) : (
            <PosTime instant={installation.lastSeenAt} />
          )}
        </dd>
        <dt>
          <Msg id="pos.admin.installation.installationId" />
        </dt>
        <dd>
          <code className="pos-code">{installation.installationId}</code>
        </dd>
      </dl>
    </li>
  );
}

function InstallationDetailsView({ details }: { details: InstallationDetails }): React.JSX.Element {
  return (
    <>
      <SiteDetails details={details} />
      <h3 className="pos-section__title">
        <Msg id="pos.admin.installation.installations" />
      </h3>
      {details.installations.length === 0 ? (
        <p>
          <Msg id="pos.admin.installation.none" />
        </p>
      ) : (
        <ul className="pos-roles">
          {details.installations.map((installation) => (
            <InstallationItem key={installation.installationId} installation={installation} />
          ))}
        </ul>
      )}
    </>
  );
}

export function InstallationSection(): React.JSX.Element {
  const settings = usePosQuery('getTenantSettings', {});
  const details = usePosQuery('getInstallationDetails', {});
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
        <DataBoundary query={details} target="area" headingLevel={3} requiredRole={adminRole}>
          {(ok) => <InstallationDetailsView details={ok.result} />}
        </DataBoundary>
      </section>
    </>
  );
}
