import type { QualificationStatusView } from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { useAccountName } from '../../app/ui/useAccountName.js';

/*
 * The current qualification record of a run as the server serves it (S13 `getQualificationStatus`):
 * it is what the page shows after a reload, in place of the command answer. The scope label, the
 * validity (and "expired" once past), every restriction, the conditions with owner and due date,
 * and the authority label all come from the read model.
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

type Current = NonNullable<QualificationStatusView['current']>;
type Owner = Current['decidedBy'];

/** A person by Jira display name (never the raw account ID), as the command answer shows it. */
function AccountName({ accountId }: { accountId: string }): React.JSX.Element {
  return <>{useAccountName(accountId)}</>;
}

function OwnerName({ owner }: { owner: Owner }): React.JSX.Element {
  return owner.type === 'USER' ? (
    <AccountName accountId={owner.id} />
  ) : (
    <Msg id="pos.qualdecision.owner.system" values={{ job: owner.id }} />
  );
}

export function QualificationStatusRecord({
  status,
}: {
  status: QualificationStatusView;
}): React.JSX.Element {
  const current = status.current;
  if (current === null) {
    return (
      <p data-testid="qualification-pending">
        <Msg id="pos.qualdecision.pending" />
      </p>
    );
  }
  const expired = current.effectiveDisposition === 'EXPIRED';
  const restricted = current.disposition === 'QUALIFIED_WITH_RESTRICTIONS';
  const plain = current.restrictions.filter(
    (r) => !current.conditions.some((c) => c.restrictionId === r.restrictionId),
  );
  return (
    <section
      className="pos-section"
      data-testid="qualification-record"
      data-disposition={current.effectiveDisposition}
    >
      <h3 className="pos-section__title">
        <Msg id="pos.qualdecision.record.title" />
      </h3>
      <p>
        <StatusBadge domain="disposition" value={current.effectiveDisposition} />
        {restricted && !expired ? (
          <>
            {' '}
            <Msg id="pos.qualdecision.record.restrictedNote" />
          </>
        ) : null}
        {expired ? (
          <>
            {' '}
            <Msg id="pos.qualdecision.record.expiredNote" />
          </>
        ) : null}
      </p>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.qualdecision.scope" />
        </dt>
        <dd data-testid="record-scope">{status.scope.label}</dd>
        <dt>
          <Msg id="pos.qualdecision.effectiveFrom" />
        </dt>
        <dd>
          <PosTime instant={current.effectiveFrom} showZone />
        </dd>
        <dt>
          <Msg id="pos.qualdecision.validUntil" />
        </dt>
        <dd data-testid="record-valid-until">
          {current.validUntil === null ? (
            <Msg id="pos.qualdecision.noExpiry" />
          ) : (
            <PosTime instant={current.validUntil} showZone />
          )}
        </dd>
        {status.authority === null ? null : (
          <>
            <dt>
              <Msg id="pos.qualdecision.authority" />
            </dt>
            <dd data-testid="record-authority" data-authority={status.authority.mode}>
              {status.authority.boundaryLabel}
            </dd>
          </>
        )}
      </dl>
      <h4 className="pos-section__title">
        <Msg id="pos.qualdecision.restrictions" />
      </h4>
      {plain.length === 0 ? (
        <p>
          <Msg id="pos.qualdecision.restrictions.none" />
        </p>
      ) : (
        <ul className="pos-list" data-testid="record-restrictions">
          {plain.map((r) => (
            <li key={r.restrictionId} className="pos-card" data-kind={r.kind}>
              <strong>
                <Msg id={KIND_LABELS[r.kind] ?? 'pos.qualdecision.kind.customTyped'} />
              </strong>
              <dl className="pos-dl">
                <dt>
                  <Msg id="pos.qualdecision.owner" />
                </dt>
                <dd>
                  <OwnerName owner={r.owner} />
                </dd>
                <dt>
                  <Msg id="pos.qualdecision.restrictionUntil" />
                </dt>
                <dd>
                  <PosTime instant={r.validUntil} showZone />
                </dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
      {current.conditions.length === 0 ? null : (
        <>
          <h4 className="pos-section__title">
            <Msg id="pos.qualdecision.conditions" />
          </h4>
          <ul className="pos-list" data-testid="record-conditions">
            {current.conditions.map((c) => (
              <li key={c.restrictionId} className="pos-card" data-kind={c.kind}>
                <strong>
                  <Msg id={KIND_LABELS[c.kind] ?? 'pos.qualdecision.kind.customTyped'} />
                </strong>
                <dl className="pos-dl">
                  <dt>
                    <Msg id="pos.qualdecision.owner" />
                  </dt>
                  <dd>
                    <OwnerName owner={c.owner} />
                  </dd>
                  <dt>
                    <Msg id="pos.qualdecision.due" />
                  </dt>
                  <dd>
                    <PosTime instant={c.dueAt} showZone />
                  </dd>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
