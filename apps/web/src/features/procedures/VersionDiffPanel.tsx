import { Fragment, useId, useState } from 'react';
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
import './procedures.css';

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

/** A clause as people know it: its explicit ID (`id:SQ-4.5` → `SQ-4.5`), else its anchor. */
const clauseLabel = (anchor: string): string =>
  anchor.startsWith('id:') ? anchor.slice(3) : anchor;

function Clauses({ anchors }: { anchors: readonly string[] }): React.JSX.Element {
  return anchors.length === 0 ? (
    <span className="pos-diff__none">
      <Msg id="pos.procedures.diff.noClauses" />
    </span>
  ) : (
    <>
      {anchors.map((anchor) => (
        <code key={anchor} className="pos-clausechip" title={anchor}>
          {clauseLabel(anchor)}
        </code>
      ))}
    </>
  );
}

/** Between the clauses a change traced to before and after. */
const ARROW = '\u2192';

type ChangeKind = 'added' | 'changed' | 'removed';

/** The compiler's generic change codes; the lozenge already says them. */
const CHANGE_CODES: ReadonlySet<string> = new Set(['ADDED', 'REMOVED', 'MODIFIED']);

const kindOf = (change: ProcedureVersionDiffChange): ChangeKind => {
  if (change.class === 'NODE_ADDED' || change.detail === 'ADDED') return 'added';
  if (change.class === 'NODE_REMOVED' || change.detail === 'REMOVED') return 'removed';
  return 'changed';
};

/** A subject people can read: list items are numbered under their kind, transitions keep their ID. */
function subjectLabel(
  subject: ProcedureVersionDiffChange['subject'],
  humanize: (key: string) => string,
): string {
  const id = subject.id.trim();
  if (/^\d+$/.test(id)) return `${humanize(subject.kind)} ${String(Number(id) + 1)}`;
  if (/^t\d+$/i.test(id)) return `${humanize(subject.kind)} ${id.toUpperCase()}`;
  // A package or contract reference ("vendor.area.name@1.1.0"): its name and version, not "0".
  const ref = /^(.+?)@([^@\s]+)$/.exec(id);
  if (ref !== null) return `${humanize(lastPart(ref[1] ?? id))} ${ref[2] ?? ''}`.trim();
  // Display-only ids carry their kind as a prefix ("node:collectSupplierIdentity", "field:/a/b").
  const prefixed = /^[a-z]+:(.+)$/i.exec(id);
  if (prefixed !== null) return humanize(lastPart(prefixed[1] ?? id));
  return humanize(lastPart(id));
}

/** The last name in a dotted, slashed or kind-prefixed reference ("node:evidence:faiReport"). */
function lastPart(ref: string): string {
  return (
    ref
      .split(/[./:]/)
      .filter((part) => part !== '')
      .at(-1) ?? ref
  );
}

