import { Lozenge, type StateTone } from '../../app/ui/Lozenge.js';
import { useId, useState } from 'react';
import type { SourceDiff, SourceView } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { changedAnchors, clauseLabel, diffCounts, entryAnchor } from './changes.js';
import { useAffectedVersions } from './useAffectedVersions.js';

/*
 * What changed on Confluence since the page was imported (S04 `refreshSource`,
 * `diffSourceSnapshots`; T04-016, T04-020): check the page's newest version as the signed-in user,
 * import it as a new snapshot, see which clauses were added, changed or removed, and which
 * procedure versions cite a changed clause. The diff is advisory: it says what changed on the
 * page, not whether the change matters.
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

const SNIPPET = 240;

function snippet(text: string): string {
  return text.length > SNIPPET ? `${text.slice(0, SNIPPET)}…` : text;
}

function Affected({ diff }: { diff: SourceDiff }): React.JSX.Element {
  const result = useAffectedVersions(changedAnchors(diff));
  const added = diffCounts(diff).added;
  return (
    <div className="pos-changes__affected" data-testid="affected-versions">
      <h4 className="pos-changes__heading">
        <Msg id="pos.sources.changes.affected.title" />
      </h4>
      {result.status === 'LOADING' ? (
        <p role="status">
          <Msg id="pos.sources.changes.affected.loading" />
        </p>
      ) : result.status === 'ERROR' ? (
        <p role="alert">
          <Msg id="pos.sources.changes.affected.error" />
        </p>
      ) : result.affected.length === 0 ? (
        <p>
          <Msg id="pos.sources.changes.affected.none" />
        </p>
      ) : (
        <ul className="pos-list">
          {result.affected.map(({ procedureName, version, anchors }) => (
            <li key={version.versionId}>
              <Msg
                id="pos.sources.changes.affected.item"
                values={{
                  procedure: procedureName,
                  version: version.semver,
                  state: version.state,
                  clauses: anchors.map(clauseLabel).join(', '),
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {added > 0 ? (
        <p className="pos-field__hint">
          <Msg id="pos.sources.changes.affected.added" values={{ count: added }} />
        </p>
      ) : null}
    </div>
  );
}

function Compare({
  fromId,
  toId,
}: {
  fromId: SourceView['snapshots'][number]['snapshotId'];
  toId: SourceView['snapshots'][number]['snapshotId'];
}): React.JSX.Element | null {
  const diffQuery = usePosQuery('diffSourceSnapshots', {
    fromSnapshotId: fromId,
    toSnapshotId: toId,
  });
  const before = usePosQuery('getSourceClauses', { snapshotId: fromId }, { page: { limit: 200 } });
  const after = usePosQuery('getSourceClauses', { snapshotId: toId }, { page: { limit: 200 } });
  const result = diffQuery.data?.result;
  if (diffQuery.isError) {
    return (
      <p role="alert">
        <Msg id="pos.sources.changes.diff.error" />
      </p>
    );
  }
  if (result === undefined) {
    return (
      <p role="status">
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
  return (
    <div data-testid="source-diff">
      <h3 className="pos-changes__heading">
        <Msg
          id="pos.sources.changes.diff.title"
          values={{ from: result.fromVersion, to: result.toVersion }}
        />
      </h3>
      <p role="status" className="pos-changes__summary">
        <Msg id="pos.sources.changes.diff.summary" values={counts} />
      </p>
      {result.entries.length === 0 ? (
        <p>
          <Msg id="pos.sources.changes.diff.none" />
        </p>
      ) : (
        <ul className="pos-list">
          {result.entries.map((entry) => {
            const anchor = entryAnchor(entry);
            const text = textOf.get(anchor);
            return (
              <li key={`${entry.kind}:${anchor}`} className="pos-change" data-kind={entry.kind}>
                <Lozenge tone={KIND_TONES[entry.kind] ?? 'neutral'}>
                  <Msg id={KIND_LABELS[entry.kind] ?? 'pos.sources.changes.kind.other'} />
                </Lozenge>{' '}
                <code className="pos-code">{clauseLabel(anchor)}</code>
                {text === undefined ? null : (
                  <span className="pos-change__text"> {snippet(text)}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Affected diff={result} />
    </div>
  );
}

export function SourceChanges({
  sourceId,
}: {
  sourceId: SourceView['sourceId'];
}): React.JSX.Element | null {
  const t = useT();
  const headingId = useId();
  const [checked, setChecked] = useState(false);
  const source = usePosQuery('getSource', { sourceId });
  const refresh = useCommand('refreshSource', {
    onSuccess: () => {
      setChecked(true);
    },
  });
  const view = source.data?.result;
  if (view === undefined || 'restricted' in view) return null;

  const imported = view.sync?.lastImportedVersion ?? view.latestImportedVersion;
  const latest = view.sync?.latestKnownVersion ?? imported;
  const newer = latest !== null && imported !== null && latest > imported;
  const snapshots = [...view.snapshots].sort((a, b) => b.sourceVersion - a.sourceVersion);
  const [to, from] = snapshots;

  const send = (mode: 'CHECK_ONLY' | 'CHECK_AND_IMPORT'): void => {
    if (refresh.submitting) return;
    setChecked(false);
    refresh.submit({ payload: { sourceId, mode } });
  };

  return (
    <section className="pos-changes" aria-labelledby={headingId}>
      <h3 id={headingId} className="pos-changes__heading">
        <Msg id="pos.sources.changes.title" />
      </h3>
      <p role="status" className="pos-changes__status" data-testid="source-sync">
        {imported === null ? null : newer ? (
          <>
            <Lozenge tone="turn">
              <Msg id="pos.sources.changes.pageChanged" />
            </Lozenge>{' '}
            <Msg id="pos.sources.changes.newer" values={{ latest: latest, imported }} />
          </>
        ) : checked ? (
          <>
            <Lozenge tone="done">
              <Msg id="pos.sources.changes.upToDateLozenge" />
            </Lozenge>{' '}
            <Msg id="pos.sources.changes.upToDate" values={{ version: imported }} />
          </>
        ) : (
          <Msg id="pos.sources.changes.notChecked" values={{ version: imported }} />
        )}
        {view.sync?.lastSuccessfulCheckAt === undefined ? null : (
          <>
            {' '}
            <Msg id="pos.sources.changes.checkedAt" />{' '}
            <PosTime instant={view.sync.lastSuccessfulCheckAt} />
          </>
        )}
      </p>
      <CommandFeedback command={refresh} headingLevel={4} />
      <div className="pos-form__actions">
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
        {newer ? (
          <button
            type="button"
            className="pos-button pos-button--primary"
            aria-disabled={refresh.submitting || undefined}
            onClick={() => {
              send('CHECK_AND_IMPORT');
            }}
          >
            <Msg id="pos.sources.changes.import" values={{ version: latest }} />
          </button>
        ) : null}
      </div>
      {to !== undefined && from !== undefined ? (
        <Compare fromId={from.snapshotId} toId={to.snapshotId} />
      ) : null}
    </section>
  );
}
