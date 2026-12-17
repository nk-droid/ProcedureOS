import { useId } from 'react';
import type {
  ExecutionView,
  QualificationPrincipalRef,
  RecordQualificationDecisionResult,
} from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { useAccountName } from '../../app/ui/useAccountName.js';
import { ScopeChip } from '../issue-panel/ScopeChip.js';
import { scopeValues } from '../issue-panel/scope.js';

/*
 * The recorded qualification decision (T17-028 thin, S23-AC-012, Gate N): the disposition in words
 * and in the warning tone (never a plain or green "qualified" for a restricted record), its scope,
 * validity and expiry, every restriction, the ongoing conditions with owner and due date, and the
 * authority label the server generated: an internal ProcedureOS record, no external system changed.
 */

const KIND_LABELS: Readonly<Record<string, MessageId>> = {
  PERMITTED_USE: 'pos.qualdecision.kind.permittedUse',
  RECEIVING_INSPECTION_REQUIRED: 'pos.qualdecision.kind.receivingInspectionRequired',
  NAMED_QUALITY_OWNER: 'pos.qualdecision.kind.namedQualityOwner',
  QUANTITY_LIMIT: 'pos.qualdecision.kind.quantityLimit',
  LOT_LIMIT: 'pos.qualdecision.kind.lotLimit',
  EFFECTIVENESS_FOLLOW_UP: 'pos.qualdecision.kind.effectivenessFollowUp',
  CUSTOM_TYPED: 'pos.qualdecision.kind.customTyped',
};

function AccountName({ accountId }: { accountId: string }): React.JSX.Element {
  return <>{useAccountName(accountId)}</>;
}

function Owner({ owner }: { owner: QualificationPrincipalRef }): React.JSX.Element {
  return owner.type === 'USER' ? (
    <AccountName accountId={owner.accountId} />
  ) : (
    <Msg id="pos.qualdecision.owner.system" values={{ job: owner.jobKey }} />
  );
}

function Restrictions({
  items,
  testId,
}: {
  items: RecordQualificationDecisionResult['restrictions'];
  testId: string;
}): React.JSX.Element {
  return (
    <ul className="pos-list" data-testid={testId}>
      {items.map((item) => (
        <li key={item.id} className="pos-card" data-kind={item.kind}>
          <strong>
            <Msg id={KIND_LABELS[item.kind] ?? 'pos.qualdecision.kind.customTyped'} />
          </strong>
          <dl className="pos-dl">
            <dt>
              <Msg id="pos.qualdecision.owner" />
            </dt>
            <dd>
              <Owner owner={item.owner} />
            </dd>
            {item.dueAt === undefined ? null : (
              <>
                <dt>
                  <Msg id="pos.qualdecision.due" />
                </dt>
                <dd>
                  <PosTime instant={item.dueAt} showZone />
                </dd>
              </>
            )}
            <dt>
              <Msg id="pos.qualdecision.restrictionUntil" />
            </dt>
            <dd>
              <PosTime instant={item.validUntil} showZone />
            </dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

export function QualificationRecord({
  record,
  run,
}: {
  record: RecordQualificationDecisionResult;
  run: ExecutionView;
}): React.JSX.Element {
  const headingId = useId();
  const dimensions = scopeValues(run.scopeDimensions);
  const restrictions = record.restrictions.filter((item) => !item.isCondition);
  const conditions = record.restrictions.filter((item) => item.isCondition);
  const restricted = record.disposition === 'QUALIFIED_WITH_RESTRICTIONS';
  return (
    <section
      className="pos-section"
      aria-labelledby={headingId}
      data-testid="qualification-record"
      data-disposition={record.disposition}
    >
      <h3 id={headingId} className="pos-section__title">
        <Msg id="pos.qualdecision.record.title" />
      </h3>
      <p>
        <StatusBadge domain="disposition" value={record.disposition} />
        {restricted ? (
          <>
            {' '}
            <Msg id="pos.qualdecision.record.restrictedNote" />
          </>
        ) : null}
      </p>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.qualdecision.scope" />
        </dt>
        <dd data-testid="record-scope">
          {/* The dimensions the run resolved, as its header shows them, and the scope version
              when the registry has one: "Unresolved" only when the run has neither. */}
          {Object.keys(dimensions).length === 0 ? null : <ScopeChip values={dimensions} />}
          {run.scope !== undefined ? (
            <code className="pos-code">{run.scope.scopeVersionId}</code>
          ) : Object.keys(dimensions).length === 0 ? (
            <Msg id="pos.qualdecision.scope.unresolved" />
          ) : null}
        </dd>
        <dt>
          <Msg id="pos.qualdecision.effectiveFrom" />
        </dt>
        <dd>
          <PosTime instant={record.effectiveFrom} showZone />
        </dd>
        <dt>
          <Msg id="pos.qualdecision.validUntil" />
        </dt>
        <dd data-testid="record-valid-until">
          {record.validUntil === null ? (
            <Msg id="pos.qualdecision.noExpiry" />
          ) : (
            <PosTime instant={record.validUntil} showZone />
          )}
        </dd>
        <dt>
          <Msg id="pos.qualdecision.authority" />
        </dt>
        <dd data-testid="record-authority" data-authority={record.authorityMode}>
          {record.boundaryLabel}
        </dd>
      </dl>
      <h4 className="pos-section__title">
        <Msg id="pos.qualdecision.restrictions" />
      </h4>
      {restrictions.length === 0 ? (
        <p>
          <Msg id="pos.qualdecision.restrictions.none" />
        </p>
      ) : (
        <Restrictions items={restrictions} testId="record-restrictions" />
      )}
      {conditions.length === 0 ? null : (
        <>
          <h4 className="pos-section__title">
            <Msg id="pos.qualdecision.conditions" />
          </h4>
          <Restrictions items={conditions} testId="record-conditions" />
        </>
      )}
      <details className="pos-details">
        <summary>
          <Msg id="pos.task.technical" />
        </summary>
        <dl className="pos-dl">
          <dt>
            <Msg id="pos.qualdecision.recordId" />
          </dt>
          <dd>
            <code className="pos-code">{record.recordId}</code>
          </dd>
          <dt>
            <Msg id="pos.qualdecision.basisHash" />
          </dt>
          <dd>
            <code className="pos-code">{record.decisionBasisHash}</code>
          </dd>
        </dl>
      </details>
    </section>
  );
}
