import type {
  ExecutionView,
  QualificationPrincipalRef,
  RecordQualificationDecisionResult,
} from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { useNow } from '../../app/ui/useNow.js';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { useAccountName } from '../../app/ui/useAccountName.js';
import { RecordCertificate, type CertRestriction } from './RecordCertificate.js';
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

type Items = RecordQualificationDecisionResult['restrictions'];

function toCert(items: Items): CertRestriction[] {
  return items.map((item) => ({
    key: item.id,
    kind: item.kind,
    title: <Msg id={KIND_LABELS[item.kind] ?? 'pos.qualdecision.kind.customTyped'} />,
    owner: <Owner owner={item.owner} />,
    ...(item.dueAt === undefined ? {} : { dueAt: item.dueAt }),
    until: item.validUntil,
  }));
}

/** Whole days from now to an instant (never negative), and the span from the start. */
export function daysBetween(from: number, to: string): number {
  return Math.max(0, Math.ceil((Date.parse(to) - from) / 86_400_000));
}

export function QualificationRecord({
  record,
  run,
}: {
  record: RecordQualificationDecisionResult;
  run: ExecutionView;
}): React.JSX.Element {
  const dimensions = scopeValues(run.scopeDimensions);
  const restrictions = record.restrictions.filter((item) => !item.isCondition);
  const conditions = record.restrictions.filter((item) => item.isCondition);
  const restricted = record.disposition === 'QUALIFIED_WITH_RESTRICTIONS';
  const now = useNow(60_000);
  return (
    <section
      className="pos-section"
      data-testid="qualification-record"
      data-disposition={record.disposition}
    >
      <RecordCertificate
        disposition={record.disposition}
        restricted={restricted}
        expired={false}
        badge={<StatusBadge domain="disposition" value={record.disposition} />}
        {...(restricted ? { noteId: 'restricted' as const } : {})}
        scope={
          <>
            {Object.keys(dimensions).length === 0 ? null : <ScopeChip values={dimensions} />}
            {run.scope !== undefined ? (
              <code className="pos-code">{run.scope.scopeVersionId}</code>
            ) : Object.keys(dimensions).length === 0 ? (
              <Msg id="pos.qualdecision.scope.unresolved" />
            ) : null}
          </>
        }
        effectiveFrom={record.effectiveFrom}
        validUntil={record.validUntil}
        daysLeft={record.validUntil === null ? null : daysBetween(now, record.validUntil)}
        totalDays={
          record.validUntil === null
            ? null
            : daysBetween(Date.parse(record.effectiveFrom), record.validUntil)
        }
        restrictions={toCert(restrictions)}
        conditions={toCert(conditions)}
        decidedBy={null}
        authority={{ mode: record.authorityMode, label: record.boundaryLabel }}
        technical={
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
        }
      />
    </section>
  );
}
