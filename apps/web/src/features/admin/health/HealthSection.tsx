import { useId } from 'react';
import type { ReactNode } from 'react';
import { FormattedMessage } from 'react-intl';
import type {
  AdminHealthOverview,
  OverviewSection,
  OverviewSectionData,
} from '@procedureos/contracts';
import { DataOriginLabel, StatusBadge } from '@procedureos/ui-kit';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import { isMessageId } from '../../../app/i18n/messages.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { useAdminRoleName } from '../AdminLayout.js';
import {
  ENVIRONMENT_LABELS,
  INSTALLATION_STATUS_LABELS,
  PRODUCT_LABELS,
} from '../installation/installationText.js';
import { HealthFigures } from '../jobs/JobHealthPanel.js';
import { SOURCE_LABELS, STATUS_LABELS } from '../jobs/jobsModel.js';
import {
  ADAPTER_HEALTH_LABELS,
  OVERVIEW_MESSAGES,
  SECTION_STATUS_LABELS,
  SECTION_TITLES,
  SEVERITY_LABELS,
  failedSections,
  scopeGrantLabel,
} from './healthModel.js';

/*
 * Health (ADM-007, design §5.5) from S03 `getAdminHealthOverview` (`integrations.manage`, which
 * `tenant.admin` implies; the navigation rule says the same). Each part comes from the service that
 * owns it and carries its own status: current (`OK`), the last value within 10 minutes when the
 * service did not answer now (`DEGRADED`, with its time), or none (`UNAVAILABLE`, with the server's
 * reason). A part without data shows nothing in its place. Parts whose service failed are also
 * named in the partial-data banner; a part no service serves in this release is not a failure.
 * The overview holds IDs, counts, codes and message keys only (S03-AC-030).
 */

const ASSEMBLED_MESSAGE: MessageId = 'pos.admin.health.assembled';
const AS_OF_MESSAGE: MessageId = 'pos.admin.health.asOf';

type SectionValue = AdminHealthOverview[OverviewSection];
type WithData<S extends SectionValue> = Exclude<S, { readonly status: 'UNAVAILABLE' }>;

function hasData<S extends SectionValue>(value: S): value is WithData<S> {
  return value.status !== 'UNAVAILABLE';
}

/** A message key the provider sent: its text when the catalog has it, else the key itself. */
function ServerMessage({ messageKey }: { messageKey: string }): React.JSX.Element {
  return isMessageId(messageKey) ? (
    <Msg id={messageKey} />
  ) : (
    <code className="pos-code">{messageKey}</code>
  );
}

function NotReported(): React.JSX.Element {
  return <Msg id="pos.admin.installation.notReported" />;
}

function NothingReported(): React.JSX.Element {
  return (
    <p>
      <Msg id="pos.admin.health.none" />
    </p>
  );
}

function Field({ label, children }: { label: MessageId; children: ReactNode }): React.JSX.Element {
  return (
    <>
      <dt>
        <Msg id={label} />
      </dt>
      <dd>{children}</dd>
    </>
  );
}

/** "The newest 20 are listed" when the list holds fewer entries than the count covers. */
function Listed({ shown, total }: { shown: number; total: number }): React.JSX.Element | null {
  if (shown === 0 || shown >= total) return null;
  return (
    <p className="pos-role__holder-meta">
      <Msg id="pos.admin.health.listed" values={{ count: shown }} />
    </p>
  );
}

