import { useId, useState } from 'react';
import type { DiffClass, PrefixedId } from '@procedureos/contracts';
import type {
  ProcedureVersionDiffChange,
  ProcedureVersionItem,
} from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge, type StateTone } from '../../app/ui/Lozenge.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';

/*
 * What changed between two published versions (Tier 1b, S06 semantic diff through S09's
 * `getProcedureVersionDiff`): the material changes grouped by class, each with where it sits and
 * the source clauses it traces to on both sides. Changes that do not affect how the procedure
 * runs (wording, labels) are kept behind a disclosure so they cannot be mistaken for the change.
 */

/** Versions that hold a signed artifact; only those can be compared. */
const COMPARABLE: ReadonlySet<ProcedureVersionItem['state']> = new Set([
  'PUBLISHED',
  'SUPERSEDED',
  'SUSPENDED',
  'RETIRED',
]);

export const comparableVersions = (
  items: readonly ProcedureVersionItem[],
): readonly ProcedureVersionItem[] => items.filter((item) => COMPARABLE.has(item.state));

const CLASS_LABELS: Readonly<Record<DiffClass, MessageId>> = {
  ACTION_CHANGED: 'pos.procedures.diff.class.actionChanged',
  APPROVAL_POLICY_CHANGED: 'pos.procedures.diff.class.approvalPolicyChanged',
  ASSIGNMENT_CHANGED: 'pos.procedures.diff.class.assignmentChanged',
  COMPLETION_CHANGED: 'pos.procedures.diff.class.completionChanged',
  CONDITION_CHANGED: 'pos.procedures.diff.class.conditionChanged',
  CONTEXT_CONTRACT_CHANGED: 'pos.procedures.diff.class.contextContractChanged',
  DEPENDENCY_CHANGED: 'pos.procedures.diff.class.dependencyChanged',
  DISPLAY_ONLY: 'pos.procedures.diff.class.displayOnly',
  DISPOSITION_POLICY_CHANGED: 'pos.procedures.diff.class.dispositionPolicyChanged',
  EFFECTIVITY_CHANGED: 'pos.procedures.diff.class.effectivityChanged',
  EVIDENCE_CHANGED: 'pos.procedures.diff.class.evidenceChanged',
  EXCEPTION_PATH_CHANGED: 'pos.procedures.diff.class.exceptionPathChanged',
  IO_SCHEMA_CHANGED: 'pos.procedures.diff.class.ioSchemaChanged',
  NODE_ADDED: 'pos.procedures.diff.class.nodeAdded',
  NODE_REMOVED: 'pos.procedures.diff.class.nodeRemoved',
  OBLIGATION_CHANGED: 'pos.procedures.diff.class.obligationChanged',
  RULE_CHANGED: 'pos.procedures.diff.class.ruleChanged',
  SCOPE_CHANGED: 'pos.procedures.diff.class.scopeChanged',
};

function Clauses({ anchors }: { anchors: readonly string[] }): React.JSX.Element {
  return anchors.length === 0 ? (
    <Msg id="pos.procedures.diff.noClauses" />
  ) : (
    <>
      {anchors.map((anchor, index) => (
        <span key={anchor}>
          {index === 0 ? '' : ', '}
          <code className="pos-code">{anchor}</code>
        </span>
      ))}
    </>
  );
}

type ChangeKind = 'added' | 'changed' | 'removed';

const kindOf = (diffClass: DiffClass): ChangeKind =>
  diffClass === 'NODE_ADDED' ? 'added' : diffClass === 'NODE_REMOVED' ? 'removed' : 'changed';

const KIND_TONE: Readonly<Record<ChangeKind, StateTone>> = {
  added: 'done',
  changed: 'turn',
  removed: 'refused',
};

const KIND_LABELS: Readonly<Record<ChangeKind, MessageId>> = {
  added: 'pos.procedures.diff.kind.added',
  changed: 'pos.procedures.diff.kind.changed',
  removed: 'pos.procedures.diff.kind.removed',
};

function ChangeItem({ change }: { change: ProcedureVersionDiffChange }): React.JSX.Element {
  const humanize = useHumanize();
  const kind = kindOf(change.class);
  return (
    <li data-change={change.id} data-class={change.class} data-kind={kind}>
      <p>
        <Lozenge tone={KIND_TONE[kind]}>
          <Msg id={KIND_LABELS[kind]} />
        </Lozenge>{' '}
        <strong>{humanize(change.subject.id)}</strong>
      </p>
      <p className="pos-help">{change.detail}</p>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.procedures.diff.clausesBefore" />
        </dt>
        <dd data-testid="clauses-before">
          <Clauses anchors={change.provenance.from} />
        </dd>
        <dt>
          <Msg id="pos.procedures.diff.clausesAfter" />
        </dt>
        <dd data-testid="clauses-after">
          <Clauses anchors={change.provenance.to} />
        </dd>
      </dl>
      <TechnicalDetails testId="change-technical">
        <dl className="pos-dl">
          <dt>
            <Msg id="pos.procedures.diff.location" />
          </dt>
          <dd>
            <code className="pos-code">{change.path}</code>
          </dd>
        </dl>
      </TechnicalDetails>
    </li>
  );
}

