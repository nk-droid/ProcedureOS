import { useId, useState } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { PrefixedId, ProcedureView } from '@procedureos/contracts';
import { EmptyState, NotAvailableState } from '@procedureos/ui-kit';
import type { ProcedureVersionItem } from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { DraftedBanner } from '../drafting/DraftedBanner.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { PageTitle } from '../../app/routing/routes.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Lozenge, type StateTone } from '../../app/ui/Lozenge.js';
import { PersonChip } from '../../app/ui/Person.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { ProgressSegments } from '../../app/ui/Progress.js';
import { CriticalityLabel } from './Criticality.js';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';
import { OpenDrafts } from './draft/OpenDrafts.js';
import { ACTIONABLE, VersionActions } from './VersionActions.js';
import { VersionDiffPanel } from './VersionDiffPanel.js';
import './procedures.css';

/*
 * Procedure detail (T17-017 thin): a header with the name, the latest published version and the
 * owner; the drafts still being written; the versions as a timeline; a rail with the one next step for the newest version that can
 * still move (check and submit a draft, review, publish) and the compile check of the version in
 * view; then what changed between two published versions, by class, with the source clauses
 * behind each change. Hashes and the procedure key sit under "Technical details".
 */

const STATE_TONES: Readonly<Record<ProcedureVersionItem['state'], StateTone>> = {
  DRAFT: 'neutral',
  IN_REVIEW: 'waiting',
  APPROVED: 'turn',
  PUBLISHED: 'done',
  SUPERSEDED: 'neutral',
  SUSPENDED: 'turn',
  RETIRED: 'neutral',
};