function Part<S extends SectionValue>({
  name,
  value,
  children,
}: {
  name: OverviewSection;
  value: S;
  children: (data: WithData<S>) => ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  const section: SectionValue = value;
  return (
    <section
      className="pos-section"
      aria-labelledby={headingId}
      data-testid="pos-health-section"
      data-section={name}
      data-status={section.status}
    >
      <h2 id={headingId} className="pos-section__title">
        <Msg id={SECTION_TITLES[name]} />
      </h2>
      <p className="pos-role__meta">
        <span className="pos-role__tag" data-testid="pos-health-status">
          <Msg id={SECTION_STATUS_LABELS[section.status]} />
        </span>
        {section.status === 'UNAVAILABLE' ? null : (
          <>
            {' '}
            <span data-testid="pos-health-as-of">
              <FormattedMessage
                id={AS_OF_MESSAGE}
                values={{ time: <PosTime instant={section.asOf} /> }}
              />
            </span>
          </>
        )}
      </p>
      {section.status === 'OK' ? null : (
        <p data-testid="pos-health-message" data-message-key={section.messageKey}>
          <Msg id={OVERVIEW_MESSAGES[section.messageKey]} />
        </p>
      )}
      {hasData(value) ? children(value) : null}
    </section>
  );
}

function InstallationData({
  data,
}: {
  data: OverviewSectionData<'installation'>;
}): React.JSX.Element {
  return (
    <>
      <dl className="pos-dl">
        <Field label="pos.admin.installation.environment">
          <Msg id={ENVIRONMENT_LABELS[data.environment]} />
        </Field>
        <Field label="pos.admin.installation.policyVersion">{data.policyVersionNo}</Field>
      </dl>
      <h3 className="pos-section__title">
        <Msg id="pos.admin.health.installation.products" />
      </h3>
      {data.products.length === 0 ? (
        <p>
          <Msg id="pos.admin.installation.none" />
        </p>
      ) : (
        <ul className="pos-roles">
          {data.products.map((product) => (
            <li
              key={`${product.product}:${product.status}:${product.appVersion ?? ''}`}
              className="pos-role"
              data-testid="pos-health-product"
            >
              <h4 className="pos-section__title">
                <Msg id={PRODUCT_LABELS[product.product]} />
              </h4>
              <p className="pos-role__meta">
                <span className="pos-role__tag">
                  <Msg id={INSTALLATION_STATUS_LABELS[product.status]} />
                </span>
              </p>
              <dl className="pos-dl">
                <Field label="pos.admin.installation.appVersion">
                  {product.appVersion ?? <NotReported />}
                </Field>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ScopesData({ data }: { data: OverviewSectionData<'scopes'> }): React.JSX.Element {
  if (data.required.length === 0) return <NothingReported />;
  return (
    <ul className="pos-roles">
      {data.required.map((scope) => (
        <li
          key={scope.scope}
          className="pos-role"
          data-testid="pos-health-scope"
          data-granted={String(scope.granted)}
        >
          <h3 className="pos-section__title">
            <code className="pos-code">{scope.scope}</code>
          </h3>
          <p className="pos-role__meta">
            <span className="pos-role__tag">
              <Msg id={scopeGrantLabel(scope.granted)} />
            </span>
          </p>
          <p className="pos-role__description">
            <ServerMessage messageKey={scope.explanationKey} />
          </p>
        </li>
      ))}
    </ul>
  );
}

function IntegrationsData({
  data,
}: {
  data: OverviewSectionData<'integrations'>;
}): React.JSX.Element {
  if (data.adapters.length === 0) return <NothingReported />;
  return (
    <ul className="pos-roles">
      {data.adapters.map((adapter) => (
        <li
          key={adapter.key}
          className="pos-role"
          data-testid="pos-health-adapter"
          data-health={adapter.health}
        >
          <h3 className="pos-section__title">
            <code className="pos-code">{adapter.key}</code>
          </h3>
          <p className="pos-role__meta">
            <span className="pos-role__tag">
              <Msg id={ADAPTER_HEALTH_LABELS[adapter.health]} />
            </span>{' '}
            <DataOriginLabel origin={adapter.dataOrigin} />
          </p>
          <dl className="pos-dl">
            <Field label="pos.admin.health.field.lastChecked">
              {adapter.lastCheckedAt === undefined ? (
                <NotReported />
              ) : (
                <PosTime instant={adapter.lastCheckedAt} />
              )}
            </Field>
          </dl>
        </li>
      ))}
    </ul>
  );
}

function FailedJobsData({
  data,
}: {
  data: OverviewSectionData<'failedIntegrationJobs'>;
}): React.JSX.Element {
  return (
    <>
      <p data-testid="pos-health-count">
        <Msg id="pos.admin.health.integrationJobs.count" values={{ count: data.last7dCount }} />
      </p>
      <Listed shown={data.latest.length} total={data.last7dCount} />
      {data.latest.length === 0 ? null : (
        <ul className="pos-roles">
          {data.latest.map((job) => (
            <li key={job.jobId} className="pos-role" data-testid="pos-health-integration-job">
              <h3 className="pos-section__title">
                <code className="pos-code">{job.adapter}</code>
              </h3>
              <p className="pos-role__meta">
                <StatusBadge domain="integrationJob" value={job.status} size="small" />
              </p>
              <dl className="pos-dl">
                <Field label="pos.admin.health.field.job">
                  <code className="pos-code">{job.jobId}</code>
                </Field>
                <Field label="pos.admin.health.field.code">
                  <code className="pos-code">{job.code}</code>
                </Field>
                <Field label="pos.admin.health.field.at">
                  <PosTime instant={job.at} />
                </Field>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function EventFailuresData({
  data,
}: {
  data: OverviewSectionData<'eventProcessingFailures'>;
}): React.JSX.Element {
  return (
    <>
      <p data-testid="pos-health-count">
        <Msg id="pos.admin.health.events.count" values={{ count: data.last24hCount }} />
      </p>
      <Listed shown={data.latest.length} total={data.last24hCount} />
      {data.latest.length === 0 ? null : (
        <ul className="pos-roles">
          {data.latest.map((failure) => (
            <li
              key={failure.deadLetterId}
              className="pos-role"
              data-testid="pos-health-event-failure"
              data-status={failure.status}
            >
              <h3 className="pos-section__title">
                <code className="pos-code">{failure.task}</code>
              </h3>
              <p className="pos-role__meta">
                <span className="pos-role__tag">
                  <Msg id={SOURCE_LABELS[failure.kind]} />
                </span>{' '}
                <span className="pos-role__tag">
                  <Msg id={STATUS_LABELS[failure.status]} />
                </span>
              </p>
              <dl className="pos-dl">
                <Field label="pos.admin.health.field.event">
                  <code className="pos-code">{failure.eventId}</code>
                </Field>
                {failure.consumerKey === undefined ? null : (
                  <Field label="pos.admin.health.field.consumer">
                    <code className="pos-code">{failure.consumerKey}</code>
                  </Field>
                )}
                <Field label="pos.admin.health.field.code">
                  <code className="pos-code">{failure.code}</code>
                </Field>
                <Field label="pos.admin.health.field.at">
                  <PosTime instant={failure.at} />
                </Field>
                <Field label="pos.admin.health.field.deadLetter">
                  <code className="pos-code">{failure.deadLetterId}</code>
                </Field>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function PermissionGapsData({
  data,
}: {
  data: OverviewSectionData<'permissionGaps'>;
}): React.JSX.Element {
  return (
    <>
      <p data-testid="pos-health-count">
        <Msg id="pos.admin.health.gaps.count" values={{ count: data.gaps.length }} />
      </p>
      {data.gaps.length === 0 ? null : (
        <ul className="pos-roles">
          {data.gaps.map((gap) => (
            <li
              key={`${gap.kind} ${gap.subjectRef}`}
              className="pos-role"
              data-testid="pos-health-gap"
              data-severity={gap.severity}
            >
              <h3 className="pos-section__title">
                <ServerMessage messageKey={gap.messageKey} />
              </h3>
              <p className="pos-role__meta">
                <span className="pos-role__tag">
                  <Msg id={SEVERITY_LABELS[gap.severity]} />
                </span>{' '}
                <code className="pos-code">{gap.kind}</code>
              </p>
              <dl className="pos-dl">
                <Field label="pos.admin.health.field.subject">
                  <code className="pos-code">{gap.subjectRef}</code>
                </Field>
                <Field label="pos.admin.health.field.remediation">
                  <ServerMessage messageKey={gap.remediationKey} />
                </Field>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Overview({
  overview,
  refreshing,
  onRefresh,
}: {
  overview: AdminHealthOverview;
  refreshing: boolean;
  onRefresh: () => void;
}): React.JSX.Element {
  return (
    <>
      <p className="pos-role__holder-meta">
        <FormattedMessage
          id={ASSEMBLED_MESSAGE}
          values={{ time: <PosTime instant={overview.asOf} /> }}
        />{' '}
        <button
          type="button"
          className="pos-button pos-button--subtle"
          aria-disabled={refreshing || undefined}
          onClick={() => {
            if (!refreshing) onRefresh();
          }}
        >
          <Msg id="pos.admin.health.refresh" />
        </button>
      </p>
      <Part name="installation" value={overview.installation}>
        {(data) => <InstallationData data={data} />}
      </Part>
      <Part name="scopes" value={overview.scopes}>
        {(data) => <ScopesData data={data} />}
      </Part>
      <Part name="integrations" value={overview.integrations}>
        {(data) => <IntegrationsData data={data} />}
      </Part>
      <Part name="failedIntegrationJobs" value={overview.failedIntegrationJobs}>
        {(data) => <FailedJobsData data={data} />}
      </Part>
      <Part name="eventProcessingFailures" value={overview.eventProcessingFailures}>
        {(data) => <EventFailuresData data={data} />}
      </Part>
      <Part name="backgroundJobs" value={overview.backgroundJobs}>
        {(data) => <HealthFigures health={data} />}
      </Part>
      <Part name="permissionGaps" value={overview.permissionGaps}>
        {(data) => <PermissionGapsData data={data} />}
      </Part>
    </>
  );
}

export function HealthSection(): React.JSX.Element {
  const adminRole = useAdminRoleName();
  const t = useT();
  const overview = usePosQuery('getAdminHealthOverview', {});
  return (
    <>
      <p className="pos-page-intro">
        <Msg id="pos.admin.health.intro" />
      </p>
      <DataBoundary
        query={overview}
        target="area"
        headingLevel={2}
        requiredRole={adminRole}
        missing={(ok) => failedSections(ok.result).map((name) => t(SECTION_TITLES[name]))}
      >
        {(ok) => (
          <Overview
            overview={ok.result}
            refreshing={overview.isFetching}
            onRefresh={() => {
              void overview.refetch();
            }}
          />
        )}
      </DataBoundary>
    </>
  );
}
