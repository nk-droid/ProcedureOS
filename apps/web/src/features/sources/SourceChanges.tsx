import { useId, useState } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { SourceDiff, SourceSummary, SourceView } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Lozenge, type StateTone } from '../../app/ui/Lozenge.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { changedAnchors, clauseLabel, diffCounts, entryAnchor } from './changes.js';
import { useAffectedVersions } from './useAffectedVersions.js';
import './sources.css';

/*
 * One imported source as a card, with what changed on Confluence since it was imported
 * (S04 `refreshSource`, `diffSourceSnapshots`; T04-016, T04-020): check the page's newest version
 * as the signed-in user, import it as a new snapshot, see which clauses were added, changed or
 * removed, and which procedure versions cite a changed clause. The diff is advisory: it says what
 * changed on the page, not whether the change matters.
 */

const KIND_TONES: Readonly<Record<string, StateTone>> = {
  ADDED: 'done',
  MODIFIED: 'turn',
  MODIFIED_MOVED: 'turn',
  REMOVED: 'refused',
};

const KIND_LABELS: Readonly<Record<string, MessageId>> = {
  ADDED: 'pos.sources.changes.kind.added',
  MODIFIED: 'pos.sources.changes.kind.changed',
  MODIFIED_MOVED: 'pos.sources.changes.kind.changed',
  EDITORIAL: 'pos.sources.changes.kind.formatOnly',
  REMOVED: 'pos.sources.changes.kind.removed',
  MOVED: 'pos.sources.changes.kind.moved',
};

const STATE_TONES: Readonly<Record<string, StateTone>> = {
  IN_REVIEW: 'waiting',
  APPROVED: 'turn',
  PUBLISHED: 'done',
};

/** A clause's heading line and body; the heading's own clause ID is left out (it is shown). */
export function splitClause(label: string, text: string): { title: string; body: string } {
  const newline = text.indexOf('\n');
  if (newline < 0) return { title: '', body: text };
  const first = text.slice(0, newline).trim();
  const title = first.startsWith(label) ? first.slice(label.length).trim() : first;
  return { title, body: text.slice(newline + 1).trim() };
}

