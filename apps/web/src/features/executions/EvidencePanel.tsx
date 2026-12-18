import { useId } from 'react';
import type { PrefixedId, RequiredEvidenceItem } from '@procedureos/contracts';
import { EmptyState, StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { SEP } from '../../app/ui/Sep.js';
import { PosTime } from '../../app/ui/PosTime.js';
import '../evidence/evidence.css';
import { EXECUTION_SLOTS } from './slots.js';

/*
 * Required evidence (T17-021, S12 `getRequiredEvidence`): for each active obligation the evidence
 * contract it needs, what has been submitted and whether it was accepted, and what blocks the
 * gate. Submitting evidence is another screen (T12-032) and mounts in the evidence-submission slot.
 */

function RequiredItem({ item }: { item: RequiredEvidenceItem }): React.JSX.Element {
  const humanize = useHumanize();
  return (
    <li
      className="pos-card pos-required-item"
      data-obligation={item.obligationKey}
      data-satisfied={item.gate.satisfied}
    >
      <h4 className="pos-source__title">{item.contract.title}</h4>
      <p className="pos-source__meta">
        <Lozenge tone={item.gate.satisfied ? 'done' : 'waiting'}>
          <Msg
            id={
              item.gate.satisfied
                ? 'pos.execution.evidence.satisfied'
                : 'pos.execution.evidence.open'
            }
          />
        </Lozenge>
        <span>{humanize(item.obligationKey)}</span>
        {item.contract.reviewerRole === undefined ? null : (
          <>
            <span aria-hidden="true">{SEP.trim()}</span>
            <span>
              <Msg
                id="pos.execution.evidence.reviewer"
                values={{ role: humanize(item.contract.reviewerRole.roleKey) }}
              />
            </span>
          </>
        )}
      </p>
      {item.gate.blockReason === undefined ? null : (
        <p data-testid="evidence-block">
          <Msg
            id={
              item.gate.blockReason === 'EVIDENCE_MISSING'
                ? 'pos.execution.block.evidenceMissing'
                : 'pos.execution.block.evidenceNotAccepted'
            }
          />
        </p>
      )}
      {item.current.length === 0 ? (
        <p className="pos-field__hint">
          <Msg id="pos.execution.evidence.none" />
        </p>
      ) : (
        <ul className="pos-list">
          {item.current.map((evidence) => (
            <li key={evidence.evidenceId}>
              <Msg
                id="pos.execution.evidence.version"
                values={{ type: humanize(evidence.type), version: evidence.versionNo }}
              />{' '}
              <StatusBadge domain="evidenceAcceptance" value={evidence.acceptance} size="small" />
              {evidence.freshnessValidUntil === undefined ? null : (
                <>
                  {' '}
                  <Msg id="pos.execution.evidence.validUntil" />{' '}
                  <PosTime instant={evidence.freshnessValidUntil} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function EvidencePanel({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element {
  const headingId = useId();
  const evidence = usePosQuery('getRequiredEvidence', { runId });
  const Submission = EXECUTION_SLOTS.evidenceSubmission;
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="evidence-summary">
      <h3 id={headingId} className="pos-section__title">
        <Msg id="pos.execution.evidence.title" />
      </h3>
      <DataBoundary
        query={evidence}
        target="resource"
        isEmpty={(ok) => ok.result.required.length === 0 && ok.result.resolved.length === 0}
        headingLevel={4}
        empty={
          <EmptyState
            headingLevel={4}
            title={<Msg id="pos.execution.evidence.empty.title" />}
            description={<Msg id="pos.execution.evidence.empty" />}
          />
        }
      >
        {(ok) => (
          <>
            <p role="status">
              <Msg
                id="pos.execution.evidence.summary"
                values={{
                  open: ok.result.required.filter((item) => !item.gate.satisfied).length,
                  total: ok.result.required.length,
                }}
              />
            </p>
            <ul className="pos-list">
              {ok.result.required.map((item) => (
                <RequiredItem key={item.obligationId} item={item} />
              ))}
            </ul>
            {ok.result.resolved.length === 0 ? null : (
              <p className="pos-field__hint">
                <Msg
                  id="pos.execution.evidence.resolved"
                  values={{ count: ok.result.resolved.length }}
                />
              </p>
            )}
          </>
        )}
      </DataBoundary>
      {Submission === undefined ? null : Submission({ runId })}
    </section>
  );
}
