import type { QualificationStatusView } from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { useNow } from '../../app/ui/useNow.js';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { RecordCertificate, type CertRestriction } from './RecordCertificate.js';
import { daysBetween } from './QualificationRecord.js';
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
  const now = useNow(60_000);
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
  const restrictions: CertRestriction[] = plain.map((r) => ({
    key: r.restrictionId,
    kind: r.kind,
    title: <Msg id={KIND_LABELS[r.kind] ?? 'pos.qualdecision.kind.customTyped'} />,
    owner: <OwnerName owner={r.owner} />,
    until: r.validUntil,
  }));
  const conditions: CertRestriction[] = current.conditions.map((c) => ({
    key: c.restrictionId,
    kind: c.kind,
    title: <Msg id={KIND_LABELS[c.kind] ?? 'pos.qualdecision.kind.customTyped'} />,
    owner: <OwnerName owner={c.owner} />,
    dueAt: c.dueAt,
  }));
  const decider = current.decidedBy;
  return (
    <section
      className="pos-section"
      data-testid="qualification-record"
      data-disposition={current.effectiveDisposition}
    >
      <RecordCertificate
        disposition={current.effectiveDisposition}
        restricted={restricted}
        expired={expired}
        badge={<StatusBadge domain="disposition" value={current.effectiveDisposition} />}
        {...(expired
          ? { noteId: 'expired' as const }
          : restricted
            ? { noteId: 'restricted' as const }
            : {})}
        scope={status.scope.label}
        effectiveFrom={current.effectiveFrom}
        validUntil={current.validUntil}
        daysLeft={
          current.validUntil === null
            ? null
            : (current.daysRemaining ?? daysBetween(now, current.validUntil))
        }
        totalDays={
          current.validUntil === null
            ? null
            : daysBetween(Date.parse(current.effectiveFrom), current.validUntil)
        }
        restrictions={restrictions}
        conditions={conditions}
        decidedBy={decider.type === 'USER' ? { accountId: decider.id } : null}
        authority={
          status.authority === null
            ? null
            : { mode: status.authority.mode, label: status.authority.boundaryLabel }
        }
        technical={
          <dl className="pos-dl">
            <dt>
              <Msg id="pos.qualdecision.recordId" />
            </dt>
            <dd>
              <code className="pos-code">{current.recordId}</code>
            </dd>
            <dt>
              <Msg id="pos.qualcert.procedureVersion" />
            </dt>
            <dd>
              <code className="pos-code">{current.procedureVersionId}</code>
            </dd>
          </dl>
        }
      />
    </section>
  );
}
