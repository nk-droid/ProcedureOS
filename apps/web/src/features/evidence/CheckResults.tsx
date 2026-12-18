import type {
  EvidenceAcceptance,
  EvidenceCheckResult,
  EvidenceVerificationMethod,
} from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import type { MessageId } from '../../app/i18n/messages.js';

/*
 * Check results, verification method and acceptance as separate fields (T12-032, EVD-003): one
 * passing check is never "verified", and the method says who or what looked.
 */

import './evidence.css';

const CHECKS = ['schema', 'applicability', 'freshness', 'integrity'] as const;

const CHECK_LABELS: Readonly<Record<(typeof CHECKS)[number], MessageId>> = {
  schema: 'pos.evidence.check.schema',
  applicability: 'pos.evidence.check.applicability',
  freshness: 'pos.evidence.check.freshness',
  integrity: 'pos.evidence.check.integrity',
};

const RESULT_LABELS: Readonly<Record<EvidenceCheckResult, MessageId>> = {
  PASS: 'pos.evidence.check.result.pass',
  FAIL: 'pos.evidence.check.result.fail',
  NOT_EVALUATED: 'pos.evidence.check.result.notEvaluated',
  NOT_APPLICABLE: 'pos.evidence.check.result.notApplicable',
};

/** A mark beside each check, so the outcome reads at a glance; the word says it for everyone. */
const MARKS = { pass: '\u2713', fail: '\u2715', muted: '\u2013' } as const;

export function CheckResults({
  checks,
  method,
  acceptance,
  reasonCodes,
}: {
  checks: Readonly<Record<(typeof CHECKS)[number], EvidenceCheckResult>>;
  method: EvidenceVerificationMethod;
  acceptance: EvidenceAcceptance;
  reasonCodes?: readonly string[];
}): React.JSX.Element {
  return (
    <div data-testid="evidence-checks">
      <ul className="pos-check-list">
        {CHECKS.map((check) => {
          const result = checks[check];
          const tone = result === 'PASS' ? 'pass' : result === 'FAIL' ? 'fail' : 'muted';
          return (
            <li
              key={check}
              className={`pos-check-row pos-check-row--${tone}`}
              data-check={check}
              data-result={result}
            >
              <span className="pos-check-row__mark" aria-hidden="true">
                {MARKS[tone]}
              </span>
              <span className="pos-check-row__label">
                <Msg id={CHECK_LABELS[check]} />
              </span>
              <span className="pos-check-row__result">
                <Msg id={RESULT_LABELS[result]} />
              </span>
            </li>
          );
        })}
      </ul>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.evidence.method" />
        </dt>
        <dd data-testid="evidence-method">
          <StatusBadge domain="evidenceMethod" value={method} size="small" />
        </dd>
        <dt>
          <Msg id="pos.evidence.acceptance" />
        </dt>
        <dd data-testid="evidence-acceptance">
          <StatusBadge domain="evidenceAcceptance" value={acceptance} size="small" />
        </dd>
      </dl>
      {reasonCodes === undefined || reasonCodes.length === 0 ? null : (
        <TechnicalDetails testId="evidence-reasons">
          {reasonCodes.map((code) => (
            <code key={code} className="pos-code">
              {code}{' '}
            </code>
          ))}
        </TechnicalDetails>
      )}
    </div>
  );
}
