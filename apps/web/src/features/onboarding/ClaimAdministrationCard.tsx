import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { newIntentKey } from '../../app/bridge/correlation.js';
import { mapErrorToUiState } from '../../app/bridge/errors.js';
import type { PosError } from '../../app/bridge/errors.js';
import { usePosClient } from '../../app/bridge/PosClientProvider.js';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { CorrelationId } from '../../app/ui/CorrelationId.js';
import { toPosError } from '../../app/ui/ErrorState.js';
import { StateMessage } from '../../app/ui/states.js';

/*
 * Interim slice of T17-033 (onboarding wizard): until the wizard's first step exists, Overview
 * offers `claimTenantAdministration` (T03-016) while `getTenantSettings` reports that the tenant
 * has no administrator. The wizard replaces this card. The server decides who may claim; the card
 * only explains the outcome.
 */

/** How a failed claim is presented. */
type FailureKind =
  /** `FORBIDDEN`: the caller may not claim (not a site administrator, or inactive). */
  | 'DENIED'
  /** `PRECONDITION_FAILED`: someone else claimed first; the settings refresh hides the card. */
  | 'ALREADY_CLAIMED'
  /** `SOURCE_UNAVAILABLE`: Atlassian could not say whether the caller is an administrator. */
  | 'CHECK_UNAVAILABLE'
  /** No answer: re-query, and retry only with the same intent key (S17-DR-004). */
  | 'OUTCOME_UNKNOWN'
  | 'FAILED';

const SITE_ADMIN_REQUIRED_KEY = 'pos.tenant.claimRequiresSiteAdmin';

function failureKind(error: PosError): FailureKind {
  if (error.code === 'FORBIDDEN') return 'DENIED';
  if (error.code === 'PRECONDITION_FAILED') return 'ALREADY_CLAIMED';
  if (error.code === 'SOURCE_UNAVAILABLE') return 'CHECK_UNAVAILABLE';
  const view = mapErrorToUiState(error, { operation: 'command' });
  return view.state === 'OUTCOME_UNKNOWN' ? 'OUTCOME_UNKNOWN' : 'FAILED';
}

/** Whether the claim button stays offered after this failure. */
function canRetry(kind: FailureKind): boolean {
  switch (kind) {
    case 'DENIED':
    case 'ALREADY_CLAIMED':
      return false;
    case 'CHECK_UNAVAILABLE':
    case 'OUTCOME_UNKNOWN':
    case 'FAILED':
      return true;
  }
}

/** Extra guidance under the server's message. */
function guidanceId(kind: FailureKind, error: PosError): MessageId | undefined {
  switch (kind) {
    case 'DENIED':
      return error.messageKey === SITE_ADMIN_REQUIRED_KEY
        ? 'pos.onboarding.claim.askSiteAdmin'
        : undefined;
    case 'OUTCOME_UNKNOWN':
      return 'pos.onboarding.claim.outcomeUnknown';
    case 'ALREADY_CLAIMED':
    case 'CHECK_UNAVAILABLE':
    case 'FAILED':
      return undefined;
  }
}

/** Re-reads the tenant's administration state after a failure that may have changed it. */
function refreshAfter(queryClient: QueryClient, kind: FailureKind): void {
  if (kind !== 'ALREADY_CLAIMED' && kind !== 'OUTCOME_UNKNOWN') return;
  void queryClient.invalidateQueries({ queryKey: posKeys.all('getTenantSettings') });
  void queryClient.invalidateQueries({ queryKey: posKeys.all('getMyCapabilities') });
}

export function ClaimAdministrationCard(): React.JSX.Element | null {
  const settings = usePosQuery('getTenantSettings', {});
  const client = usePosClient();
  const queryClient = useQueryClient();
  // One key per intent: reused when the outcome is unknown, replaced after a definite rejection.
  const [intentKey, setIntentKey] = useState(() => newIntentKey());
  const claim = useMutation({
    // Success invalidates settings and capabilities through the data layer (COMMAND_INVALIDATIONS).
    mutationFn: () => client.command('claimTenantAdministration', {}, { intentKey }),
    onError: (error) => {
      const kind = failureKind(toPosError(error));
      if (kind !== 'OUTCOME_UNKNOWN') setIntentKey(newIntentKey());
      refreshAfter(queryClient, kind);
    },
  });

  if (claim.isSuccess) {
    return (
      <StateMessage
        role="status"
        titleId="pos.onboarding.claim.claimed.title"
        bodyId="pos.onboarding.claim.claimed.body"
      />
    );
  }
  if (settings.data?.result.administrationClaimable !== true) return null;

  const failure = claim.error === null ? undefined : toPosError(claim.error);
  const kind = failure === undefined ? undefined : failureKind(failure);
  const offerClaim = kind === undefined || canRetry(kind);
  return (
    <StateMessage
      titleId="pos.onboarding.claim.title"
      bodyId="pos.onboarding.claim.body"
      actions={
        offerClaim ? (
          <button
            type="button"
            className="pos-button pos-button--primary"
            disabled={claim.isPending}
            aria-busy={claim.isPending}
            onClick={() => {
              claim.mutate();
            }}
          >
            <Msg
              id={
                claim.isPending
                  ? 'pos.onboarding.claim.submitting'
                  : kind === undefined
                    ? 'pos.onboarding.claim.action'
                    : 'pos.state.retry'
              }
            />
          </button>
        ) : undefined
      }
    >
      {failure === undefined || kind === undefined ? null : (
        <ClaimFailure error={failure} kind={kind} />
      )}
    </StateMessage>
  );
}

function ClaimFailure({ error, kind }: { error: PosError; kind: FailureKind }): React.JSX.Element {
  const view = mapErrorToUiState(error, { operation: 'command' });
  const guidance = guidanceId(kind, error);
  const remediation = view.remediationId;
  return (
    <div role="alert" data-testid="pos-claim-failure">
      <p className="pos-state__body">
        <Msg id={view.messageId} />
      </p>
      {guidance === undefined ? null : (
        <p className="pos-state__body">
          <Msg id={guidance} />
        </p>
      )}
      {remediation === undefined ? null : (
        <p className="pos-state__body">
          <Msg id={remediation} />
        </p>
      )}
      {view.correlationId === undefined ? null : (
        <CorrelationId correlationId={view.correlationId} />
      )}
    </div>
  );
}
