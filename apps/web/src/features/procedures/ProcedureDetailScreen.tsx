import { useId, useState } from 'react';
import type { PrefixedId, ProcedureView } from '@procedureos/contracts';
import { EmptyState, NotAvailableState } from '@procedureos/ui-kit';
import type { ProcedureVersionItem } from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Lozenge, type StateTone } from '../../app/ui/Lozenge.js';
import { PersonChip } from '../../app/ui/Person.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { SEP } from '../../app/ui/Sep.js';
import { DiagnosticsPanel } from './DiagnosticsPanel.js';
import { VersionActions } from './VersionActions.js';
import { VersionDiffPanel } from './VersionDiffPanel.js';

/*
 * Procedure detail (T17-017 thin): the versions with their state, the compile diagnostics of the
 * selected version, and the actions its state allows. Hashes sit under "Technical details". Two
 * published versions can be compared: what changed, by class, with the source clauses behind it.
 */

const STATE_TONES: Readonly<Record<ProcedureVersionItem['state'], StateTone>> = {
  DRAFT: 'neutral',
  IN_REVIEW: 'waiting',
  APPROVED: 'done',
  PUBLISHED: 'done',
  SUPERSEDED: 'neutral',
  SUSPENDED: 'turn',
  RETIRED: 'neutral',
};

function VersionCard({
  version,
  selected,
  onSelect,
  onChecked,
}: {
  version: ProcedureVersionItem;
  selected: boolean;
  onSelect: () => void;
  onChecked: (compilationId: PrefixedId<'cmp'>) => void;
}): React.JSX.Element {
  const headingId = useId();
  const t = useT();
  return (
    <li
      className="pos-card"
      aria-labelledby={headingId}
      data-version={version.semver}
      data-selected={selected}
    >
      <h3 id={headingId} className="pos-source__title">
        <Msg id="pos.procedures.version" values={{ version: version.semver }} />{' '}
        <Lozenge tone={STATE_TONES[version.state]}>
          {t(`pos.status.procedureLifecycle.${version.state}`)}
        </Lozenge>
      </h3>
      <p className="pos-source__meta">
        <PersonChip accountId={version.authorAccountId} />
        {version.publishedAt === undefined ? null : (
          <>
            {SEP}
            <Msg id="pos.procedures.publishedAt" />{' '}
            <PosTime instant={version.publishedAt} showZone />
          </>
        )}
        {version.approvals === undefined ? null : (
          <>
            {SEP}
            <Msg
              id="pos.procedures.approvals"
              values={{ counted: version.approvals.counted, required: version.approvals.required }}
            />
          </>
        )}
      </p>
      {version.releaseNotes === undefined ? null : <p>{version.releaseNotes}</p>}
      <TechnicalDetails>
        <dl className="pos-dl">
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
      {version.compilationId === undefined ? null : (
        <button
          type="button"
          className="pos-button pos-button--subtle"
          aria-pressed={selected}
          onClick={onSelect}
        >
          <Msg id="pos.procedures.showDiagnostics" values={{ version: version.semver }} />
        </button>
      )}
      <VersionActions version={version} onChecked={onChecked} />
    </li>
  );
}

function Versions({ procedure }: { procedure: ProcedureView }): React.JSX.Element {
  const headingId = useId();
  const versions = usePosQuery('listProcedureVersions', { procedureId: procedure.id });
  const [chosen, setChosen] = useState<PrefixedId<'cmp'> | undefined>(undefined);
  return (
    <section className="pos-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.procedures.versions.title" />
      </h2>
      <DataBoundary
        query={versions}
        target="resource"
        isEmpty={(ok) => ok.result.items.length === 0}
        headingLevel={3}
        empty={
          <EmptyState
            headingLevel={3}
            title={<Msg id="pos.procedures.versions.empty.title" />}
            description={<Msg id="pos.procedures.versions.empty" />}
          />
        }
      >
        {(ok) => {
          const items = ok.result.items;
          const shown =
            chosen ?? items.find((item) => item.compilationId !== undefined)?.compilationId;
          return (
            <>
              <ul className="pos-list">
                {items.map((version) => (
                  <VersionCard
                    key={version.versionId}
                    version={version}
                    selected={
                      version.compilationId !== undefined && version.compilationId === shown
                    }
                    onSelect={() => {
                      setChosen(version.compilationId);
                    }}
                    onChecked={setChosen}
                  />
                ))}
              </ul>
              {shown === undefined ? null : <DiagnosticsPanel key={shown} compilationId={shown} />}
              <VersionDiffPanel procedureId={procedure.id} items={items} />
            </>
          );
        }}
      </DataBoundary>
    </section>
  );
}

function ProcedureDetail({ procedureId }: { procedureId: PrefixedId<'prc'> }): React.JSX.Element {
  const procedure = usePosQuery('getProcedure', { procedureId });
  return (
    <DataBoundary query={procedure} target="resource" headingLevel={2}>
      {(ok) => (
        <>
          <h2 className="pos-section__title">{ok.result.name}</h2>
          <p className="pos-source__meta">
            <code className="pos-code">{ok.result.key}</code>
            {ok.result.latestPublishedSemver === null ? null : (
              <>
                {SEP}
                <Msg
                  id="pos.procedures.latestPublished"
                  values={{ version: ok.result.latestPublishedSemver }}
                />
              </>
            )}
          </p>
          <Versions procedure={ok.result} />
        </>
      )}
    </DataBoundary>
  );
}

export function ProcedureDetailScreen({ link, title }: ScreenProps): React.JSX.Element {
  const procedureId =
    link.route === 'procedure' || link.route === 'procedureVersion'
      ? link.params.procedureId
      : undefined;
  return (
    <>
      <PageHeader title={title} />
      {procedureId === undefined ? (
        <NotAvailableState headingLevel={2} />
      ) : (
        <ProcedureDetail procedureId={procedureId} />
      )}
    </>
  );
}
