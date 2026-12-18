import type { ReactNode } from 'react';
import { Msg } from '../../app/i18n/Msg.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { PersonChip } from '../../app/ui/Person.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { SEP } from '../../app/ui/Sep.js';
import './qualification.css';

/*
 * The qualification record as a certificate (design rules 1-3): a state band with the outcome in
 * words, the scope, how long it holds, the numbered restrictions, the follow-ups in a warning row,
 * who decided, and a footer. Ids and hashes stay behind "Technical details". Both the command
 * answer and the status read model render through this one layout.
 */

export type CertRestriction = {
  readonly key: string;
  readonly kind: string;
  readonly title: ReactNode;
  readonly owner: ReactNode;
  readonly until?: string;
  readonly dueAt?: string;
};

export type RecordCertificateProps = {
  readonly disposition: string;
  readonly restricted: boolean;
  readonly expired: boolean;
  /** The disposition badge (kept as the one control that names the outcome). */
  readonly badge: ReactNode;
  readonly noteId?: 'restricted' | 'expired';
  readonly scope: ReactNode;
  readonly effectiveFrom: string;
  readonly validUntil: string | null;
  /** Whole days left; `null` when there is no expiry. */
  readonly daysLeft: number | null;
  readonly totalDays: number | null;
  readonly restrictions: readonly CertRestriction[];
  readonly conditions: readonly CertRestriction[];
  readonly decidedBy: { readonly accountId?: string; readonly name?: string } | null;
  readonly authority: { readonly mode: string; readonly label: string } | null;
  readonly technical: ReactNode;
  readonly footer?: ReactNode;
};

function ValidityBar({
  daysLeft,
  totalDays,
  expired,
}: {
  daysLeft: number;
  totalDays: number;
  expired: boolean;
}): React.JSX.Element {
  const used =
    totalDays <= 0 ? 100 : Math.min(100, Math.max(0, ((totalDays - daysLeft) / totalDays) * 100));
  const left = expired ? 100 : 100 - used;
  return (
    <svg
      className="pos-cert__bar"
      viewBox="0 0 100 8"
      preserveAspectRatio="none"
      role="img"
      aria-hidden="true"
      data-left={left.toFixed(0)}
    >
      <rect className="pos-cert__bar-track" x="0" y="0" width="100" height="8" />
      <rect
        className={`pos-cert__bar-value${expired ? ' pos-cert__bar-value--expired' : ''}`}
        x="0"
        y="0"
        width={left}
        height="8"
      />
    </svg>
  );
}

export function RecordCertificate(p: RecordCertificateProps): React.JSX.Element {
  const band = p.expired ? 'refused' : p.restricted ? 'restricted' : 'done';
  return (
    <div className="pos-cert">
      <div className={`pos-cert__band pos-cert__band--${band}`}>
        <span className="pos-eyebrow">
          <Msg id="pos.qualdecision.record.title" />
        </span>
        <p>{p.badge}</p>
        {p.noteId === undefined ? null : (
          <p className="pos-cert__band-note">
            <Msg
              id={
                p.noteId === 'expired'
                  ? 'pos.qualdecision.record.expiredNote'
                  : 'pos.qualdecision.record.restrictedNote'
              }
            />
          </p>
        )}
      </div>
      <div className="pos-cert__body">
        <p className="pos-cert__scope" data-testid="record-scope">
          {p.scope}
        </p>
        <div className="pos-cert__validity">
          <p className="pos-cert__validity-text" data-testid="record-valid-until">
            {p.validUntil === null ? (
              <Msg id="pos.qualdecision.noExpiry" />
            ) : (
              <>
                <Msg id="pos.qualcert.until" /> <PosTime instant={p.validUntil} variant="date" />
                {p.daysLeft === null ? null : (
                  <>
                    {SEP}
                    {p.expired ? (
                      <Msg id="pos.qualcert.expired" />
                    ) : (
                      <Msg id="pos.qualcert.daysLeft" values={{ days: p.daysLeft }} />
                    )}
                  </>
                )}
              </>
            )}
          </p>
          {p.validUntil !== null && p.daysLeft !== null && p.totalDays !== null ? (
            <ValidityBar daysLeft={p.daysLeft} totalDays={p.totalDays} expired={p.expired} />
          ) : null}
        </div>
        <section>
          <h4 className="pos-cert__heading">
            <Msg id="pos.qualdecision.restrictions" />
          </h4>
          {p.restrictions.length === 0 ? (
            <p>
              <Msg id="pos.qualdecision.restrictions.none" />
            </p>
          ) : (
            <ol className="pos-cert__list" data-testid="record-restrictions">
              {p.restrictions.map((r) => (
                <li key={r.key} data-kind={r.kind}>
                  <strong>{r.title}</strong>
                  <span className="pos-cert__detail pos-cert__owner">
                    <Msg id="pos.qualcert.owner" /> {r.owner}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
        {p.conditions.length === 0 ? null : (
          <section>
            <h4 className="pos-cert__heading">
              <Msg id="pos.qualdecision.conditions" />
            </h4>
            <ul className="pos-cert__follow" data-testid="record-conditions">
              {p.conditions.map((c) => (
                <li key={c.key} data-kind={c.kind}>
                  <strong>{c.title}</strong>
                  <span className="pos-cert__detail">
                    <Msg id="pos.qualcert.owner" /> {c.owner}
                  </span>
                  {c.dueAt === undefined ? null : (
                    <span className="pos-cert__detail">
                      <Msg id="pos.qualdecision.due" /> <PosTime instant={c.dueAt} variant="date" />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {p.decidedBy === null ? null : (
          <section>
            <h4 className="pos-cert__heading">
              <Msg id="pos.qualcert.signoffs" />
            </h4>
            <ul className="pos-cert__signoffs">
              <li>
                <PersonChip
                  {...(p.decidedBy.accountId === undefined
                    ? { name: p.decidedBy.name ?? '' }
                    : { accountId: p.decidedBy.accountId })}
                  detail={
                    <>
                      <Msg id="pos.qualcert.decided" /> <PosTime instant={p.effectiveFrom} />
                    </>
                  }
                />
              </li>
            </ul>
          </section>
        )}
        <p
          className="pos-cert__foot"
          data-testid="record-authority"
          data-authority={p.authority?.mode}
        >
          {p.authority?.label}
          {p.footer === undefined ? null : <> {p.footer}</>}
        </p>
        <TechnicalDetails>{p.technical}</TechnicalDetails>
      </div>
    </div>
  );
}
