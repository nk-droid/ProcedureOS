import { Fragment } from 'react';
import type { EvidenceContent, PrefixedId, RequiredEvidenceItem } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { PersonChip } from '../../app/ui/Person.js';
import { PosTime } from '../../app/ui/PosTime.js';
import './evidence.css';
import { FindingRef, isIssueRef } from './FindingRef.js';

/*
 * What one evidence version says (`getEvidence`): the values as labelled rows, the scope they apply
 * to on one line, and what the last reviewer wrote. A reviewer reads this before accepting, and a
 * submitter reads why their evidence was refused.
 */

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
/** `REGISTRATION_CERTIFICATE`: a word of the contract, not something a person typed. */
const CONSTANT = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;

type ContractFields = NonNullable<RequiredEvidenceItem['contract']['fields']>;

type ValueProps = { readonly value: unknown; readonly option?: boolean };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function Value({ value, option = false }: ValueProps): React.ReactNode {
  const humanize = useHumanize();
  if (typeof value === 'string') {
    if (INSTANT.test(value)) return <PosTime instant={value} />;
    if (isIssueRef(value)) return <FindingRef reference={value} />;
    return option || CONSTANT.test(value) ? humanize(value) : value;
  }
  if (typeof value === 'boolean')
    return <Msg id={value ? 'pos.evidence.content.yes' : 'pos.evidence.content.no'} />;
  if (Array.isArray(value)) {
    const entries = value as readonly unknown[];
    return (
      <ul className={entries.some(isRecord) ? 'pos-submitted__blocks' : 'pos-submitted__list'}>
        {entries.map((entry, index) => (
          <li key={index}>
            <Value value={entry} />
          </li>
        ))}
      </ul>
    );
  }
  if (isRecord(value)) {
    return (
      <dl className="pos-dl">
        {Object.entries(value).map(([key, entry]) => (
          <Fragment key={key}>
            <dt>{humanize(key)}</dt>
            <dd>
              <Value value={entry} />
            </dd>
          </Fragment>
        ))}
      </dl>
    );
  }
  return value === null || value === undefined ? null : JSON.stringify(value);
}

/** The values in the contract's order, with the scope-bound ones apart. */
export function arrange(
  fields: Readonly<Record<string, unknown>>,
  known: ContractFields = [],
): { readonly values: readonly (readonly [string, unknown])[]; readonly scope: readonly string[] } {
  const isScope = (name: string): boolean =>
    known.some((field) => field.name === name && field.defaultSource === 'SCOPE');
  const rank = (name: string): number => {
    const index = known.findIndex((field) => field.name === name);
    return index === -1 ? known.length : index;
  };
  const entries = Object.entries(fields).toSorted(([a], [b]) => rank(a) - rank(b));
  return {
    values: entries.filter(([name]) => !isScope(name)),
    scope: entries
      .filter(([name]) => isScope(name))
      .map(([, value]) => (typeof value === 'string' ? value : JSON.stringify(value))),
  };
}

function Content({
  content,
  fields,
}: {
  content: EvidenceContent;
  fields: ContractFields | undefined;
}): React.JSX.Element {
  const humanize = useHumanize();
  const { values, scope } = arrange(content.fields ?? {}, fields);
  const isOption = (name: string): boolean =>
    fields?.find((field) => field.name === name)?.valueType === 'enum';
  return (
    <>
      <dl className="pos-dl pos-submitted" data-testid="evidence-content">
        {content.statement === undefined ? null : (
          <>
            <dt>
              <Msg id="pos.evidence.submit.statement" />
            </dt>
            <dd>{content.statement}</dd>
          </>
        )}
        {values.map(([name, value]) => (
          <Fragment key={name}>
            <dt>{humanize(name)}</dt>
            <dd>
              <Value value={value} option={isOption(name)} />
            </dd>
          </Fragment>
        ))}
        {scope.length === 0 ? null : (
          <>
            <dt>
              <Msg id="pos.evidence.content.scope" />
            </dt>
            <dd>
              <Value value={scope} />
            </dd>
          </>
        )}
      </dl>
      {content.review === undefined ? null : (
        <div className="pos-submitted__review" data-testid="evidence-review">
          <p className="pos-submitted__reviewer">
            <Msg
              id={
                content.review.acceptance === 'ACCEPTED'
                  ? 'pos.evidence.content.accepted'
                  : 'pos.evidence.content.rejected'
              }
            />{' '}
            {content.review.reviewerAccountId === undefined ? null : (
              <PersonChip accountId={content.review.reviewerAccountId} />
            )}{' '}
            <PosTime instant={content.review.assessedAt} />
          </p>
          {content.review.reason === undefined ? null : <p>{content.review.reason}</p>}
          {content.review.statement === undefined ? null : <p>{content.review.statement}</p>}
        </div>
      )}
    </>
  );
}

export function SubmittedContent({
  evidenceId,
  fields,
}: {
  evidenceId: PrefixedId<'evd'>;
  /** The contract's fields, when known: their order, and which ones the run's scope fills. */
  fields?: ContractFields | undefined;
}): React.JSX.Element {
  const evidence = usePosQuery('getEvidence', { evidenceId });
  return (
    <DataBoundary query={evidence} target="resource" headingLevel={5}>
      {(ok) =>
        ok.result.content === undefined ? null : (
          <Content content={ok.result.content} fields={fields} />
        )
      }
    </DataBoundary>
  );
}