/** The detail line, or nothing when it only repeats the lozenge or the subject. */
function detailText(
  detail: string,
  title: string,
  humanize: (key: string) => string,
): string | undefined {
  if (detail.trim() === '' || CHANGE_CODES.has(detail)) return undefined;
  if (!/^[A-Z0-9_]+$/.test(detail)) return detail;
  const words = humanize(detail);
  return words.toLowerCase() === title.toLowerCase() ? undefined : words;
}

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
  const t = useT();
  const kind = kindOf(change);
  const title = subjectLabel(change.subject, humanize);
  const detail = detailText(change.detail, title, humanize);
  const traced = change.provenance.from.length > 0 || change.provenance.to.length > 0;
  return (
    <li
      className="pos-diff__change"
      data-change={change.id}
      data-class={change.class}
      data-kind={kind}
    >
      <p className="pos-diff__subject">
        <Lozenge tone={KIND_TONE[kind]}>
          <Msg id={KIND_LABELS[kind]} />
        </Lozenge>
        <strong>{title}</strong>
      </p>
      {detail === undefined ? null : <p className="pos-diff__detail">{detail}</p>}
      {traced ? (
        <p className="pos-diff__clauses">
          <span className="pos-diff__clauses-label">
            <Msg id="pos.procedures.diff.clauses" />
          </span>
          <span className="pos-diff__side" data-testid="clauses-before">
            <Clauses anchors={change.provenance.from} />
          </span>
          <span
            className="pos-diff__arrow"
            role="img"
            aria-label={t('pos.procedures.diff.becomes')}
          >
            {ARROW}
          </span>
          <span className="pos-diff__side" data-testid="clauses-after">
            <Clauses anchors={change.provenance.to} />
          </span>
        </p>
      ) : null}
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
    <div className="pos-diff__groups">
      {groupByClass(changes).map(([diffClass, group]) => (
        <section key={diffClass} data-class-group={diffClass} className="pos-diff__group">
          <h3 className="pos-diff__group-title">
            <Msg id={CLASS_LABELS[diffClass]} />
            <span className="pos-diff__count">
              <Msg id="pos.procedures.diff.count" values={{ count: group.length }} />
            </span>
          </h3>
          <ul className="pos-diff__changes">
            {group.map((change) => (
              <ChangeItem key={change.id} change={change} />
            ))}
          </ul>
        </section>
      ))}
    </div>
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
  const humanize = useHumanize();
  const diff = usePosQuery('getProcedureVersionDiff', {
    procedureId,
    fromVersionId: from.versionId,
    toVersionId: to.versionId,
  });
  return (
    <DataBoundary query={diff} target="resource" headingLevel={3}>
      {(ok) => {
        const material = ok.result.changes.filter((change) => change.material);
        const other = ok.result.changes.filter((change) => !change.material);
        return (
          <>
            <p className="pos-diff__summary">
              <span role="status" data-testid="diff-summary">
                <Msg
                  id="pos.procedures.diff.summary"
                  values={{ from: from.semver, to: to.semver, material: material.length }}
                />
              </span>
              <span className="pos-diff__counts" data-testid="diff-counts">
                {(['added', 'changed', 'removed'] as const).map((kind) => {
                  const count = material.filter((c) => kindOf(c) === kind).length;
                  return count === 0 ? null : (
                    <Lozenge key={kind} tone={KIND_TONE[kind]}>
                      <Msg id={KIND_LABELS[kind]} /> {count}
                    </Lozenge>
                  );
                })}
              </span>
            </p>
            {ok.result.identical ? (
              <p className="pos-diff__pinned" data-testid="diff-identical">
                <Msg id="pos.procedures.diff.identical" />
              </p>
            ) : null}
            <p className="pos-diff__pinned" data-testid="diff-pinned">
              <Msg id="pos.procedures.diff.pinned" values={{ from: from.semver }} />
            </p>
            <ChangeGroups changes={material} />
            {other.length === 0 ? null : (
              <details className="pos-details pos-diff__rest" data-testid="diff-non-material">
                <summary>
                  <Msg id="pos.procedures.diff.nonMaterial" values={{ count: other.length }} />
                </summary>
                <ChangeGroups changes={other} />
              </details>
            )}
            <TechnicalDetails testId="diff-technical">
              <dl className="pos-dl">
                {ok.result.changes.map((change) => (
                  <Fragment key={change.id}>
                    <dt>{humanize(change.subject.id)}</dt>
                    <dd>
                      <code className="pos-code">{change.path}</code>
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </TechnicalDetails>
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
    <>
      <label htmlFor={id}>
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
    </>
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
  const comparable = comparableVersions(items);
  const [chosen, setChosen] = useState<{ from?: string; to?: string }>({});
  const to = comparable.find((v) => v.versionId === chosen.to) ?? comparable[0];
  const from =
    comparable.find((v) => v.versionId === chosen.from && v.versionId !== to?.versionId) ??
    comparable.find((v) => v.versionId !== to?.versionId);
  const ready = to !== undefined && from !== undefined;
  return (
    <section className="pos-pcard" aria-labelledby={headingId} data-testid="version-diff">
      <div className="pos-pcard__head">
        <h2 id={headingId} className="pos-pcard__title">
          <Msg id="pos.procedures.diff.title" />
        </h2>
        {ready ? (
          <div className="pos-diff__pick">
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
          </div>
        ) : null}
      </div>
      {ready ? (
        <Diff
          key={`${from.versionId}:${to.versionId}`}
          procedureId={procedureId}
          from={from}
          to={to}
        />
      ) : (
        <p className="pos-diff__empty">
          <Msg id="pos.procedures.diff.needTwo" />
        </p>
      )}
    </section>
  );
}
