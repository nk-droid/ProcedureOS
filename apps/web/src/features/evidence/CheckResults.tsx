import type {
  EvidenceAcceptance,
  EvidenceCheckResult,
  EvidenceVerificationMethod,
} from '@procedureos/contracts';
import { StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';

/*
 * Check results, verification method and acceptance as separate fields (T12-032, EVD-003): one
 * passing check is never "verified", and the method says who or what looked.
 */

const CHECKS = ['schema', 'applicability', 'freshness', 'integrity'] as const;

const CHECK_LABELS: Readonly<Record<(typeof CHECKS)[number], MessageId>> = {
  schema: 'pos.evidence.check.schema',
  applicability: 'pos.evidence.check.applicability',
  freshness: 'pos.evidence.check.freshness',
  integrity: 'pos.evidence.check.integrity',
};

const RESULT_LABELS: Readonly<Record<EvidenceCheckResult, MessageId>> = {
  PASS: 'pos.evidence.check.result.PASS',
  FAIL: 'pos.evidence.check.result.FAIL',
  NOT_EVALUATED: 'pos.evidence.check.result.NOT_EVALUATED',
  NOT_APPLICABLE: 'pos.evidence.check.result.NOT_APPLICABLE',
};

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
    <dl className="pos-dl" data-testid="evidence-checks">
      {CHECKS.map((check) => (
        <div key={check} data-check={check}>
          <dt>
            <Msg id={CHECK_LABELS[check]} />
          </dt>
          <dd>
            <Msg id={RESULT_LABELS[checks[check]]} />
          </dd>
        </div>
      ))}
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
      {reasonCodes === undefined || reasonCodes.length === 0 ? null : (
        <>
          <dt>
            <Msg id="pos.evidence.reasons" />
          </dt>
          <dd data-testid="evidence-reasons">
            {reasonCodes.map((code) => (
              <code key={code} className="pos-code">
                {code}{' '}
              </code>
            ))}
          </dd>
        </>
      )}
    </dl>
  );
}