function groupByClass(
  changes: readonly ProcedureVersionDiffChange[],
): readonly (readonly [DiffClass, readonly ProcedureVersionDiffChange[]])[] {
  const groups = new Map<DiffClass, ProcedureVersionDiffChange[]>();
  for (const change of changes) {
    groups.set(change.class, [...(groups.get(change.class) ?? []), change]);
  }
  return [...groups.entries()];
}

function ChangeGroups({
  changes,
}: {
  changes: readonly ProcedureVersionDiffChange[];
}): React.JSX.Element {
  return (
    <>
      {groupByClass(changes).map(([diffClass, group]) => (
        <section key={diffClass} data-class-group={diffClass} className="pos-card">
          <h4 className="pos-source__title">
            <Msg id={CLASS_LABELS[diffClass]} />{' '}
            <Msg id="pos.procedures.diff.count" values={{ count: group.length }} />
          </h4>
          <ul className="pos-list">
            {group.map((change) => (
              <ChangeItem key={change.id} change={change} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function Diff({
  procedureId,
  from,
  to,
}: {
  procedureId: PrefixedId<'prc'>;
  from: ProcedureVersionItem;
  to: ProcedureVersionItem;
}): React.JSX.Element {
  const diff = usePosQuery('getProcedureVersionDiff', {
    procedureId,
    fromVersionId: from.versionId,
    toVersionId: to.versionId,
  });
  return (
    <DataBoundary query={diff} target="resource" headingLevel={4}>
      {(ok) => {
        const material = ok.result.changes.filter((change) => change.material);
        const other = ok.result.changes.filter((change) => !change.material);
        return (
          <>
            <p className="pos-help" data-testid="diff-counts">
              {(['added', 'changed', 'removed'] as const).map((kind) => {
                const count = material.filter((c) => kindOf(c.class) === kind).length;
                return count === 0 ? null : (
                  <Lozenge key={kind} tone={KIND_TONE[kind]}>
                    <Msg id={KIND_LABELS[kind]} /> {count}
                  </Lozenge>
                );
              })}
            </p>
            <p role="status" data-testid="diff-summary">
              <Msg
                id="pos.procedures.diff.summary"
                values={{ from: from.semver, to: to.semver, material: material.length }}
              />
            </p>
            {ok.result.identical ? (
              <p data-testid="diff-identical">
                <Msg id="pos.procedures.diff.identical" />
              </p>
            ) : null}
            <p className="pos-help" data-testid="diff-pinned">
              <Msg id="pos.procedures.diff.pinned" values={{ from: from.semver }} />
            </p>
            <ChangeGroups changes={material} />
            {other.length === 0 ? null : (
              <details data-testid="diff-non-material">
                <summary>
                  <Msg id="pos.procedures.diff.nonMaterial" values={{ count: other.length }} />
                </summary>
                <ChangeGroups changes={other} />
              </details>
            )}
          </>
        );
      }}
    </DataBoundary>
  );
}

function VersionSelect({
  label,
  value,
  versions,
  onChange,
}: {
  label: MessageId;
  value: string;
  versions: readonly ProcedureVersionItem[];
  onChange: (versionId: string) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="pos-field">
      <label className="pos-field__label" htmlFor={id}>
        <Msg id={label} />
      </label>
      <select
        id={id}
        className="pos-input"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        {versions.map((version) => (
          <option key={version.versionId} value={version.versionId}>
            {version.semver}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The newest published version against the one before it; the reader may pick any two. */
export function VersionDiffPanel({
  procedureId,
  items,
}: {
  procedureId: PrefixedId<'prc'>;
  items: readonly ProcedureVersionItem[];
}): React.JSX.Element {
  const headingId = useId();
  const t = useT();
  const comparable = comparableVersions(items);
  const [chosen, setChosen] = useState<{ from?: string; to?: string }>({});
  const to = comparable.find((v) => v.versionId === chosen.to) ?? comparable[0];
  const from =
    comparable.find((v) => v.versionId === chosen.from && v.versionId !== to?.versionId) ??
    comparable.find((v) => v.versionId !== to?.versionId);
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="version-diff">
      <h3 id={headingId} className="pos-section__title">
        <Msg id="pos.procedures.diff.title" />
      </h3>
      {to === undefined || from === undefined ? (
        <p>{t('pos.procedures.diff.needTwo')}</p>
      ) : (
        <>
          <VersionSelect
            label="pos.procedures.diff.from"
            value={from.versionId}
            versions={comparable}
            onChange={(versionId) => {
              setChosen({ ...chosen, from: versionId });
            }}
          />
          <VersionSelect
            label="pos.procedures.diff.to"
            value={to.versionId}
            versions={comparable}
            onChange={(versionId) => {
              setChosen({ ...chosen, to: versionId });
            }}
          />
          <Diff
            key={`${from.versionId}:${to.versionId}`}
            procedureId={procedureId}
            from={from}
            to={to}
          />
        </>
      )}
    </section>
  );
}