function VersionItem({
  procedureKey,
  version,
  selected,
  selectable,
  onSelect,
}: {
  procedureKey: string;
  version: ProcedureVersionItem;
  selected: boolean;
  /** More than one version has checks, so the reader picks whose the rail shows. */
  selectable: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  const headingId = useId();
  const t = useT();
  const tone = STATE_TONES[version.state];
  const approvals = version.approvals;
  return (
    <li
      className="pos-vtl__item"
      aria-labelledby={headingId}
      data-version={version.semver}
      data-state={version.state}
      data-selected={selected}
    >
      <span className={`pos-vtl__dot pos-vtl__dot--${tone}`} aria-hidden="true" />
      <div className="pos-vtl__body">
        <div className="pos-vtl__head">
          <h3 id={headingId} className="pos-vtl__version">
            <Msg id="pos.procedures.version" values={{ version: version.semver }} />
          </h3>
          <Lozenge tone={tone}>{t(`pos.status.procedureLifecycle.${version.state}`)}</Lozenge>
          <span className="pos-vtl__when">
            <Msg
              id={
                version.publishedAt === undefined
                  ? 'pos.procedures.createdAt'
                  : 'pos.procedures.publishedAt'
              }
            />{' '}
            <PosTime instant={version.publishedAt ?? version.createdAt} />
          </span>
        </div>
        <ul className="pos-vtl__meta">
          <li>
            <PersonChip
              accountId={version.authorAccountId}
              detail={<Msg id="pos.procedures.author" />}
            />
          </li>
          {version.publishedBy === undefined ? null : (
            <li>
              <PersonChip
                accountId={version.publishedBy}
                detail={<Msg id="pos.procedures.publisher" />}
              />
            </li>
          )}
          {approvals === undefined ? null : (
            <li className="pos-vtl__approvals">
              <ProgressSegments
                segments={Array.from({ length: approvals.required }, (_, index) =>
                  index < approvals.counted ? 'done' : 'todo',
                )}
              />
              <Msg
                id="pos.procedures.approvals"
                values={{ counted: approvals.counted, required: approvals.required }}
              />
            </li>
          )}
        </ul>
        <DraftedBanner draftId={version.draftId} />
        {version.releaseNotes === undefined ? null : (
          <p className="pos-vtl__notes">{version.releaseNotes}</p>
        )}
        <div className="pos-vtl__foot">
          <TechnicalDetails>
            <dl className="pos-dl">
              <dt>
                <Msg id="pos.procedures.draft.key" />
              </dt>
              <dd>
                <code className="pos-code">{procedureKey}</code>
              </dd>
              <dt>
                <Msg id="pos.procedures.candidateHash" />
              </dt>
              <dd>
                <code className="pos-code">{version.candidateHash}</code>
              </dd>
              {version.artifactHash === undefined ? null : (
                <>
                  <dt>
                    <Msg id="pos.procedures.artifactHash" />
                  </dt>
                  <dd>
                    <code className="pos-code" data-testid="artifact-hash">
                      {version.artifactHash}
                    </code>
                  </dd>
                </>
              )}
            </dl>
          </TechnicalDetails>
          {selectable && version.compilationId !== undefined ? (
            <button
              type="button"
              className="pos-button pos-button--subtle"
              aria-pressed={selected}
              onClick={onSelect}
            >
              <Msg id="pos.procedures.showDiagnostics" />
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** Said when nothing is left to do: the published version is the one runs start on. */
function InUse({ version }: { version: ProcedureVersionItem }): React.JSX.Element {
  const headingId = useId();
  return (
    <section className="pos-pcard" aria-labelledby={headingId} data-testid="version-in-use">
      <p className="pos-eyebrow pos-pcard__eyebrow">
        <Msg id="pos.procedures.inUse" />
      </p>
      <h2 id={headingId} className="pos-pcard__title pos-next__title">
        <Msg id="pos.procedures.version" values={{ version: version.semver }} />
      </h2>
      <p className="pos-next__hint">
        <Msg id="pos.procedures.inUse.body" values={{ version: version.semver }} />
      </p>
    </section>
  );
}

function VersionsBody({
  procedure,
  items,
}: {
  procedure: ProcedureView;
  items: readonly ProcedureVersionItem[];
}): React.JSX.Element {
  const t = useT();
  const headingId = useId();
  const [chosen, setChosen] = useState<PrefixedId<'cmp'> | undefined>(undefined);
  const next = items.find((item) => ACTIONABLE.has(item.state));
  const published = items.find((item) => item.state === 'PUBLISHED');
  const compiled = items.filter((item) => item.compilationId !== undefined);
  const shown = chosen ?? next?.compilationId ?? compiled[0]?.compilationId;
  const shownVersion = items.find((item) => item.compilationId === shown);
  return (
    <div className="pos-columns">
      <div>
        <section className="pos-pcard" aria-labelledby={headingId} data-testid="versions">
          <div className="pos-pcard__head">
            <h2 id={headingId} className="pos-pcard__title">
              <Msg id="pos.procedures.versions.title" />
            </h2>
          </div>
          <ol className="pos-vtl">
            {items.map((version) => (
              <VersionItem
                key={version.versionId}
                procedureKey={procedure.key}
                version={version}
                selected={version.compilationId !== undefined && version.compilationId === shown}
                selectable={compiled.length > 1}
                onSelect={() => {
                  setChosen(version.compilationId);
                }}
              />
            ))}
          </ol>
        </section>
        <VersionDiffPanel procedureId={procedure.id} items={items} />
      </div>
      <aside className="pos-rail" aria-label={t('pos.procedures.rail')}>
        {next === undefined ? (
          published === undefined ? null : (
            <InUse version={published} />
          )
        ) : (
          <VersionActions key={next.versionId} version={next} onChecked={setChosen} />
        )}
        {shown === undefined ? null : (
          <DiagnosticsPanel
            key={shown}
            compilationId={shown}
            headingLevel={2}
            card
            {...(shownVersion === undefined ? {} : { version: shownVersion.semver })}
          />
        )}
      </aside>
    </div>
  );
}

function Versions({ procedure }: { procedure: ProcedureView }): React.JSX.Element {
  const versions = usePosQuery('listProcedureVersions', { procedureId: procedure.id });
  return (
    <DataBoundary
      query={versions}
      target="resource"
      isEmpty={(ok) => ok.result.items.length === 0}
      headingLevel={2}
      empty={
        <EmptyState
          headingLevel={2}
          title={<Msg id="pos.procedures.versions.empty.title" />}
          description={<Msg id="pos.procedures.versions.empty" />}
        />
      }
    >
      {(ok) => <VersionsBody procedure={procedure} items={ok.result.items} />}
    </DataBoundary>
  );
}

function Header({
  title,
  procedure,
}: {
  title: PageTitle;
  procedure: ProcedureView | undefined;
}): React.JSX.Element {
  const t = useT();
  return (
    <header className="pos-pagehead" data-testid="procedure-header">
      <div className="pos-pagehead__main">
        <nav className="pos-crumbs" aria-label={t('pos.procedures.crumbs')}>
          <Link to={buildDeepLink('procedures', {})}>
            <Msg id="pos.route.procedures.title" />
          </Link>
        </nav>
        <div className="pos-pagehead__title">
          <h1 className="pos-page-title" tabIndex={-1}>
            {procedure === undefined ? (
              <Msg
                id={title.id}
                {...(title.values === undefined ? {} : { values: title.values })}
              />
            ) : (
              procedure.name
            )}
          </h1>
          {procedure === undefined ? null : procedure.latestPublishedSemver === null ? (
            <Lozenge tone="neutral">
              <Msg id="pos.procedures.notPublished" />
            </Lozenge>
          ) : (
            <Lozenge tone="done">{t('pos.status.procedureLifecycle.PUBLISHED')}</Lozenge>
          )}
        </div>
        {procedure === undefined ? null : (
          <ul className="pos-prochead__facts">
            {procedure.latestPublishedSemver === null ? null : (
              <li className="pos-prochead__version">
                <Msg
                  id="pos.procedures.version"
                  values={{ version: procedure.latestPublishedSemver }}
                />
              </li>
            )}
            <li>
              <PersonChip
                accountId={procedure.ownerAccountId}
                detail={<Msg id="pos.procedures.owner" />}
              />
            </li>
            <li>
              <span className="pos-prochead__label">
                <Msg id="pos.procedures.col.criticality" />
              </span>
              <span className="pos-prochead__value">
                <CriticalityLabel value={procedure.criticality} />
              </span>
            </li>
          </ul>
        )}
      </div>
    </header>
  );
}

function ProcedureDetail({
  procedureId,
  title,
}: {
  procedureId: PrefixedId<'prc'>;
  title: PageTitle;
}): React.JSX.Element {
  const procedure = usePosQuery('getProcedure', { procedureId });
  return (
    <>
      <Header title={title} procedure={procedure.data?.result} />
      <DataBoundary query={procedure} target="resource" headingLevel={2}>
        {(ok) => (
          <>
            <OpenDrafts procedureId={ok.result.id} />
            <Versions procedure={ok.result} />
          </>
        )}
      </DataBoundary>
    </>
  );
}

export function ProcedureDetailScreen({ link, title }: ScreenProps): React.JSX.Element {
  const procedureId =
    link.route === 'procedure' || link.route === 'procedureVersion'
      ? link.params.procedureId
      : undefined;
  return procedureId === undefined ? (
    <>
      <PageHeader title={title} />
      <NotAvailableState headingLevel={2} />
    </>
  ) : (
    <ProcedureDetail procedureId={procedureId} title={title} />
  );
}