function Affected({
  diff,
  newest,
}: {
  diff: SourceDiff;
  newest: SourceView['snapshots'][number];
}): React.JSX.Element {
  const t = useT();
  const result = useAffectedVersions(changedAnchors(diff), newest);
  const uncovered =
    result.status === 'READY'
      ? diff.entries.filter(
          ({ kind, toAnchor }) =>
            kind === 'ADDED' && toAnchor !== undefined && !result.cited.has(toAnchor),
        ).length
      : 0;
  return (
    <div className="pos-affected" data-testid="affected-versions">
      <h4 className="pos-affected__title">
        <Msg id="pos.sources.changes.affected.title" />
      </h4>
      {result.status === 'LOADING' ? (
        <p role="status" className="pos-affected__note">
          <Msg id="pos.sources.changes.affected.loading" />
        </p>
      ) : result.status === 'ERROR' ? (
        <p role="alert" className="pos-affected__note">
          <Msg id="pos.sources.changes.affected.error" />
        </p>
      ) : result.affected.length === 0 ? (
        <p className="pos-affected__note">
          <Msg id="pos.sources.changes.affected.none" />
        </p>
      ) : (
        <ul className="pos-affected__list">
          {result.affected.map(({ procedureId, procedureName, version, anchors }) => (
            <li
              key={version.versionId}
              className="pos-affected__item"
              data-version={version.semver}
            >
              <Link to={buildDeepLink('procedure', { procedureId })} className="pos-affected__name">
                {procedureName}
              </Link>
              <span className="pos-affected__version">
                <Msg
                  id="pos.sources.changes.affected.version"
                  values={{ version: version.semver }}
                />
              </span>
              <Lozenge tone={STATE_TONES[version.state] ?? 'neutral'}>
                {t(`pos.status.procedureLifecycle.${version.state}`)}
              </Lozenge>
              <span className="pos-affected__cites" data-testid="affected-clauses">
                <Msg id="pos.sources.changes.affected.cites" />
                {anchors.map((anchor) => (
                  <code key={anchor} className="pos-chipcode">
                    {clauseLabel(anchor)}
                  </code>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {uncovered > 0 ? (
        <p className="pos-affected__note">
          <Msg id="pos.sources.changes.affected.added" values={{ count: uncovered }} />
        </p>
      ) : null}
    </div>
  );
}

function Compare({
  fromId,
  newest,
}: {
  fromId: SourceView['snapshots'][number]['snapshotId'];
  newest: SourceView['snapshots'][number];
}): React.JSX.Element | null {
  const toId = newest.snapshotId;
  const diffQuery = usePosQuery('diffSourceSnapshots', {
    fromSnapshotId: fromId,
    toSnapshotId: toId,
  });
  const before = usePosQuery('getSourceClauses', { snapshotId: fromId }, { page: { limit: 200 } });
  const after = usePosQuery('getSourceClauses', { snapshotId: toId }, { page: { limit: 200 } });
  const result = diffQuery.data?.result;
  if (diffQuery.isError) {
    return (
      <p role="alert" className="pos-sdiff">
        <Msg id="pos.sources.changes.diff.error" />
      </p>
    );
  }
  if (result === undefined) {
    return (
      <p role="status" className="pos-sdiff">
        <Msg id="pos.sources.changes.diff.loading" />
      </p>
    );
  }
  if ('restricted' in result) return null;

  const textOf = new Map<string, string>();
  for (const item of [...(before.data?.result.items ?? []), ...(after.data?.result.items ?? [])]) {
    if (!('restricted' in item)) textOf.set(item.anchor, item.text);
  }
  const counts = diffCounts(result);
  const shown = [
    ['ADDED', counts.added],
    ['MODIFIED', counts.changed],
    ['EDITORIAL', counts.formatOnly],
    ['REMOVED', counts.removed],
  ] as const;
  return (
    <div className="pos-sdiff" data-testid="source-diff">
      <h3 className="pos-sdiff__title">
        <Msg
          id="pos.sources.changes.diff.title"
          values={{ from: result.fromVersion, to: result.toVersion }}
        />
      </h3>
      <p role="status" className="pos-sdiff__counts" data-testid="source-diff-counts">
        {shown.map(([kind, count]) =>
          count === 0 ? null : (
            <Lozenge key={kind} tone={KIND_TONES[kind] ?? 'neutral'}>
              <Msg id={KIND_LABELS[kind] ?? 'pos.sources.changes.kind.other'} /> {count}
            </Lozenge>
          ),
        )}
        <span className="pos-sdiff__unchanged">
          <Msg id="pos.sources.changes.unchanged" values={{ count: counts.unchanged }} />
        </span>
      </p>
      {result.entries.length === 0 ? (
        <p className="pos-affected__note">
          <Msg id="pos.sources.changes.diff.none" />
        </p>
      ) : (
        <ul className="pos-sdiff__entries">
          {result.entries.map((entry) => {
            const anchor = entryAnchor(entry);
            const label = clauseLabel(anchor);
            const text = textOf.get(anchor);
            const parts = text === undefined ? undefined : splitClause(label, text);
            return (
              <li
                key={`${entry.kind}:${anchor}`}
                className="pos-sdiff__entry"
                data-kind={entry.kind}
              >
                <Lozenge tone={KIND_TONES[entry.kind] ?? 'neutral'}>
                  <Msg id={KIND_LABELS[entry.kind] ?? 'pos.sources.changes.kind.other'} />
                </Lozenge>
                <span className="pos-clause-id">{label}</span>
                <span className="pos-sdiff__text" title={text}>
                  {parts === undefined ? null : (
                    <>
                      {parts.title === '' ? null : <strong>{parts.title}</strong>}
                      {parts.title === '' || parts.body === '' ? null : ' '}
                      {parts.body}
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Affected diff={result} newest={newest} />
    </div>
  );
}

function SyncLine({
  view,
  checked,
  busy,
  onImport,
}: {
  view: SourceView;
  checked: boolean;
  busy: boolean;
  onImport: () => void;
}): React.JSX.Element | null {
  const imported = view.sync?.lastImportedVersion ?? view.latestImportedVersion;
  const latest = view.sync?.latestKnownVersion ?? imported;
  if (imported === null) return null;
  const newer = latest !== null && latest > imported;
  return (
    <p role="status" className="pos-srccard__sync" data-testid="source-sync" data-newer={newer}>
      {newer ? (
        <>
          <Lozenge tone="turn">
            <Msg id="pos.sources.changes.pageChanged" />
          </Lozenge>
          <span>
            <Msg id="pos.sources.changes.newer" values={{ latest, imported }} />
          </span>
          <button
            type="button"
            className="pos-button pos-button--primary"
            aria-disabled={busy || undefined}
            onClick={onImport}
          >
            <Msg id="pos.sources.changes.import" values={{ version: latest }} />
          </button>
        </>
      ) : checked ? (
        <>
          <Lozenge tone="done">
            <Msg id="pos.sources.changes.upToDateLozenge" />
          </Lozenge>
          <span>
            <Msg id="pos.sources.changes.upToDate" values={{ version: imported }} />
          </span>
        </>
      ) : (
        <span>
          <Msg id="pos.sources.changes.notChecked" values={{ version: imported }} />
        </span>
      )}
    </p>
  );
}

export function SourceCard({ source }: { source: SourceSummary }): React.JSX.Element {
  const t = useT();
  const headingId = useId();
  const [checked, setChecked] = useState(false);
  const detail = usePosQuery('getSource', { sourceId: source.sourceId });
  const refresh = useCommand('refreshSource', {
    onSuccess: () => {
      setChecked(true);
    },
  });
  const loaded = detail.data?.result;
  const view = loaded === undefined || 'restricted' in loaded ? undefined : loaded;
  const version = view?.latestImportedVersion ?? source.latestImportedVersion;
  const snapshots = [...(view?.snapshots ?? [])].sort((a, b) => b.sourceVersion - a.sourceVersion);
  const [to, from] = snapshots;
  const lastChecked = view?.sync?.lastSuccessfulCheckAt;

  const send = (mode: 'CHECK_ONLY' | 'CHECK_AND_IMPORT'): void => {
    if (refresh.submitting) return;
    setChecked(false);
    refresh.submit({ payload: { sourceId: source.sourceId, mode } });
  };

  return (
    <li className="pos-scard" aria-labelledby={headingId} data-source={source.sourceId}>
      <div className="pos-srccard__head">
        <div className="pos-srccard__titles">
          <h3 id={headingId} className="pos-srccard__title">
            <Link to={buildDeepLink('source', { sourceId: source.sourceId })}>
              {source.title ?? source.externalId}
            </Link>
          </h3>
          <ul className="pos-srccard__facts">
            {version === null ? null : (
              <li>
                <Lozenge tone="neutral">
                  <Msg id="pos.sources.pageVersion" values={{ version }} />
                </Lozenge>
              </li>
            )}
            {to === undefined ? null : (
              <li>
                <Msg id="pos.sources.clauseCount" values={{ count: to.clauseCount }} />
              </li>
            )}
            <li>
              {lastChecked === undefined ? (
                <>
                  <Msg id="pos.sources.updated" /> <PosTime instant={source.updatedAt} />
                </>
              ) : (
                <>
                  <Msg id="pos.sources.changes.checkedAt" /> <PosTime instant={lastChecked} />
                </>
              )}
            </li>
          </ul>
        </div>
        {view === undefined ? null : (
          <div className="pos-srccard__actions">
            <button
              type="button"
              className="pos-button"
              aria-label={t('pos.sources.changes.check')}
              aria-disabled={refresh.submitting || undefined}
              onClick={() => {
                send('CHECK_ONLY');
              }}
            >
              <Msg id="pos.sources.changes.check" />
            </button>
          </div>
        )}
      </div>
      {view === undefined ? null : (
        <SyncLine
          view={view}
          checked={checked}
          busy={refresh.submitting}
          onImport={() => {
            send('CHECK_AND_IMPORT');
          }}
        />
      )}
      <div className="pos-srccard__feedback">
        <CommandFeedback command={refresh} headingLevel={4} />
      </div>
      {to !== undefined && from !== undefined ? (
        <Compare fromId={from.snapshotId} newest={to} />
      ) : null}
    </li>
  );
}
